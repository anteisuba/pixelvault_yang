"""Exercise the local H3 probe entrypoint without calling Modal."""

import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import h3_app
from h3.workflow_builder import build_h3_workflow


class TestH3Probe(unittest.TestCase):
    def setUp(self):
        self.out_dir = self.enterContext(tempfile.TemporaryDirectory())
        self.seed = self.enterContext(patch.object(h3_app, "seed_h3_models"))
        self.volume = self.enterContext(patch.object(h3_app, "h3_volume"))
        self.run_remote = self.enterContext(patch.object(h3_app, "H3Runner")).return_value.run.remote

    def test_compare_uses_matching_inputs_and_continues_from_both_latents(self):
        self.run_remote.side_effect = lambda _: {
            "timings": {"comfyExecutionSeconds": 1},
            "probeFiles": {"pass1_latent": "previous/p1", "pass2_latent": "previous/p2"},
        }
        h3_app.probe(
            mode="compare", out_dir=self.out_dir, seed_models_first=False,
            aspect_ratio="9:16", resolution="1080p", prompt="Lighthouse by the sea",
            prompt_seg2="The beacon comes on",
        )
        first, second, continuation = [call.args[0] for call in self.run_remote.call_args_list]
        self.assertEqual(first["h3_spec"]["prompt"], "Lighthouse by the sea")
        self.assertEqual(continuation["h3_spec"]["prompt"], "The beacon comes on")
        self.assertEqual(second["h3_spec"], {**first["h3_spec"], "checkpoint_id": "official_ref2va"})
        for job in (first, second, continuation):
            self.assertEqual(job["h3_spec"]["aspect_ratio"], "9:16")
            self.assertEqual(job["h3_spec"]["resolution"], "1080p")
        sources = {f["filename"]: f["volume_relpath"] for f in continuation["volume_input_files"]}
        for index in (1, 2):
            name = continuation["h3_spec"][f"parent_pass{index}_latent_file"]
            self.assertEqual(sources[name], f"previous/p{index}")
        self.seed.remote.assert_not_called()

    def test_single_reference_probe_uses_selected_checkpoint_and_only_one_job(self):
        front = Path(self.out_dir) / "front.png"
        side = Path(self.out_dir) / "side.jpg"
        front.touch()
        side.touch()
        self.run_remote.return_value = {"timings": {"comfyExecutionSeconds": 1}}
        h3_app.probe(
            mode="single", out_dir=self.out_dir, seed_models_first=False,
            checkpoint="official_ref2va", prompt="Light moves across <Picture 1> and <Picture 2>",
            ref_image=str(front), ref_image_2=str(side),
        )
        self.run_remote.assert_called_once()
        job = self.run_remote.call_args.args[0]
        spec = job["h3_spec"]
        self.assertEqual(spec["checkpoint_id"], "official_ref2va")
        self.assertEqual(spec["ref_image_files"], ["ref1.png", "ref2.jpg"])
        uploaded = self.volume.batch_upload.return_value.__enter__.return_value.put_file.call_args_list
        self.assertEqual([call.args[0] for call in uploaded], [str(front), str(side)])
        self.assertEqual([f["volume_relpath"] for f in job["volume_input_files"]], [c.args[1] for c in uploaded])

    def test_single_continues_existing_two_pass_clip_without_rendering_parent(self):
        reference = Path(self.out_dir) / "face.png"
        reference.touch()
        self.run_remote.return_value = {"timings": {"comfyExecutionSeconds": 1}}
        h3_app.probe(
            mode="single", out_dir=self.out_dir, seed_models_first=False,
            checkpoint="official_ref2va", prompt="Continue with <Picture 1>", seed=101,
            resolution="1080p", seconds=5.875, ref_image=str(reference),
            parent_pass1_vol_rel="prior/pass1.safetensors", parent_pass2_vol_rel="prior/pass2.safetensors",
        )
        self.run_remote.assert_called_once()
        job = self.run_remote.call_args.args[0]
        spec = job["h3_spec"]
        self.assertEqual(spec["prompt"], "Continue with <Picture 1>")
        self.assertEqual(spec["seed"], 101)
        self.assertEqual(spec["ref_image_files"], ["ref1.png"])
        sources = {item["filename"]: item["volume_relpath"] for item in job["volume_input_files"]}
        for n in (1, 2):
            self.assertEqual(sources[spec[f"parent_pass{n}_latent_file"]], f"prior/pass{n}.safetensors")
        built = build_h3_workflow(spec)
        self.assertTrue(built.metadata["hasParentContinuation"])
        self.assertEqual(built.metadata["checkpointId"], "official_ref2va")
        self.assertEqual(built.metadata["frames"], 141)
        types = [node["class_type"] for node in built.workflow.values()]
        self.assertEqual(types.count("AmiaomiaoH3_MiniMaxH3OverlapRestoreClipStream"), 2)
        self.assertNotIn("MiniMaxH3AddGuide", types)

    def test_invalid_continuations_stop_before_remote_work(self):
        for mode, p1, p2 in (("single", "p1", ""), ("single", "", "p2"), ("single", "p1", "p1"),
                             ("single", "../escape", "p2"), ("compare", "p1", "p2")):
            with self.subTest(mode=mode, p1=p1, p2=p2), self.assertRaises(ValueError):
                h3_app.probe(mode=mode, out_dir=self.out_dir, prompt="Continue",
                             parent_pass1_vol_rel=p1, parent_pass2_vol_rel=p2)
        self.seed.remote.assert_not_called()
        self.run_remote.assert_not_called()

    def test_single_continuation_encodes_voice_reference_separately_from_images(self):
        portrait = Path(self.out_dir) / "face.png"
        voice = Path(self.out_dir) / "Voice Reference.wav"
        portrait.touch()
        voice.touch()
        self.run_remote.return_value = {"timings": {"comfyExecutionSeconds": 1}}
        h3_app.probe(
            mode="single", out_dir=self.out_dir, seed_models_first=False,
            checkpoint="official_ref2va", ref_image=str(portrait), ref_audio=str(voice),
            prompt="The character in <Picture 1> speaks with the voice in <Audio 1>.",
            parent_pass1_vol_rel="prior/pass1.safetensors", parent_pass2_vol_rel="prior/pass2.safetensors",
        )
        self.run_remote.assert_called_once()
        job = self.run_remote.call_args.args[0]
        spec = job["h3_spec"]
        self.assertEqual(spec["ref_image_files"], ["ref1.png"])
        self.assertEqual(spec["ref_audio_files"], ["voice1.wav"])
        sources = {item["filename"]: item["volume_relpath"] for item in job["volume_input_files"]}
        uploads = self.volume.batch_upload.return_value.__enter__.return_value.put_file
        uploads.assert_any_call(str(voice), sources["voice1.wav"])
        built = build_h3_workflow(spec)
        self.assertTrue(built.metadata["hasParentContinuation"])
        nodes = built.workflow
        (r2v,) = [n["inputs"] for n in nodes.values() if n["class_type"] == "MiniMaxH3ReferenceToVideo"]
        audio_id, slot = r2v["ref_audios.ref_audio_0"]
        self.assertEqual(slot, 0)
        self.assertEqual(nodes[audio_id]["class_type"], "LoadAudio")
        self.assertEqual(nodes[audio_id]["inputs"]["audio"], "voice1.wav")
        self.assertIn("audio_vae", r2v)
        self.assertNotIn("ref_video_audios.ref_video_audio_0", r2v)
        self.assertNotIn("MiniMaxH3AddGuide", [n["class_type"] for n in nodes.values()])

    def test_invalid_voice_reference_stops_before_remote_work(self):
        for mode, prompt in (("single", "Use <Audio 1>"), ("compare", ""), ("turnaround", "Use <Audio 1>")):
            with self.subTest(mode=mode), self.assertRaises(ValueError):
                h3_app.probe(mode=mode, ref_audio="missing.wav", prompt=prompt, out_dir=self.out_dir)
        self.seed.remote.assert_not_called()
        self.volume.batch_upload.assert_not_called()
        self.run_remote.assert_not_called()

    def test_compare_stops_before_the_next_render_if_a_latent_is_missing(self):
        self.run_remote.return_value = {
            "timings": {"comfyExecutionSeconds": 1},
            "probeFiles": {"pass1_latent": "previous/p1"},
        }
        with self.assertRaisesRegex(RuntimeError, "both parent latents"):
            h3_app.probe(mode="compare", out_dir=self.out_dir, seed_models_first=False)
        self.run_remote.assert_called_once()

    @patch("PIL.Image.open")
    def test_sheet_regions_feed_both_passes_and_preserve_picture_order(self, image_open):
        image = image_open.return_value.__enter__.return_value
        image.size = (1200, 600)
        image.getexif.return_value = {}
        sheet = Path(self.out_dir) / "sheet.png"
        sheet.touch()
        self.run_remote.return_value = {"timings": {"comfyExecutionSeconds": 0}}
        h3_app.probe(
            mode="single", out_dir=self.out_dir, seed_models_first=False,
            checkpoint="official_ref2va", prompt="Outfit <Picture 1>, face <Picture 2>",
            ref_image=str(sheet), ref_image_2=str(sheet), ref_regions="[null,[400,20,400,580]]",
        )
        self.run_remote.assert_called_once()
        spec = self.run_remote.call_args.args[0]["h3_spec"]
        workflow = build_h3_workflow(spec).workflow
        # Without keyframes, both passes share one encoding of the references.
        (ref_id,) = [key for key, node in workflow.items()
                     if node["class_type"] == "MiniMaxH3ReferenceToVideo"]
        guides = [n["inputs"]["conditioning"] for n in workflow.values() if n["class_type"] == "BasicGuider"]
        self.assertIn([ref_id, 0], guides)
        prep = next(n for n in workflow.values() if n["class_type"] == "AmiaomiaoH3_SecondPassPrepare")
        self.assertEqual(prep["inputs"]["positive"], [ref_id, 0])
        self.assertEqual(sum(n["class_type"] == "ImageCropV2" for n in workflow.values()), 1)
        inputs = workflow[ref_id]["inputs"]
        first = workflow[inputs["ref_images.ref_image_0"][0]]
        second = workflow[inputs["ref_images.ref_image_1"][0]]
        self.assertEqual(first["inputs"]["image"], "ref1.png")
        self.assertEqual(second["class_type"], "ImageCropV2")
        self.assertEqual(workflow[second["inputs"]["image"][0]]["inputs"]["image"], "ref2.png")
        box = workflow[second["inputs"]["crop_region"][0]]
        self.assertEqual(box["class_type"], "PrimitiveBoundingBox")
        self.assertEqual(box["inputs"], {"x": 400, "y": 20, "width": 400, "height": 580})

    @patch("PIL.Image.open")
    def test_invalid_sheet_regions_do_not_seed_upload_or_render(self, image_open):
        image = image_open.return_value.__enter__.return_value
        image.size = (1200, 600)
        image.getexif.return_value = {}
        sheet = Path(self.out_dir) / "sheet.png"
        sheet.touch()
        for regions in ("bad", "[]", "null", "[[0,0,1]]", "[[true,0,1,1]]",
                        "[[-1,0,4,4]]", "[[0,0,0,4]]", "[[900,0,301,1]]", "[[0,1,5,600]]"):
            with self.subTest(regions=regions), self.assertRaises(ValueError):
                h3_app.probe(mode="single", ref_image=str(sheet), prompt="One", ref_regions=regions)
        self.seed.remote.assert_not_called()
        self.volume.batch_upload.assert_not_called()
        self.run_remote.assert_not_called()

    def test_invalid_options_do_not_seed_or_render(self):
        for options in (
            {"mode": "typo"}, {"resolution": "720p"}, {"aspect_ratio": "12:1"},
            {"mode": "single", "checkpoint": "missing"},
            {"mode": "single", "ref_image": "missing.png", "prompt": "Follow the subject"},
        ):
            with self.subTest(options=options), self.assertRaises(ValueError):
                h3_app.probe(out_dir=self.out_dir, **options)
        self.seed.remote.assert_not_called()
        self.run_remote.assert_not_called()

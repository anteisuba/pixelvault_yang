"""Unit tests for MiniMax H3 catalog, workflow builder, and native ComfyUI handler."""

from __future__ import annotations

import hashlib
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch

# Make workers/runner-modal/ and workers/runner-comfyui-fork/ importable locally.
_MODAL_DIR = Path(__file__).resolve().parent.parent
_FORK_DIR = _MODAL_DIR.parent / "runner-comfyui-fork"
for _p in (str(_MODAL_DIR), str(_FORK_DIR)):
    if _p not in sys.path:
        sys.path.insert(0, _p)

from comfy_models import collect_model_requirements  # noqa: E402
from h3.catalog import (  # noqa: E402
    H3_CHECKPOINT_RECIPES,
    H3_CORE_ASSETS,
    resolve_h3_dimensions,
    snap_h3_dim,
    snap_h3_frames,
)
from h3.handler import (  # noqa: E402
    ensure_h3_loras,
    execute_comfy_prompt,
    run_h3_job,
    run_ph3_image_job,
    run_refmod_extract_job,
    safe_basename,
    safe_relative_subpath,
    stage_input_files,
)
from h3.ref_sheet import compose_amiaomiao_ref_sheet, compose_fnoji_6panel_sheet  # noqa: E402
from h3.workflow_builder import (  # noqa: E402
    build_h3_workflow,
    build_ph3_image_workflow,
    build_refmod_extract_workflow,
)


class TestCatalog(unittest.TestCase):
    def test_all_core_assets_have_valid_sha256_and_hf_urls(self):
        self.assertGreaterEqual(len(H3_CORE_ASSETS), 11)
        for asset in H3_CORE_ASSETS:
            self.assertEqual(len(asset.sha256), 64, asset.id)
            self.assertTrue(all(c in "0123456789abcdef" for c in asset.sha256), asset.id)
            self.assertTrue(asset.url.startswith("https://huggingface.co/"), asset.url)

    def test_frame_grid_snapping_follows_17k_plus_5(self):
        self.assertEqual(snap_h3_frames(0.1), 5)
        self.assertEqual(snap_h3_frames(3.0), 73)
        self.assertEqual(snap_h3_frames(5.0), 124)
        self.assertEqual(snap_h3_frames(7.2), 175)
        self.assertEqual(snap_h3_frames(10.0), 243)
        for secs in (1.0, 2.5, 4.0, 5.0, 6.0, 8.0, 15.0):
            f = snap_h3_frames(secs)
            self.assertEqual((f - 5) % 17, 0)

    def test_dimension_snapping_multiple_of_32(self):
        self.assertEqual(snap_h3_dim(1344), 1344)
        self.assertEqual(snap_h3_dim(770), 768)
        self.assertEqual(snap_h3_dim(30), 64)
        p1, p2 = resolve_h3_dimensions("16:9")
        self.assertEqual(p1, (768, 448))
        self.assertEqual(p2, (1344, 768))


class TestWorkflowBuilder(unittest.TestCase):
    def test_two_pass_default_wires_full_pipeline_and_model_requirements(self):
        built = build_h3_workflow(
            {
                "prompt": "A neon-lit Tokyo alley at night",
                "checkpoint_id": "prism_uncensored",
                "mode": "two_pass",
                "aspect_ratio": "16:9",
                "seconds": 5.0,
                "seed": 12345,
                "job_prefix": "h3_test",
            }
        )
        types = {n["class_type"] for n in built.workflow.values()}
        self.assertIn("UNETLoader", types)
        self.assertIn("CLIPLoader", types)
        self.assertIn("VAELoader", types)
        self.assertIn("LatentUpscaleModelLoader", types)
        self.assertIn("MiniMaxH3SigmaShift", types)
        self.assertIn("ModelAttentionBackend", types)
        self.assertIn("BlockSparseAttention", types)
        attn_node = next(n for n in built.workflow.values() if n["class_type"] == "ModelAttentionBackend")
        self.assertEqual(attn_node["inputs"]["attention"], "comfy kitchen attention")
        sparse_node = next(n for n in built.workflow.values() if n["class_type"] == "BlockSparseAttention")
        self.assertEqual(sparse_node["inputs"]["selection.tau"], 1.0)
        self.assertEqual(sparse_node["inputs"]["end_percent"], 0.9)
        self.assertIn("AmiaomiaoH3_TwoPassSigmas", types)
        self.assertIn("AmiaomiaoH3_SecondPassPrepare", types)
        self.assertIn("AmiaomiaoH3_MiniMaxH3MotionContextSaveLatentClipStream", types)
        self.assertIn("CreateVideo", types)
        self.assertIn("SaveVideo", types)
        self.assertIsNotNone(built.pass1_latent_node_id)
        self.assertIsNotNone(built.pass2_latent_node_id)
        self.assertEqual(built.metadata["width"], 1344)
        self.assertEqual(built.metadata["height"], 768)
        self.assertEqual(built.metadata["frames"], 124)

        # Ensure comfy_models visibility check catches ALL 6 loaders (incl. 3D upscaler)
        reqs = collect_model_requirements(built.workflow)
        req_classes = {cls for cls, _, _ in reqs}
        self.assertEqual(
            req_classes,
            {"UNETLoader", "CLIPLoader", "VAELoader", "LoraLoaderModelOnly", "LatentUpscaleModelLoader"},
        )

        # Regression: Pass 1 must forward SamplerCustomAdvanced slot 1 (denoised_output)
        # into SecondPassPrepare & SaveLatent, while Pass 2 forwards slot 0 (final output).
        prep = next(n for n in built.workflow.values() if n["class_type"] == "AmiaomiaoH3_SecondPassPrepare")
        p1_sampler_id, p1_slot = prep["inputs"]["first_pass"]
        self.assertEqual(built.workflow[p1_sampler_id]["class_type"], "SamplerCustomAdvanced")
        self.assertEqual(p1_slot, 1)
        p2_save = built.workflow[built.pass2_latent_node_id]
        p2_sampler_id, p2_slot = p2_save["inputs"]["latent"]
        self.assertEqual(built.workflow[p2_sampler_id]["class_type"], "SamplerCustomAdvanced")
        self.assertEqual(p2_slot, 0)

    def test_pass1_fast_draft_skips_upscaler_and_pass2(self):
        built = build_h3_workflow(
            {
                "prompt": "Fast draft action test",
                "checkpoint_id": "official_ref2va",
                "mode": "pass1",
                "aspect_ratio": "9:16",
                "seconds": 3.0,
            }
        )
        types = {n["class_type"] for n in built.workflow.values()}
        self.assertNotIn("LatentUpscaleModelLoader", types)
        self.assertNotIn("AmiaomiaoH3_SecondPassPrepare", types)
        self.assertIsNotNone(built.pass1_latent_node_id)
        self.assertIsNone(built.pass2_latent_node_id)
        self.assertEqual(built.metadata["width"], 448)
        self.assertEqual(built.metadata["height"], 768)
        self.assertEqual(built.metadata["frames"], 73)

    def test_pass2_refine_loads_pass1_stock_latent_without_rerunning_pass1(self):
        built = build_h3_workflow(
            {
                "prompt": "Refine existing pass1 draft",
                "checkpoint_id": "prism_uncensored",
                "mode": "pass2_refine",
                "parent_pass1_latent_file": "h3_job_pass1.safetensors",
            }
        )
        samplers = [n for n in built.workflow.values() if n["class_type"] == "SamplerCustomAdvanced"]
        self.assertEqual(len(samplers), 1)
        loaders = [
            n
            for n in built.workflow.values()
            if n["class_type"] == "AmiaomiaoH3_MiniMaxH3MotionContextLoadLatentClipStream"
        ]
        self.assertEqual(len(loaders), 1)
        self.assertTrue(loaders[0]["inputs"]["stock_format"])
        self.assertEqual(loaders[0]["inputs"]["folder"], "input")
        self.assertIsNone(built.pass1_latent_node_id)
        self.assertIsNotNone(built.pass2_latent_node_id)

    def test_latent_continuation_wires_motion_context_and_overlap_restore(self):
        built = build_h3_workflow(
            {
                "prompt": "Continuation segment 2",
                "mode": "two_pass",
                "parent_pass1_latent_file": "p1_prev.safetensors",
                "parent_pass2_latent_file": "p2_prev.safetensors",
                "overlap_frames": 22,
                "loras": [
                    {"filename": "action.safetensors", "strength": 0.8, "pass": "pass1"},
                    {"filename": "film.safetensors", "strength": 0.6, "pass": "pass2"},
                    {"filename": "char.safetensors", "strength": 0.9, "pass": "both"},
                ],
                "ref_image_files": ["ref1.png"],
                "first_frame_file": "first.png",
            }
        )
        types_list = [n["class_type"] for n in built.workflow.values()]
        self.assertEqual(types_list.count("AmiaomiaoH3_MiniMaxH3MotionContextClipStream"), 2)
        self.assertEqual(types_list.count("AmiaomiaoH3_MiniMaxH3OverlapRestoreClipStream"), 2)
        # With first_frame_file attached in two_pass, AddGuide runs for both Pass 1 and Pass 2 resolutions
        self.assertEqual(types_list.count("MiniMaxH3AddGuide"), 2)
        self.assertTrue(built.metadata["hasParentContinuation"])

        lora_names = [
            n["inputs"]["lora_name"]
            for n in built.workflow.values()
            if n["class_type"] == "LoraLoaderModelOnly"
        ]
        # 1 Turbo + action (pass1) + char (pass1) + film (pass2) + char (pass2)
        self.assertEqual(lora_names.count("action.safetensors"), 1)
        self.assertEqual(lora_names.count("film.safetensors"), 1)
        self.assertEqual(lora_names.count("char.safetensors"), 2)

    def test_ref_videos_wire_load_video_and_get_video_components(self):
        built = build_h3_workflow(
            {
                "prompt": "Character from <Picture 1> performs dance from <Video 1> synced to <Audio 1>",
                "checkpoint_id": "prism_uncensored",
                "mode": "two_pass",
                "aspect_ratio": "9:16",
                "seconds": 10.0,
                "ref_image_files": ["char.jpg"],
                "ref_video_files": ["dance.mp4"],
                "use_ref_video_audio": True,
            }
        )
        self.assertEqual(built.metadata["frames"], 243)
        self.assertEqual(built.metadata["width"], 768)
        self.assertEqual(built.metadata["height"], 1344)

        load_vid = [
            (nid, n) for nid, n in built.workflow.items() if n["class_type"] == "LoadVideo"
        ]
        self.assertEqual(len(load_vid), 1)
        self.assertEqual(load_vid[0][1]["inputs"]["file"], "dance.mp4")

        get_comp = [
            (nid, n)
            for nid, n in built.workflow.items()
            if n["class_type"] == "GetVideoComponents"
        ]
        self.assertEqual(len(get_comp), 1)
        self.assertEqual(get_comp[0][1]["inputs"]["video"], [load_vid[0][0], 0])

        r2v = next(
            n for n in built.workflow.values() if n["class_type"] == "MiniMaxH3ReferenceToVideo"
        )
        self.assertEqual(r2v["inputs"]["ref_videos.ref_video_0"], [get_comp[0][0], 0])
        self.assertEqual(r2v["inputs"]["ref_video_audios.ref_video_audio_0"], [get_comp[0][0], 1])

        # LoadVideo / GetVideoComponents must NOT be treated as model loaders
        req_classes = {cls for cls, _, _ in collect_model_requirements(built.workflow)}
        self.assertNotIn("LoadVideo", req_classes)
        self.assertNotIn("GetVideoComponents", req_classes)

        # Opting out of reference video audio disconnects ref_video_audios
        built_no_audio = build_h3_workflow(
            {
                "prompt": "Motion only from <Video 1>",
                "mode": "pass1",
                "ref_video_files": ["dance.mp4"],
                "use_ref_video_audio": False,
            }
        )
        r2v_no_audio = next(
            n
            for n in built_no_audio.workflow.values()
            if n["class_type"] == "MiniMaxH3ReferenceToVideo"
        )
        self.assertIn("ref_videos.ref_video_0", r2v_no_audio["inputs"])
        self.assertNotIn("ref_video_audios.ref_video_audio_0", r2v_no_audio["inputs"])

    def test_1080p_resolution_tier_and_dual_ref_images(self):
        built = build_h3_workflow(
            {
                "prompt": "HD showcase with <Picture 1> and <Picture 2> following <Video 1>",
                "checkpoint_id": "prism_uncensored",
                "mode": "two_pass",
                "aspect_ratio": "9:16",
                "resolution": "1080p",
                "seconds": 5.0,
                "ref_image_files": ["front.jpg", "back.jpg"],
                "ref_video_files": ["dance.mp4"],
            }
        )
        self.assertEqual(built.metadata["pass1Width"], 544)
        self.assertEqual(built.metadata["pass1Height"], 960)
        self.assertEqual(built.metadata["width"], 1088)
        self.assertEqual(built.metadata["height"], 1920)
        self.assertEqual(built.metadata["frames"], 124)

        r2v = next(
            n for n in built.workflow.values() if n["class_type"] == "MiniMaxH3ReferenceToVideo"
        )
        self.assertIn("ref_images.ref_image_0", r2v["inputs"])
        self.assertIn("ref_images.ref_image_1", r2v["inputs"])
        self.assertIn("ref_videos.ref_video_0", r2v["inputs"])

    def test_ph3_image_workflow_wires_1_indexed_refs_and_official_8step_sigmas(self):
        built = build_ph3_image_workflow(
            {
                "prompt": "subject_definitions:\n<Subject 1> is from <Picture 1>.",
                "aspect_ratio": "3:4",
                "seed": 77,
                "ref_image_files": ["src.jpg", "portrait.png"],
                "job_prefix": "ph3_unit",
            }
        )
        self.assertEqual(built.metadata["width"], 1760)
        self.assertEqual(built.metadata["height"], 2368)
        self.assertEqual(built.metadata["refImageCount"], 2)

        cond = next(n for n in built.workflow.values() if n["class_type"] == "PH3ImageConditioning")
        self.assertIn("images.image_1", cond["inputs"])
        self.assertIn("images.image_2", cond["inputs"])
        self.assertNotIn("images.image_0", cond["inputs"])

        shift = next(n for n in built.workflow.values() if n["class_type"] == "MiniMaxH3SigmaShift")
        self.assertEqual(shift["inputs"]["shift_video"], 1.0)
        self.assertEqual(shift["inputs"]["shift_audio"], 1.0)

        sigmas = next(n for n in built.workflow.values() if n["class_type"] == "ManualSigmas")
        self.assertEqual(len(sigmas["inputs"]["sigmas"].split(",")), 9)

        req_classes = {cls for cls, _, _ in collect_model_requirements(built.workflow)}
        self.assertEqual(req_classes, {"UNETLoader", "CLIPLoader", "VAELoader"})

    def test_standalone_audio_refs_are_ordered_and_shared_across_keyframe_passes(self):
        spec = {
            "prompt": "Voice <Audio 1> with ambience <Audio 2> and <Audio 3>",
            "ref_video_files": ["pose.mp4"], "use_ref_video_audio": False,
            "ref_audio_files": ["voice.wav", "room.ogg", "door.wav"],
            "first_frame_file": "opening.png",
        }
        graph = build_h3_workflow(spec).workflow
        references = [n["inputs"] for n in graph.values() if n["class_type"] == "MiniMaxH3ReferenceToVideo"]
        self.assertEqual(len(references), 2)
        self.assertEqual(sum(n["class_type"] == "LoadAudio" for n in graph.values()), 3)
        for ref in references:
            self.assertNotIn("ref_video_audios.ref_video_audio_0", ref)
            self.assertEqual(
                [graph[ref[f"ref_audios.ref_audio_{i}"][0]]["inputs"]["audio"] for i in range(3)],
                spec["ref_audio_files"],
            )
        for invalid in (["a.wav"] * 4, ["", "b.wav"], "a.wav"):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                build_h3_workflow({**spec, "ref_audio_files": invalid})

    def test_validation_rejects_bad_inputs(self):
        with self.assertRaises(ValueError):
            build_h3_workflow({"prompt": "   "})
        with self.assertRaises(ValueError):
            build_h3_workflow({"prompt": "ok", "checkpoint_id": "nonexistent"})
        with self.assertRaises(ValueError):
            build_h3_workflow({"prompt": "ok", "mode": "pass2_refine"})
        with self.assertRaises(ValueError):
            build_h3_workflow({"prompt": "ok", "overlap_frames": 13})


class _FakeResp:
    def __init__(self, *, status_code=200, json_data=None, body=b"", headers=None, text=""):
        self.status_code = status_code
        self._json = json_data
        self._body = body
        self.headers = headers or {}
        self.text = text

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False

    def raise_for_status(self):
        if self.status_code >= 400:
            raise RuntimeError(f"HTTP {self.status_code}")

    def json(self):
        return self._json

    def iter_content(self, chunk_size=1024):
        if self._body:
            yield self._body


class _FakeWS:
    def __init__(self, messages: list[str]):
        self._messages = list(messages)

    def recv(self):
        if not self._messages:
            raise TimeoutError("done")
        return self._messages.pop(0)

    def close(self):
        pass


class TestHandler(unittest.TestCase):
    def test_idle_websocket_keeps_streaming_after_cold_start(self):
        class WebSocketTimeoutException(Exception):
            pass

        client = Mock(WebSocketTimeoutException=WebSocketTimeoutException)
        ws = client.create_connection.return_value
        ws.recv.side_effect = [
            WebSocketTimeoutException("Connection timed out"),
            json.dumps({"type": "executing", "data": {"prompt_id": "one", "node": "7"}}),
            json.dumps({"type": "executing", "data": {"prompt_id": "one", "node": None}}),
        ]
        phases = []
        done = {"outputs": {"8": {}}}
        get = Mock(side_effect=[_FakeResp(json_data={}), _FakeResp(json_data={"one": done})])
        post = Mock(return_value=_FakeResp(json_data={"prompt_id": "one"}))
        with patch.dict(sys.modules, {"websocket": client}):
            result = execute_comfy_prompt(
                {}, node_phases={"7": "pass1_sampling"}, progress_callback=phases.append,
                http_post=post, http_get=get,
            )
        self.assertEqual(result, ("one", done))
        self.assertEqual(phases, ["pass1_sampling"])
        post.assert_called_once()
        ws.close.assert_called_once()

    def test_history_error_during_idle_websocket_is_not_a_success(self):
        failure = {"status": {"status_str": "error", "messages": ["sampler failed"]}}
        with self.assertRaisesRegex(RuntimeError, "sampler failed"):
            execute_comfy_prompt(
                {}, ws_factory=lambda _: _FakeWS([]),
                http_post=lambda *a, **kw: _FakeResp(json_data={"prompt_id": "one"}),
                http_get=lambda *a, **kw: _FakeResp(json_data={"one": failure}),
            )

    def test_path_safety_rejects_traversal(self):
        for bad in ("", "../a.png", "a/b.png", "a\\b.png", ".."):
            with self.assertRaises(ValueError):
                safe_basename(bad)
        for bad in ("", "/etc/passwd", "a/../b", "C:/foo"):
            with self.assertRaises(ValueError):
                safe_relative_subpath(bad)

    def test_lora_fetch_enforces_ssrf_and_sha256(self):
        with tempfile.TemporaryDirectory() as td:
            lora_dir = Path(td)
            body = b"fake-lora-weights"
            good_sha = hashlib.sha256(body).hexdigest()

            with self.assertRaises(ValueError):
                ensure_h3_loras(
                    [{"source": "civitai", "filename": "x.safetensors", "url": "https://evil.test/x"}],
                    lora_dir=lora_dir,
                )
            with self.assertRaises(ValueError):
                ensure_h3_loras(
                    [{"source": "r2", "filename": "x.safetensors", "url": "http://insecure/x"}],
                    lora_dir=lora_dir,
                )

            ensure_h3_loras(
                [
                    {
                        "source": "huggingface",
                        "filename": "ok.safetensors",
                        "url": "https://huggingface.co/org/repo/resolve/main/ok.safetensors",
                        "sha256": good_sha,
                    }
                ],
                lora_dir=lora_dir,
                http_get=lambda *a, **kw: _FakeResp(body=body, headers={"content-length": str(len(body))}),
            )
            self.assertEqual((lora_dir / "ok.safetensors").read_bytes(), body)

    def test_run_h3_job_end_to_end_uploads_artifacts_and_cleans_temp_files(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            in_dir = root / "input"
            out_dir = root / "output"
            vol_dir = root / "volume"
            (vol_dir / "probe-outputs" / "prev").mkdir(parents=True)
            (vol_dir / "probe-outputs" / "prev" / "p1.safetensors").write_bytes(b"PREV-P1")

            captured_prompt: dict = {}
            put_calls: dict[str, bytes] = {}
            phases: list[str] = []

            def fake_post(url, json=None, timeout=30):
                captured_prompt["payload"] = json["prompt"]
                # Synthesize ComfyUI output files matching the job prefix
                save_vid_node = next(
                    (nid, n) for nid, n in json["prompt"].items() if n["class_type"] == "SaveVideo"
                )
                prefix = save_vid_node[1]["inputs"]["filename_prefix"]
                job_folder = prefix.split("/")[0]
                (out_dir / job_folder).mkdir(parents=True, exist_ok=True)
                (out_dir / job_folder / "output_00001_.mp4").write_bytes(b"FAKE-MP4")
                (out_dir / job_folder / "pass1_00001.safetensors").write_bytes(b"FAKE-P1")
                (out_dir / job_folder / "pass2_00001.safetensors").write_bytes(b"FAKE-P2")
                captured_prompt["job_folder"] = job_folder
                captured_prompt["video_nid"] = save_vid_node[0]
                lat_nodes = [
                    nid
                    for nid, n in json["prompt"].items()
                    if n["class_type"] == "AmiaomiaoH3_MiniMaxH3MotionContextSaveLatentClipStream"
                ]
                captured_prompt["p1_nid"] = lat_nodes[0]
                captured_prompt["p2_nid"] = lat_nodes[1]
                return _FakeResp(json_data={"prompt_id": "pid-1"})

            def fake_get(url, **kw):
                if "/history/pid-1" in url:
                    jf = captured_prompt["job_folder"]
                    return _FakeResp(
                        json_data={
                            "pid-1": {
                                "status": {"status_str": "success"},
                                "outputs": {
                                    captured_prompt["video_nid"]: {
                                        "images": [
                                            {"filename": "output_00001_.mp4", "subfolder": jf, "type": "output"}
                                        ]
                                    },
                                    captured_prompt["p1_nid"]: {
                                        "latents": [
                                            {"filename": "pass1_00001.safetensors", "subfolder": jf, "type": "output"}
                                        ]
                                    },
                                    captured_prompt["p2_nid"]: {
                                        "latents": [
                                            {"filename": "pass2_00001.safetensors", "subfolder": jf, "type": "output"}
                                        ]
                                    },
                                },
                            }
                        }
                    )
                raise AssertionError(f"Unexpected GET {url}")

            def fake_put(url, data=None, headers=None, timeout=300):
                put_calls[url] = data.read()
                return _FakeResp(status_code=200)

            def fake_ws(url):
                return _FakeWS(
                    [
                        json.dumps({"type": "executing", "data": {"prompt_id": "pid-1", "node": "1"}}),
                        json.dumps({"type": "executing", "data": {"prompt_id": "pid-1", "node": None}}),
                    ]
                )

            result = run_h3_job(
                {
                    "volume_input_files": [
                        {"filename": "prev_p1.safetensors", "volume_relpath": "probe-outputs/prev/p1.safetensors"}
                    ],
                    "h3_spec": {
                        "prompt": "Rainy neon alley",
                        "checkpoint_id": "prism_uncensored",
                        "mode": "two_pass",
                        "parent_pass1_latent_file": "prev_p1.safetensors",
                    },
                    "output_uploads": {
                        "video": {"url": "https://r2.test/video.mp4", "content_type": "video/mp4"},
                        "pass1_latent": {
                            "url": "https://r2.test/p1.safetensors",
                            "content_type": "application/octet-stream",
                        },
                        "pass2_latent": {
                            "url": "https://r2.test/p2.safetensors",
                            "content_type": "application/octet-stream",
                        },
                    },
                    "save_probe_dir": "run-1/clip1",
                },
                progress_callback=phases.append,
                comfy_input_dir=in_dir,
                comfy_output_dir=out_dir,
                volume_root=vol_dir,
                wait_models_fn=lambda wf: None,
                http_get=fake_get,
                http_post=fake_post,
                http_put=fake_put,
                ws_factory=fake_ws,
            )

            self.assertTrue(result["uploaded"])
            self.assertEqual(put_calls["https://r2.test/video.mp4"], b"FAKE-MP4")
            self.assertEqual(put_calls["https://r2.test/p1.safetensors"], b"FAKE-P1")
            self.assertEqual(put_calls["https://r2.test/p2.safetensors"], b"FAKE-P2")
            self.assertEqual(
                (vol_dir / "probe-outputs" / "run-1" / "clip1" / "output.mp4").read_bytes(),
                b"FAKE-MP4",
            )
            # Temp files in ComfyUI input/output must be cleaned up after the job
            self.assertEqual(list(in_dir.iterdir()), [])
            self.assertEqual(list(out_dir.iterdir()), [])
            self.assertIn("downloading_models", phases)
            self.assertIn("uploading_output", phases)

    def test_rewrite_spec_inputs_rewrites_ref_video_and_image_lists(self):
        from h3.handler import _rewrite_spec_inputs

        rewritten = _rewrite_spec_inputs(
            {
                "prompt": "Test",
                "ref_image_files": ["char.jpg"],
                "ref_video_files": ["dance.mp4"],
                "ref_audio_files": ["bgm.wav"],
            },
            {
                "char.jpg": "h3_abc_char.jpg",
                "dance.mp4": "h3_abc_dance.mp4",
                "bgm.wav": "h3_abc_bgm.wav",
            },
        )
        self.assertEqual(rewritten["ref_image_files"], ["h3_abc_char.jpg"])
        self.assertEqual(rewritten["ref_video_files"], ["h3_abc_dance.mp4"])
        self.assertEqual(rewritten["ref_audio_files"], ["h3_abc_bgm.wav"])

    def test_run_ph3_image_job_and_ref_sheet_compositor(self):
        from PIL import Image

        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            in_dir = root / "input"
            out_dir = root / "output"
            vol_dir = root / "volume"
            (vol_dir / "probe-inputs").mkdir(parents=True)
            src_img = vol_dir / "probe-inputs" / "src.png"
            Image.new("RGB", (64, 96), (200, 40, 60)).save(src_img)

            captured: dict = {}

            def fake_post(url, json=None, timeout=30):
                save_node = next(
                    (nid, n) for nid, n in json["prompt"].items() if n["class_type"] == "SaveImage"
                )
                prefix = save_node[1]["inputs"]["filename_prefix"]
                jf = prefix.split("/")[0]
                (out_dir / jf).mkdir(parents=True, exist_ok=True)
                Image.new("RGB", (128, 192), (255, 255, 255)).save(out_dir / jf / "ph3_00001_.png")
                captured["jf"] = jf
                captured["save_nid"] = save_node[0]
                return _FakeResp(json_data={"prompt_id": "ph3-pid-1"})

            def fake_get(url, **kw):
                if "/history/ph3-pid-1" in url:
                    return _FakeResp(
                        json_data={
                            "ph3-pid-1": {
                                "status": {"status_str": "success"},
                                "outputs": {
                                    captured["save_nid"]: {
                                        "images": [
                                            {"filename": "ph3_00001_.png", "subfolder": captured["jf"], "type": "output"}
                                        ]
                                    }
                                },
                            }
                        }
                    )
                raise AssertionError(f"Unexpected GET {url}")

            res = run_ph3_image_job(
                {
                    "volume_input_files": [{"filename": "src.png", "volume_relpath": "probe-inputs/src.png"}],
                    "ph3_spec": {
                        "prompt": "subject_definitions:\n<Subject 1> is from <Picture 1>.",
                        "aspect_ratio": "3:4",
                        "ref_image_files": ["src.png"],
                    },
                    "save_probe_dir": "ph3-unit/01_portrait",
                },
                comfy_input_dir=in_dir,
                comfy_output_dir=out_dir,
                volume_root=vol_dir,
                wait_models_fn=lambda wf: None,
                http_get=fake_get,
                http_post=fake_post,
                ws_factory=lambda url: _FakeWS(
                    [json.dumps({"type": "executing", "data": {"prompt_id": "ph3-pid-1", "node": None}})]
                ),
            )
            self.assertEqual(res["width"], 128)
            self.assertEqual(res["height"], 192)
            self.assertEqual(res["probeFiles"]["image"], "probe-outputs/ph3-unit/01_portrait/output.png")
            self.assertEqual(list(in_dir.iterdir()), [])
            self.assertEqual(list(out_dir.iterdir()), [])

            # Verify ref_sheet compositor creates pure-white sheet and blurs ONLY targeted face oval
            panels = []
            for idx, (w, h) in enumerate([(150, 200), (112, 200), (112, 200), (112, 200)]):
                im = Image.new("RGB", (w, h), (255, 255, 255))
                # Draw a high-contrast black dot at the center of the face box (0.5, 0.15)
                im.putpixel((w // 2, int(h * 0.15)), (0, 0, 0))
                p = root / f"p{idx}.png"
                im.save(p)
                panels.append(p)
            out_sheet = compose_amiaomiao_ref_sheet(
                panels,
                root / "sheet.png",
                target_height=200,
                padding=10,
                blur_panel_boxes={1: (0.5, 0.15, 0.2, 0.1)},
            )
            with Image.open(out_sheet) as composed:
                self.assertEqual(composed.size, (150 + 112 * 3 + 10 * 5, 220))
                # Panel 0 (portrait) black dot at (10 + 75, 10 + 30) stayed crisp black
                self.assertEqual(composed.getpixel((10 + 75, 10 + 30)), (0, 0, 0))
                # Panel 1 (front) black dot at (10 + 150 + 10 + 56, 10 + 30) was blurred toward white
                self.assertGreater(composed.getpixel((10 + 150 + 10 + 56, 10 + 30))[0], 100)

    def test_compose_fnoji_6panel_sheet_layout(self):
        from PIL import Image

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            panels = []
            for idx in range(6):
                im = Image.new("RGB", (320, 400), (40 * idx, 100, 180))
                p = root / f"f{idx}.png"
                im.save(p)
                panels.append(p)
            out = compose_fnoji_6panel_sheet(panels, root / "sheet6.png", canvas_size=1024, gap=8)
            with Image.open(out) as composed:
                self.assertEqual(composed.size, (1024, 1024))
                # Panel 0 top-left cell pixel matches panel 0 color
                self.assertEqual(composed.getpixel((50, 50)), (0, 100, 180))
                # Panel 5 bottom-right cell pixel matches panel 5 color
                self.assertEqual(composed.getpixel((900, 900)), (200, 100, 180))


class TestRefModSupport(unittest.TestCase):
    def test_build_refmod_extract_workflow_image_and_video(self):
        built = build_refmod_extract_workflow(
            {
                "name": "wuwa_char",
                "subfolder": "bench",
                "mode": "Full Reference",
                "ref_image_files": ["sheet.png"],
                "ref_video_files": ["turn.mp4"],
                "ref_resolution": 1024,
                "latent_frames": 22,
                "image_refs": "separate",
            }
        )
        extract = built.workflow[built.extract_node_id]
        self.assertEqual(extract["class_type"], "MiniMaxH3RefModExtract")
        self.assertEqual(extract["inputs"]["name"], "wuwa_char")
        self.assertEqual(extract["inputs"]["subfolder"], "bench")
        self.assertEqual(extract["inputs"]["mode"], "Full Reference")
        self.assertEqual(extract["inputs"]["image_refs"], "separate")
        self.assertIn("refs_image.ref_image_1", extract["inputs"])
        self.assertIn("refs_video.ref_video_1", extract["inputs"])
        reqs = collect_model_requirements(built.workflow)
        self.assertEqual(len(reqs), 1)
        self.assertEqual(reqs[0][0], "VAELoader")

    def test_build_h3_workflow_with_refmods_reuses_apply_when_retentions_match(self):
        built = build_h3_workflow(
            {
                "prompt": "Character dancing",
                "mode": "two_pass",
                "refmods": [
                    {"name": "bench/wuwa_sheet", "strength": 1.0, "copies": 1},
                    {"name": "bench/wuwa_turn", "strength": 0.85, "copies": 2},
                ],
                "refmod_retention": 0.9,
            }
        )
        loaders = [n for n in built.workflow.values() if n["class_type"] == "MiniMaxH3RefModsLoader"]
        applies = [n for n in built.workflow.values() if n["class_type"] == "MiniMaxH3RefModApply"]
        r2vs = [n for n in built.workflow.values() if n["class_type"] == "MiniMaxH3ReferenceToVideo"]
        self.assertEqual(len(loaders), 1)
        self.assertEqual(len(applies), 1)
        self.assertEqual(len(r2vs), 1)
        self.assertEqual(loaders[0]["inputs"]["mod_1"], "bench/wuwa_sheet")
        self.assertEqual(loaders[0]["inputs"]["mod_2"], "bench/wuwa_turn")
        self.assertEqual(loaders[0]["inputs"]["copies_2"], 2)
        self.assertEqual(loaders[0]["inputs"]["mod_3"], "(none)")
        self.assertAlmostEqual(applies[0]["inputs"]["retention"], 0.9)
        self.assertEqual(built.metadata["refmodCount"], 2)

    def test_build_h3_workflow_with_split_refmod_retentions(self):
        built = build_h3_workflow(
            {
                "prompt": "Character dancing",
                "mode": "two_pass",
                "refmods": [{"name": "bench/wuwa_turn", "strength": 1.0}],
                "refmod_retention_pass1": 1.0,
                "refmod_retention_pass2": 0.65,
            }
        )
        applies = [n for n in built.workflow.values() if n["class_type"] == "MiniMaxH3RefModApply"]
        r2vs = [n for n in built.workflow.values() if n["class_type"] == "MiniMaxH3ReferenceToVideo"]
        self.assertEqual(len(r2vs), 1)
        self.assertEqual(len(applies), 2)
        self.assertAlmostEqual(applies[0]["inputs"]["retention"], 1.0)
        self.assertAlmostEqual(applies[1]["inputs"]["retention"], 0.65)

    def test_build_h3_workflow_pass2_only_refmod_skips_pass1_apply(self):
        built = build_h3_workflow(
            {
                "prompt": "Character dancing",
                "mode": "two_pass",
                "refmods": [{"name": "bench/chisa_turn", "strength": 1.0}],
                "refmod_retention_pass1": 0.0,
                "refmod_retention_pass2": 0.50,
            }
        )
        applies = [n for n in built.workflow.values() if n["class_type"] == "MiniMaxH3RefModApply"]
        r2vs = [n for n in built.workflow.values() if n["class_type"] == "MiniMaxH3ReferenceToVideo"]
        guiders = [n for n in built.workflow.values() if n["class_type"] == "BasicGuider"]
        self.assertEqual(len(r2vs), 1)
        self.assertEqual(len(applies), 1)
        self.assertAlmostEqual(applies[0]["inputs"]["retention"], 0.50)
        # Pass 1 guider connects directly to R2V (zero RefMod tokens in Pass 1)
        r2v_id = [nid for nid, n in built.workflow.items() if n["class_type"] == "MiniMaxH3ReferenceToVideo"][0]
        self.assertEqual(guiders[0]["inputs"]["conditioning"], [r2v_id, 0])

    def test_run_refmod_extract_job_copies_probe_and_parses_details(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            in_dir = root / "input"
            vol_root = root / "vol"
            in_dir.mkdir()
            (vol_root / "probe-inputs").mkdir(parents=True)
            src_img = vol_root / "probe-inputs" / "sheet.png"
            src_img.write_bytes(b"fake-png")
            saved_mod = vol_root / "models" / "refmods" / "bench" / "wuwa_sheet.safetensors"
            saved_mod.parent.mkdir(parents=True)
            saved_mod.write_bytes(b"safetensors-payload")

            captured_prompt: dict = {}

            class _Resp:
                def __init__(self, status_code: int, payload: dict):
                    self.status_code = status_code
                    self._payload = payload
                    self.text = json.dumps(payload)

                def json(self):
                    return self._payload

                def raise_for_status(self):
                    if self.status_code >= 400:
                        raise RuntimeError(self.text)

            def fake_post(url, json=None, timeout=30):
                captured_prompt["workflow"] = json["prompt"]
                return _Resp(200, {"prompt_id": "pid-rm-1"})

            def fake_get(url, timeout=15):
                extract_id = [
                    nid
                    for nid, n in captured_prompt["workflow"].items()
                    if n["class_type"] == "MiniMaxH3RefModExtract"
                ][0]
                details = {
                    "name": "wuwa_sheet",
                    "kind": "image",
                    "tokens": 2016,
                    "saved_paths": [str(saved_mod)],
                }
                return _Resp(
                    200,
                    {
                        "pid-rm-1": {
                            "status": {"completed": True},
                            "outputs": {extract_id: {"text": [json.dumps(details)]}},
                        }
                    },
                )

            res = run_refmod_extract_job(
                {
                    "volume_input_files": [
                        {"filename": "sheet.png", "volume_relpath": "probe-inputs/sheet.png"}
                    ],
                    "refmod_extract_spec": {
                        "name": "wuwa_sheet",
                        "subfolder": "bench",
                        "ref_image_files": ["sheet.png"],
                    },
                    "save_probe_dir": "tag1/refmod_sheet",
                },
                comfy_input_dir=in_dir,
                volume_root=vol_root,
                wait_models_fn=lambda _wf: None,
                http_get=fake_get,
                http_post=fake_post,
                ws_factory=lambda _url: (_ for _ in ()).throw(RuntimeError("skip ws")),
            )
            self.assertEqual(res["modName"], "bench/wuwa_sheet")
            self.assertEqual(res["details"]["tokens"], 2016)
            self.assertEqual(res["sizeBytes"], len(b"safetensors-payload"))
            self.assertTrue((vol_root / res["probeFiles"]["refmod"]).is_file())


if __name__ == "__main__":
    unittest.main()

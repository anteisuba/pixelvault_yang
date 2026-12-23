"""Unit tests for MiniMax H3 catalog, workflow builder, and native ComfyUI handler."""

from __future__ import annotations

import hashlib
import json
from pathlib import Path
import sys
import tempfile
import unittest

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
    run_h3_job,
    safe_basename,
    safe_relative_subpath,
    stage_input_files,
)
from h3.workflow_builder import build_h3_workflow  # noqa: E402


class TestCatalog(unittest.TestCase):
    def test_all_core_assets_have_valid_sha256_and_hf_urls(self):
        self.assertGreaterEqual(len(H3_CORE_ASSETS), 7)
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
        self.assertIn("BlockSparseAttention", types)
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


if __name__ == "__main__":
    unittest.main()

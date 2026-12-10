import base64
import hashlib
import io
import json
import os
import sys
import tempfile
import types
import unittest
from unittest.mock import patch

from PIL import Image, PngImagePlugin

# `runpod` is bundled in the worker-comfyui container, not in local dev Python.
if "runpod" not in sys.modules:
    sys.modules["runpod"] = types.SimpleNamespace(
        serverless=types.SimpleNamespace(start=lambda *a, **kw: None)
    )

import rp_handler  # noqa: E402


class FakeResponse:
    def __init__(self, body=b"", status_code=200, headers=None):
        self._body = body
        self.status_code = status_code
        self.headers = headers or {"content-length": str(len(body))}

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc, tb):
        return False

    def raise_for_status(self):
        if self.status_code >= 400:
            raise RuntimeError(f"HTTP {self.status_code}")

    def iter_content(self, chunk_size=1024):
        for offset in range(0, len(self._body), chunk_size):
            yield self._body[offset : offset + chunk_size]


def make_png_with_evidence(size=(48, 64)):
    evidence = {
        "version": 1,
        "evidence": "loader-output",
        "models": [
            {
                "kind": "diffusion_model",
                "filename": "moss_image_sft_bf16.safetensors",
                "sha256": "a" * 64,
                "sizeBytes": 123,
            }
        ],
    }
    stream = io.BytesIO()
    info = PngImagePlugin.PngInfo()
    info.add_text("pixelvaultExecution", json.dumps(evidence))
    Image.new("RGB", size).save(stream, format="PNG", pnginfo=info)
    return stream.getvalue(), evidence


class RpHandlerV2Test(unittest.TestCase):
    def test_ensure_loras_allows_civitai_and_hf_with_sha_and_r2_backfill(self):
        payload = b"safetensors-lora-payload"
        digest = hashlib.sha256(payload).hexdigest()
        puts = []

        def fake_get(url, stream=True, timeout=None, headers=None):
            return FakeResponse(body=payload)

        def fake_put(url, data=None, headers=None, timeout=None):
            puts.append((url, data.read(), headers))
            return FakeResponse(status_code=200)

        with tempfile.TemporaryDirectory() as tmp:
            lora_dir = os.path.join(tmp, "loras")
            with (
                patch.object(rp_handler, "LORA_DIR", lora_dir),
                patch.object(rp_handler, "CHECKPOINT_DIR", os.path.join(tmp, "ckpt")),
                patch.object(
                    rp_handler, "DIFFUSION_MODELS_DIR", os.path.join(tmp, "unet")
                ),
                patch.object(rp_handler, "VOLUME_ROOT", tmp),
                patch.object(
                    rp_handler,
                    "DOWNLOAD_HISTORY_PATH",
                    os.path.join(tmp, "history.jsonl"),
                ),
                patch.object(rp_handler, "CIVITAI_TOKEN", "secret-token"),
                patch.object(rp_handler.requests, "get", side_effect=fake_get),
                patch.object(rp_handler.requests, "put", side_effect=fake_put),
            ):
                rp_handler.ensure_loras(
                    [
                        {
                            "filename": "civitai-42.safetensors",
                            "url": "https://civitai.com/api/download/models/42",
                            "source": "civitai",
                            "sha256": digest,
                            "r2_cache_put_url": "https://r2.example.com/put/civitai-42",
                        },
                        {
                            "filename": "hf-abc-style.safetensors",
                            "url": "https://huggingface.co/org/repo/resolve/main/style.safetensors",
                            "source": "huggingface",
                            "sha256": digest,
                        },
                    ]
                )
            self.assertEqual(len(puts), 1)
            self.assertEqual(puts[0][0], "https://r2.example.com/put/civitai-42")
            self.assertEqual(puts[0][1], payload)
            self.assertEqual(puts[0][2]["If-None-Match"], "*")

    def test_ensure_loras_blocks_ssrf_and_oversized_downloads(self):
        with tempfile.TemporaryDirectory() as tmp:
            lora_dir = os.path.join(tmp, "loras")
            with (
                patch.object(rp_handler, "LORA_DIR", lora_dir),
                patch.object(rp_handler, "LORA_MAX_BYTES", 8),
                patch.object(
                    rp_handler.requests,
                    "get",
                    return_value=FakeResponse(body=b"0123456789"),
                ),
            ):
                with self.assertRaisesRegex(ValueError, "SSRF blocked"):
                    rp_handler.ensure_loras(
                        [
                            {
                                "filename": "x.safetensors",
                                "url": "https://evil.example.com/x.safetensors",
                                "source": "civitai",
                            }
                        ]
                    )
                with self.assertRaisesRegex(ValueError, "exceeds maximum size"):
                    rp_handler.ensure_loras(
                        [
                            {
                                "filename": "big.safetensors",
                                "url": "https://huggingface.co/org/repo/resolve/main/big.safetensors",
                                "source": "huggingface",
                            }
                        ]
                    )

    def test_handler_direct_r2_output_upload_and_progress_phases(self):
        raw_png, evidence = make_png_with_evidence((64, 96))
        phases = []
        puts = []

        def fake_base_handler(job):
            return {"images": [{"data": base64.b64encode(raw_png).decode("ascii")}]}

        def fake_put(url, data=None, headers=None, timeout=None):
            puts.append((url, data, headers))
            return FakeResponse(status_code=200)

        with tempfile.TemporaryDirectory() as tmp:
            with (
                patch.object(rp_handler, "LORA_DIR", os.path.join(tmp, "loras")),
                patch.object(rp_handler, "CHECKPOINT_DIR", os.path.join(tmp, "ckpt")),
                patch.object(
                    rp_handler, "DIFFUSION_MODELS_DIR", os.path.join(tmp, "unet")
                ),
                patch.object(rp_handler, "VOLUME_ROOT", tmp),
                patch.object(
                    rp_handler,
                    "CACHE_MANIFEST_PATH",
                    os.path.join(tmp, "manifest.json"),
                ),
                patch.object(
                    rp_handler,
                    "DOWNLOAD_HISTORY_PATH",
                    os.path.join(tmp, "history.jsonl"),
                ),
                patch.object(rp_handler, "base_handler", fake_base_handler),
                patch.object(rp_handler, "await_model_visibility", lambda wf: None),
                patch.object(rp_handler.requests, "put", side_effect=fake_put),
            ):
                result = rp_handler.handler(
                    {
                        "id": "fc-test",
                        "input": {
                            "workflow": {
                                "save": {"class_type": "PixelVaultSaveImage"}
                            },
                            "output_upload": {
                                "url": "https://r2.example.com/put/image/out.png",
                                "content_type": "image/png",
                                "cache_control": "public, max-age=31536000, immutable",
                            },
                        },
                    },
                    progress_callback=phases.append,
                )

        self.assertEqual(
            phases,
            [
                "downloading_models",
                "waiting_for_models",
                "generating",
                "uploading_output",
            ],
        )
        self.assertTrue(result["uploaded"])
        self.assertNotIn("images", result)
        self.assertEqual(result["width"], 64)
        self.assertEqual(result["height"], 96)
        self.assertEqual(result["sizeBytes"], len(raw_png))
        self.assertEqual(
            result["runnerExecution"],
            {**evidence, "imageSha256": hashlib.sha256(raw_png).hexdigest()},
        )
        self.assertEqual(len(puts), 1)
        self.assertEqual(puts[0][1], raw_png)
        self.assertEqual(
            puts[0][2],
            {
                "Content-Type": "image/png",
                "If-None-Match": "*",
                "Cache-Control": "public, max-age=31536000, immutable",
            },
        )

    def test_upload_output_treats_412_as_idempotent_retry(self):
        raw_png, _ = make_png_with_evidence(size=(32, 48))
        raw_output = {
            "images": [
                {
                    "filename": "out.png",
                    "type": "base64",
                    "data": base64.b64encode(raw_png).decode("ascii"),
                }
            ]
        }
        with patch.object(
            rp_handler.requests,
            "put",
            return_value=FakeResponse(status_code=412),
        ):
            result = rp_handler._upload_output_to_r2(
                raw_output,
                {},
                {
                    "url": "https://r2.example.com/put/image/out.png",
                    "content_type": "image/png",
                    "cache_control": None,
                },
            )
        self.assertTrue(result["uploaded"])
        self.assertEqual(result["width"], 32)
        self.assertEqual(result["height"], 48)
        self.assertEqual(result["sizeBytes"], len(raw_png))

    def test_ensure_detectors_caches_allowlisted_hf_models_and_rejects_unknown(self):
        body = b"fake-onnx-detector-bytes"
        sha = hashlib.sha256(body).hexdigest()
        with tempfile.TemporaryDirectory() as tmp:
            with (
                patch.object(rp_handler, "DETECTOR_DIR", tmp),
                patch.object(
                    rp_handler,
                    "DETECTOR_SHA256_ALLOWLIST",
                    {"anime_face_detect_v1.4_s.onnx": sha},
                ),
                patch.object(
                    rp_handler,
                    "DOWNLOAD_HISTORY_PATH",
                    os.path.join(tmp, "history.jsonl"),
                ),
                patch.object(
                    rp_handler.requests,
                    "get",
                    return_value=FakeResponse(body),
                ),
            ):
                rp_handler.ensure_detectors(
                    [
                        {
                            "filename": "anime_face_detect_v1.4_s.onnx",
                            "source": "huggingface",
                            "url": "https://huggingface.co/deepghs/anime_face_detection/resolve/abc/model.onnx",
                            "sha256": sha,
                        }
                    ]
                )
                self.assertTrue(
                    os.path.exists(os.path.join(tmp, "anime_face_detect_v1.4_s.onnx"))
                )
                with self.assertRaisesRegex(ValueError, "unknown detector"):
                    rp_handler.ensure_detectors(
                        [
                            {
                                "filename": "evil.onnx",
                                "source": "huggingface",
                                "url": "https://huggingface.co/x/y/resolve/main/evil.onnx",
                                "sha256": sha,
                            }
                        ]
                    )
                with self.assertRaisesRegex(ValueError, "SSRF blocked"):
                    rp_handler.ensure_detectors(
                        [
                            {
                                "filename": "anime_face_detect_v1.4_s.onnx",
                                "source": "huggingface",
                                "url": "https://evil.example.com/model.onnx",
                                "sha256": sha,
                            }
                        ]
                    )


    def test_ensure_loras_sends_user_agent_without_token_and_surfaces_early_access(self):
        seen_headers = []
        early_access_body = (
            b'{"error":"Early Access","deadline":"2026-12-09T09:21:56.490Z",'
            b'"message":"This asset is in Early Access."}'
        )

        def fake_get(url, stream=True, timeout=None, headers=None):
            seen_headers.append(headers)
            return FakeResponse(body=early_access_body, status_code=403)

        with tempfile.TemporaryDirectory() as tmp:
            with (
                patch.object(rp_handler, "LORA_DIR", os.path.join(tmp, "loras")),
                patch.object(rp_handler, "CIVITAI_TOKEN", None),
                patch.object(rp_handler.requests, "get", side_effect=fake_get),
            ):
                with self.assertRaisesRegex(RuntimeError, "HTTP 403.*Early Access"):
                    rp_handler.ensure_loras(
                        [
                            {
                                "filename": "civitai-3497136.safetensors",
                                "url": "https://civitai.com/api/download/models/3497136",
                                "source": "civitai",
                            }
                        ]
                    )
        self.assertEqual(seen_headers, [{"User-Agent": "pixelvault-runner/1.0"}])


if __name__ == "__main__":
    unittest.main()

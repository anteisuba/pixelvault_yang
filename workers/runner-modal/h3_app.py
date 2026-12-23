"""ANTEI MiniMax H3 Runner on Modal — isolated H200 video runner + Step 0 probe.

Intentionally deployed as a separate Modal App (`pixelvault-h3-runner`) with its
own Modal Volume (`pixelvault-h3-models`) so H3 experiments and 70GB+ video
weights never touch or evict the live image Runner (`pixelvault-runner`).

Usage:
  1. Seed pinned HF weights to Modal Volume (CPU-only, idempotent, SHA-256 verified):
       modal run workers/runner-modal/h3_app.py::seed_h3_models
  2. Deploy HTTP endpoints + H3Runner:
       modal deploy workers/runner-modal/h3_app.py
  3. Step 0 live probe (runs PRISM vs official ref2va + 2-clip Latent continuation
     and downloads MP4s locally):
       modal run workers/runner-modal/h3_app.py --mode compare
"""

from __future__ import annotations

import hmac
import os
from pathlib import Path
import subprocess
import sys
import time
import urllib.request

import modal

# Ensure workers/runner-modal/ (local) and / (inside h3_image) are importable.
_THIS_DIR = Path(__file__).resolve().parent
for _p in (str(_THIS_DIR), "/"):
    if _p not in sys.path:
        sys.path.insert(0, _p)

from h3.catalog import (  # noqa: E402
    COMFYUI_H3_COMMIT,
    H3_CORE_ASSETS,
    XIMIAO_TOOLBOX_COMMIT,
    XIMIAO_TOOLBOX_REPO,
)

APP_NAME = os.environ.get("RUNNER_H3_MODAL_APP", "pixelvault-h3-runner")
VOLUME_NAME = os.environ.get("RUNNER_H3_MODAL_VOLUME", "pixelvault-h3-models")
JOB_STATE_DICT_NAME = os.environ.get(
    "RUNNER_H3_JOB_STATE_DICT", f"{APP_NAME}-job-states"
)
SECRET_NAME = os.environ.get("RUNNER_MODAL_SECRET", "pixelvault-runner")
TOKEN_SECRET_NAME = os.environ.get("RUNNER_MODAL_TOKEN_SECRET", "pixelvault-runner-token")

COMFYUI_BASE_IMAGE = "runpod/worker-comfyui:5.10.0-base"
FORK_DIR = _THIS_DIR.parent / "runner-comfyui-fork"
H3_PKG_DIR = _THIS_DIR / "h3"

VOLUME_PATH = "/runpod-volume"
COMFY_URL = "http://127.0.0.1:8188"
COMFY_START_TIMEOUT_S = 240

app = modal.App(APP_NAME)
h3_volume = modal.Volume.from_name(VOLUME_NAME, create_if_missing=True)
job_states = modal.Dict.from_name(JOB_STATE_DICT_NAME, create_if_missing=True)
secret = modal.Secret.from_name(SECRET_NAME)
token_secret = modal.Secret.from_name(TOKEN_SECRET_NAME)

h3_image = (
    modal.Image.from_registry(COMFYUI_BASE_IMAGE)
    .run_commands(
        # Upgrade PyTorch to cu130 so ComfyUI v0.46.3 enables comfy_kitchen CUDA + Triton
        # kernels on H200 (cu128 forces eager fallback ~3x slower).
        'uv pip install --python "$(which python)" --upgrade torch torchvision torchaudio '
        "--index-url https://download.pytorch.org/whl/cu130",
        # Pin ComfyUI v0.46.3 (native MiniMax H3 + BlockSparseAttention + LatentUpscaleModelLoader)
        f"git -C /comfyui fetch --depth 1 origin {COMFYUI_H3_COMMIT} "
        f"&& git -C /comfyui checkout --detach {COMFYUI_H3_COMMIT} "
        "&& grep -vE '^(torch|torchvision|torchaudio)([<>=!~ ]|$)' /comfyui/requirements.txt > /tmp/comfy-reqs.txt "
        '&& uv pip install --python "$(which python)" -r /tmp/comfy-reqs.txt '
        '"av" "safetensors>=0.4.0" "scenedetect>=0.6.4,<0.8" "websocket-client" "pillow" '
        "&& rm -f /tmp/comfy-reqs.txt",
        # Install ComfyUI-ximiao-H3-Toolbox pinned commit (private container-side install only)
        f"git clone --filter=blob:none {XIMIAO_TOOLBOX_REPO} /comfyui/custom_nodes/ComfyUI-ximiao-H3-Toolbox "
        f"&& git -C /comfyui/custom_nodes/ComfyUI-ximiao-H3-Toolbox checkout --detach {XIMIAO_TOOLBOX_COMMIT}",
        # Ensure extra_model_paths.yaml maps diffusion_models, text_encoders, and latent_upscale_models
        "grep -q 'antei_h3_volume:' /comfyui/extra_model_paths.yaml 2>/dev/null || "
        "printf '\\nantei_h3_volume:\\n"
        "    base_path: /runpod-volume/\\n"
        "    diffusion_models: models/diffusion_models/\\n"
        "    text_encoders: models/text_encoders/\\n"
        "    vae: models/vae/\\n"
        "    loras: models/loras/\\n"
        "    latent_upscale_models: models/latent_upscale_models/\\n' "
        ">> /comfyui/extra_model_paths.yaml",
    )
    .apt_install("gcc", "libc6-dev", "python3.12-dev")
    .add_local_file(str(FORK_DIR / "comfy_models.py"), "/comfy_models.py", copy=True)
    .add_local_dir(str(H3_PKG_DIR), "/h3", copy=True)
    .run_commands(
        "python -c 'import av, safetensors, websocket, yaml; "
        "yaml.safe_load(open(\"/comfyui/extra_model_paths.yaml\"))'",
        "cd /comfyui && timeout 300 python main.py --quick-test-for-ci --cpu",
    )
)

web_image = (
    modal.Image.debian_slim(python_version="3.12")
    .pip_install("fastapi[standard]", "httpx")
    .add_local_dir(str(H3_PKG_DIR), "/root/h3")
)


def _start_comfy_h3() -> None:
    subprocess.Popen(
        [
            "python",
            "-u",
            "/comfyui/main.py",
            "--disable-auto-launch",
            "--verbose",
            "INFO",
            "--log-stdout",
        ],
        cwd="/comfyui",
    )
    deadline = time.time() + COMFY_START_TIMEOUT_S
    while True:
        try:
            with urllib.request.urlopen(f"{COMFY_URL}/system_stats", timeout=5):
                return
        except Exception:
            if time.time() > deadline:
                raise RuntimeError("ComfyUI (H3) did not start within timeout")
            time.sleep(0.5)


def _set_job_state(call_id: str | None, status: str, phase: str | None = None) -> None:
    if not call_id:
        return
    try:
        payload = {"status": status, "updatedAt": time.time()}
        if phase:
            payload["phase"] = phase
        job_states[call_id] = payload
    except Exception as error:
        print(f"[h3-modal] job state update skipped ({status}/{phase}): {error}", flush=True)


def _clear_job_state(call_id: str | None) -> None:
    if not call_id:
        return
    try:
        job_states.pop(call_id, None)
    except Exception:
        pass


@app.cls(
    image=h3_image,
    gpu="H200",
    volumes={VOLUME_PATH: h3_volume},
    secrets=[secret],
    max_containers=1,
    scaledown_window=30,
    timeout=900,
    # Step 0 baseline: measure clean cold start vs warm start before deciding on GPU snapshot.
    enable_memory_snapshot=False,
)
class H3Runner:
    @modal.enter()
    def start(self):
        t0 = time.monotonic()
        h3_volume.reload()
        _start_comfy_h3()
        self.boot_seconds = round(time.monotonic() - t0, 2)
        print(f"[h3-modal] ComfyUI v0.46.3 + H3 Toolbox booted in {self.boot_seconds}s", flush=True)

    @modal.method()
    def run(self, job_input: dict) -> dict:
        if "/" not in sys.path:
            sys.path.insert(0, "/")
        from h3.handler import run_h3_job

        call_id = modal.current_function_call_id()
        _set_job_state(call_id, "IN_PROGRESS", "starting")
        wrote_volume = bool(job_input.get("loras_to_fetch") or job_input.get("save_probe_dir"))
        try:
            # Note: Do NOT call h3_volume.reload() here — ComfyUI keeps safetensors files
            # mmap'd across warm runs, and Modal Volume FUSE rejects reload() with open files.
            # Volume reload already ran in @modal.enter() before ComfyUI started.
            result = run_h3_job(
                job_input,
                progress_callback=lambda phase: _set_job_state(call_id, "IN_PROGRESS", phase),
            )
            result["containerBootSeconds"] = getattr(self, "boot_seconds", None)
            return result
        except Exception as error:
            raise RuntimeError(f"{type(error).__name__}: {error}") from None
        finally:
            try:
                if wrote_volume:
                    h3_volume.commit()
            finally:
                _clear_job_state(call_id)


@app.function(
    image=web_image,
    cpu=4.0,
    memory=4096,
    volumes={VOLUME_PATH: h3_volume},
    timeout=3600,
)
def seed_h3_models(asset_ids: list[str] | None = None, verify_existing: bool = False) -> dict:
    """Download pinned MiniMax H3 weights from HuggingFace into pixelvault-h3-models.

    CPU-only, idempotent, resumable per file, and strictly SHA-256 verified before
    atomic rename (.part -> final). Existing files are trusted unless verify_existing=True.
    Run: modal run workers/runner-modal/h3_app.py::seed_h3_models
    """
    import hashlib
    import httpx

    h3_volume.reload()
    selected = (
        [a for a in H3_CORE_ASSETS if a.id in set(asset_ids)]
        if asset_ids
        else list(H3_CORE_ASSETS)
    )
    report: dict[str, dict] = {}

    with httpx.Client(
        follow_redirects=True,
        timeout=httpx.Timeout(connect=30.0, read=600.0, write=60.0, pool=30.0),
        headers={"User-Agent": "pixelvault-h3-seeder/1.0"},
    ) as client:
        for asset in selected:
            dest = Path(VOLUME_PATH) / "models" / asset.target_dir / asset.filename
            dest.parent.mkdir(parents=True, exist_ok=True)

            if dest.exists() and dest.stat().st_size > 0:
                size = dest.stat().st_size
                if not verify_existing:
                    print(f"[seed-h3] OK cached {asset.filename} ({size / 1e9:.2f} GB)", flush=True)
                    report[asset.id] = {"status": "cached", "bytes": size, "sha_ok": True}
                    continue
                print(f"[seed-h3] verifying existing {asset.filename} ({size / 1e9:.2f} GB) ...", flush=True)
                digest = hashlib.sha256()
                with dest.open("rb") as fh:
                    while chunk := fh.read(16 * 1024 * 1024):
                        digest.update(chunk)
                if digest.hexdigest() == asset.sha256:
                    print(f"[seed-h3] OK verified {asset.filename}", flush=True)
                    report[asset.id] = {"status": "cached", "bytes": size, "sha_ok": True}
                    continue
                print(f"[seed-h3] checksum mismatch on existing {asset.filename}; re-downloading", flush=True)
                dest.unlink()

            t0 = time.monotonic()
            tmp = dest.with_name(dest.name + ".part")
            print(f"[seed-h3] downloading {asset.id}: {asset.url}", flush=True)
            digest = hashlib.sha256()
            written = 0
            try:
                with client.stream("GET", asset.url) as resp:
                    resp.raise_for_status()
                    with tmp.open("wb") as out:
                        for chunk in resp.iter_bytes(16 * 1024 * 1024):
                            out.write(chunk)
                            digest.update(chunk)
                            written += len(chunk)
                actual = digest.hexdigest()
                if actual != asset.sha256:
                    raise ValueError(
                        f"SHA-256 mismatch for {asset.filename}: expected {asset.sha256}, got {actual}"
                    )
                os.replace(tmp, dest)
                h3_volume.commit()
                elapsed = round(time.monotonic() - t0, 1)
                mbps = round((written / (1024 * 1024)) / max(elapsed, 0.1), 1)
                print(
                    f"[seed-h3] DONE {asset.filename} ({written / 1e9:.2f} GB in {elapsed}s, {mbps} MB/s)",
                    flush=True,
                )
                report[asset.id] = {
                    "status": "downloaded",
                    "bytes": written,
                    "seconds": elapsed,
                    "sha_ok": True,
                }
            finally:
                if tmp.exists():
                    tmp.unlink(missing_ok=True)

    return report


@app.function(image=web_image, secrets=[token_secret])
@modal.concurrent(max_inputs=50)
@modal.asgi_app()
def api():
    from fastapi import FastAPI, Header, HTTPException

    web = FastAPI()
    expected = f"Bearer {os.environ['RUNNER_MODAL_TOKEN']}".encode()

    def check(authorization: str | None) -> None:
        if not hmac.compare_digest((authorization or "").encode(), expected):
            raise HTTPException(status_code=401, detail="Unauthorized")

    @web.get("/health")
    async def health(authorization: str | None = Header(default=None)):
        check(authorization)
        return {"ok": True, "service": APP_NAME}

    @web.post("/run")
    async def run(body: dict, authorization: str | None = Header(default=None)):
        check(authorization)
        job_input = body.get("input")
        if not isinstance(job_input, dict):
            raise HTTPException(status_code=400, detail="input must be an object")
        call = await H3Runner().run.spawn.aio(job_input)
        return {"id": call.object_id}

    @web.get("/status/{call_id}")
    async def status(call_id: str, authorization: str | None = Header(default=None)):
        check(authorization)
        call = modal.FunctionCall.from_id(call_id)
        try:
            output = await call.get.aio(timeout=0)
        except TimeoutError:
            state = None
            try:
                state = await job_states.get.aio(call_id)
            except Exception:
                state = None
            if isinstance(state, dict) and state.get("status") == "IN_PROGRESS":
                phase = state.get("phase")
                return (
                    {"status": "IN_PROGRESS", "phase": phase}
                    if isinstance(phase, str) and phase
                    else {"status": "IN_PROGRESS"}
                )
            return {"status": "IN_QUEUE"}
        except Exception as error:
            return {"status": "FAILED", "error": str(error)[:500]}
        return {"status": "COMPLETED", "output": output}

    @web.post("/cancel/{call_id}")
    async def cancel(call_id: str, authorization: str | None = Header(default=None)):
        check(authorization)
        await modal.FunctionCall.from_id(call_id).cancel.aio()
        try:
            await job_states.pop.aio(call_id, None)
        except Exception:
            pass
        return {"ok": True}

    return web


DEFAULT_PROBE_PROMPT_CLIP1 = (
    "Cinematic handheld 35mm film shot of a young woman in a tailored dark coat walking "
    "through a neon-lit rainy Tokyo alley at night. Warm amber lantern reflections shimmer "
    "across wet cobblestones as she turns her head slightly toward the camera and smiles "
    "softly while raindrops fall around her. Natural stereo ambience of gentle rain and "
    "distant city footsteps."
)

DEFAULT_PROBE_PROMPT_CLIP2 = (
    "Continuing smoothly from the same rainy Tokyo alley shot, she pauses under a glowing "
    "red paper lantern awning, shakes a few raindrops from her sleeve, and looks up toward "
    "the misty night sky with a calm expression as a taxi glides softly past in the blurred "
    "background. Steady soft rain ambience."
)


@app.local_entrypoint()
def probe(
    mode: str = "compare",
    out_dir: str = "",
    seed: int = 20261203,
    seconds: float = 5.0,
    seed_models_first: bool = True,
    ref_image: str = "",
    aspect_ratio: str = "16:9",
    prompt: str = "",
):
    """Step 0 live validation on Modal H200.

    Modes:
      - seed_only:   only seed pinned HF weights into pixelvault-h3-models (CPU)
      - single:      1 two-pass clip on prism_uncensored
      - compare:     Clip 1A (prism_uncensored two-pass) + Clip 1B (official_ref2va two-pass)
                     + Clip 2 (Latent-level continuation from Clip 1A with OverlapRestore)
      - ref_compare: Ref2VA test using --ref-image on BOTH prism_uncensored and official_ref2va
    """
    import json

    if not out_dir:
        out_dir = str(Path.home() / ".antei-h3-probe")

    if seed_models_first or mode == "seed_only":
        print("=== [Step 0] Seeding pinned HF weights to pixelvault-h3-models (CPU) ===")
        seed_report = seed_h3_models.remote()
        print(json.dumps(seed_report, indent=2))
        if mode == "seed_only":
            return

    run_tag = time.strftime("%Y%m%d-%H%M%S")
    runner = H3Runner()
    local_out = Path(out_dir) / run_tag
    local_out.mkdir(parents=True, exist_ok=True)
    summary: list[dict] = []

    def _run_and_download(label: str, job_input: dict) -> dict:
        print(f"\n=== [Step 0] Running {label} on Modal H200 ===")
        t0 = time.monotonic()
        res = runner.run.remote(job_input)
        wall = round(time.monotonic() - t0, 2)
        est_usd = round(wall * (4.54 / 3600.0), 4)
        res["clientWallSeconds"] = wall
        res["estimatedH200Usd"] = est_usd
        print(
            f"[Step 0] {label} DONE in {wall}s (ComfyUI={res['timings']['comfyExecutionSeconds']}s, "
            f"est ~${est_usd}, {res.get('width')}x{res.get('height')}, dur={res.get('duration')}s, "
            f"audio={res.get('hasAudio')}, p1Latent={res.get('pass1LatentBytes')}, "
            f"p2Latent={res.get('pass2LatentBytes')})"
        )
        video_rel = (res.get("probeFiles") or {}).get("video")
        if video_rel:
            dst = local_out / f"{label}.mp4"
            with dst.open("wb") as fh:
                for chunk in h3_volume.read_file(video_rel):
                    fh.write(chunk)
            print(f"[Step 0] Downloaded {dst}")
            res["localVideoPath"] = str(dst)
        summary.append({"label": label, **res})
        return res

    if mode == "ref_compare":
        if not ref_image or not Path(ref_image).is_file():
            raise ValueError(f"--ref-image must point to an existing local image file (got {ref_image!r})")
        src_ref = Path(ref_image)
        ext = src_ref.suffix.lower() or ".jpg"
        ref_logical = f"ref1{ext}"
        ref_vol_rel = f"probe-inputs/{run_tag}/{ref_logical}"
        print(f"=== [Step 0] Uploading reference image {src_ref.name} -> {ref_vol_rel} ===")
        with h3_volume.batch_upload(force=True) as batch:
            batch.put_file(str(src_ref), ref_vol_rel)

        ref_prompt = prompt.strip() or (
            "2D high-quality anime animation preserving the exact character design, art style, "
            "silver wavy bob hair with black-and-gold hair clips, yellow-green right eye and bangs "
            "covering the left eye, black choker, dark cropped jacket with white-and-red cuffs, "
            "and dark lace outfit of the girl in <Picture 1>. Medium-full vertical shot in a bright "
            "sunlit room with sheer white curtains gently swaying behind her. She dances playfully "
            "and energetically to the beat with smooth fluid idol choreography, swaying her hips, "
            "stepping side to side, raising her arms rhythmically, spinning slightly with a cheerful "
            "mischievous smile as her silver hair and jacket bounce naturally with every movement. "
            "Upbeat J-pop electronic anime dance music with crisp rhythm and lively stereo beat."
        )

        for label, ckpt in (
            ("ref_prism_dance_two_pass", "prism_uncensored"),
            ("ref_official_dance_two_pass", "official_ref2va"),
        ):
            _run_and_download(
                label,
                {
                    "volume_input_files": [
                        {"filename": ref_logical, "volume_relpath": ref_vol_rel},
                    ],
                    "h3_spec": {
                        "prompt": ref_prompt,
                        "checkpoint_id": ckpt,
                        "mode": "two_pass",
                        "aspect_ratio": aspect_ratio,
                        "seconds": seconds,
                        "seed": seed,
                        "generate_audio": True,
                        "ref_image_files": [ref_logical],
                        "ref_image_size": "max",
                    },
                    "save_probe_dir": f"{run_tag}/{label}",
                },
            )

        report_path = local_out / "probe_report.json"
        report_path.write_text(json.dumps(summary, indent=2, ensure_ascii=False), encoding="utf-8")
        print(f"\n=== [Step 0] Report saved to {report_path} ===")
        return

    clip1a = _run_and_download(
        "clip1a_prism_two_pass",
        {
            "h3_spec": {
                "prompt": prompt.strip() or DEFAULT_PROBE_PROMPT_CLIP1,
                "checkpoint_id": "prism_uncensored",
                "mode": "two_pass",
                "aspect_ratio": aspect_ratio,
                "seconds": seconds,
                "seed": seed,
                "generate_audio": True,
            },
            "save_probe_dir": f"{run_tag}/clip1a_prism",
        },
    )

    if mode == "compare":
        _run_and_download(
            "clip1b_official_ref2va_two_pass",
            {
                "h3_spec": {
                    "prompt": DEFAULT_PROBE_PROMPT_CLIP1,
                    "checkpoint_id": "official_ref2va",
                    "mode": "two_pass",
                    "aspect_ratio": "16:9",
                    "seconds": seconds,
                    "seed": seed,
                    "generate_audio": True,
                },
                "save_probe_dir": f"{run_tag}/clip1b_official",
            },
        )

        p1_rel = (clip1a.get("probeFiles") or {}).get("pass1_latent")
        p2_rel = (clip1a.get("probeFiles") or {}).get("pass2_latent")
        if p1_rel and p2_rel:
            _run_and_download(
                "clip2_prism_latent_continue",
                {
                    "volume_input_files": [
                        {"filename": "parent_p1.safetensors", "volume_relpath": p1_rel},
                        {"filename": "parent_p2.safetensors", "volume_relpath": p2_rel},
                    ],
                    "h3_spec": {
                        "prompt": DEFAULT_PROBE_PROMPT_CLIP2,
                        "checkpoint_id": "prism_uncensored",
                        "mode": "two_pass",
                        "aspect_ratio": "16:9",
                        "seconds": seconds,
                        "seed": seed + 100,
                        "generate_audio": True,
                        "parent_pass1_latent_file": "parent_p1.safetensors",
                        "parent_pass2_latent_file": "parent_p2.safetensors",
                        "overlap_frames": 22,
                        "audio_overlap_frames": 18,
                        "enable_overlap_restore": True,
                    },
                    "save_probe_dir": f"{run_tag}/clip2_continue",
                },
            )

    report_path = local_out / "probe_report.json"
    report_path.write_text(json.dumps(summary, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"\n=== [Step 0] Report saved to {report_path} ===")

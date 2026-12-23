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
    DEFAULT_CHARACTER_SWAP_LORA_FILENAME,
    H3_ASPECT_PRESETS,
    H3_CHECKPOINT_RECIPES,
    H3_CORE_ASSETS,
    REFMOD_COMMIT,
    REFMOD_REPO,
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
# GPU-only estimate from https://modal.com/pricing (2026-12-20).
H200_USD_PER_SECOND = 0.001386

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
    .run_commands(
        # Install ComfyUI-MiniMaxH3Mod (RefMod) pinned commit as a separate layer
        # after apt_install so PyTorch + ComfyUI + ximiao remain layer-cached.
        f"git clone --filter=blob:none {REFMOD_REPO} /comfyui/custom_nodes/ComfyUI-MiniMaxH3Mod "
        f"&& git -C /comfyui/custom_nodes/ComfyUI-MiniMaxH3Mod checkout --detach {REFMOD_COMMIT}",
        "grep -q 'antei_h3_refmods:' /comfyui/extra_model_paths.yaml 2>/dev/null || "
        "printf '\\nantei_h3_refmods:\\n"
        "    base_path: /runpod-volume/\\n"
        "    is_default: true\\n"
        "    refmods: models/refmods/\\n' "
        ">> /comfyui/extra_model_paths.yaml",
    )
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
        from h3.handler import run_h3_job, run_ph3_image_job, run_refmod_extract_job

        call_id = modal.current_function_call_id()
        _set_job_state(call_id, "IN_PROGRESS", "starting")
        wrote_volume = bool(
            job_input.get("loras_to_fetch")
            or job_input.get("save_probe_dir")
            or job_input.get("refmod_extract_spec")
        )
        try:
            # Note: Do NOT call h3_volume.reload() here — ComfyUI keeps safetensors files
            # mmap'd across warm runs, and Modal Volume FUSE rejects reload() with open files.
            # Volume reload already ran in @modal.enter() before ComfyUI started.
            if isinstance(job_input.get("refmod_extract_spec"), dict):
                runner_fn = run_refmod_extract_job
            elif isinstance(job_input.get("ph3_spec"), dict):
                runner_fn = run_ph3_image_job
            else:
                runner_fn = run_h3_job
            result = runner_fn(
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


CHAR_PRESETS: dict[str, dict[str, str]] = {
    "wuwa_red": {
        "desc": (
            "a petite anime game girl with glossy crimson-red hair with wispy bangs, a prominent tall curved "
            "crimson ahoge on top, a fluffy white ruffled earmuff-style headband, a silver triangular hair clip "
            "and twin dark hairpins on her right bangs, twin side hair buns with a black ribbon bow and a single "
            "long flowing asymmetric crimson ponytail with dark navy-black tips hanging down her right side, "
            "luminous ruby-magenta-pink anime eyes with bright star-like highlights, a white-and-crimson collar "
            "choker with silver clasp and thin dark chain, a white ribbed sleeveless halter tank top beneath a "
            "slouchy black chunky-knit off-shoulder long-sleeve sweater with knitted ribbon-bow details down the "
            "sleeves, a wide black leather waist belt with silver buckles and metallic triangular hip charm, a "
            "layered mini-skirt with cream-white inner pleats and an asymmetric dark crimson-and-black tartan plaid "
            "pleated overskirt panel, a black garter strap on her left thigh, black ribbed mid-calf socks with a "
            "dark crimson top stripe, and chunky black lace-up platform combat boots"
        ),
        "cleanup": (
            "Completely remove the pink vape pen from her mouth, completely remove the '@fnoji' text watermark, "
            "and completely remove the arcade slot-machine background."
        ),
        "portrait_keep": (
            "exact face shape, ruby-pink eyes, bangs, tall curved ahoge, white ruffled headband, silver triangle "
            "clip, twin buns, right-side long crimson ponytail with black ribbon bow, choker, white halter neckline, "
            "black chunky-knit off-shoulder sweater, and original game-anime rendering style from <Picture 1>"
        ),
        "side_detail": (
            "her near arm relaxed slightly forward/down to show the knitted sleeve bows and asymmetric tartan "
            "plaid overskirt flap, and her long navy-tipped crimson ponytail hanging smoothly behind her shoulder"
        ),
        "back_mirror": (
            "her single long flowing crimson ponytail with black ribbon bow and dark navy tips hangs on her right "
            "side (viewer's right from behind), the smaller round bun without ponytail is on her left side "
            "(viewer's left from behind), the longer crimson tartan plaid overskirt flap is on viewer's right, "
            "and the black thigh garter strap is on her left thigh (viewer's left)"
        ),
        "back_detail": (
            "back of her white ruffled headband, glossy crimson back hair, right-side long navy-tipped ponytail, "
            "white choker and halter neckline strap, bare upper shoulders, back of the chunky-knit black "
            "off-shoulder sweater, black leather waist belt, layered cream and tartan pleated mini-skirt, "
            "left-thigh garter strap, red-striped socks, and heels of the black platform boots"
        ),
    },
    "chisa_pizzahut": {
        "desc": (
            "a slender anime game girl with fair luminous skin, soft peach-pink blush beneath her eyes, sharp "
            "glossy crimson-red eyes, cool gentle smile, very long straight jet-black hair hanging past her hips, "
            "blunt straight hime bangs, two thin forward braids draped over her shoulders tied with tiny white "
            "pom-pom bands, a tilted cream-white knit beret hat worn on the left side of her head with a small "
            "brown-gold metal emblem on the brim, a long thin crimson-red satin ribbon bow and dangling white "
            "fluffy pom-pom earring with tiny red ribbon on her right side, two stacked horizontal white hairpins "
            "on her left bangs, a fluffy white plush ruffled collar choker with red trim and two dangling round "
            "green berry-bell charms on a red cord at her left collarbone, a slouchy cream-white chunky cable-knit "
            "off-shoulder long-sleeve cardigan sweater exposing her bare shoulders with three round green "
            "cross-stitched X buttons down each front placket and knitted bow ties on the wide ribbed cuffs, a "
            "crimson-red sleeveless mini-dress with crisp thin white windowpane plaid grid lines, a thin white "
            "horizontal under-bust trim, a black satin bow with white fluffy pom-pom center and twin long black "
            "ribbon tails on her right upper chest, a crimson heart-shaped pocket patch with small black bow and "
            "white pom-pom on the lower right front, a layered black ruffled mini-skirt hem lined with small round "
            "white fluffy pom-poms, cream-white ribbed knee-high socks with tiny black-and-red bow accents at the "
            "outer top cuffs, and glossy black double-strap Mary Jane platform shoes"
        ),
        "cleanup": (
            "Completely remove the white-and-blue pizza box from her hands, completely remove the dark green "
            "indoor doorway, wall map sign, and brown hallway from <Picture 1>, and completely remove the gray "
            "studio backdrop from any second reference image."
        ),
        "portrait_keep": (
            "exact face shape, sharp crimson-red eyes, soft under-eye blush, blunt straight black hime bangs, "
            "twin thin shoulder braids with white ties, tilted cream-white knit beret hat with left-brim tag, "
            "right-side crimson ribbon bow and white pom-pom earring, twin white hairpins on left bangs, white "
            "fluffy red-trimmed choker with twin green berry charms, off-shoulder cream cable-knit cardigan with "
            "green X buttons, and red white-grid dress with black pom-pom bow from <Picture 1>"
        ),
        "side_detail": (
            "her tilted cream beret hat, long straight jet-black hair flowing smoothly behind her back, right-side "
            "crimson satin hair ribbon and white pom-pom earring, bare shoulder above the slouchy off-shoulder "
            "cream cable-knit cardigan sleeve with knitted cuff bow, red windowpane plaid mini-dress with black "
            "pom-pom ruffled hem, cream ribbed knee-high socks with outer top bow, and glossy black double-strap "
            "Mary Jane shoes"
        ),
        "back_mirror": (
            "the cream knit beret tilts slightly toward her left side (viewer's left from behind), the long red "
            "satin ribbon bow hangs on her right side (viewer's right from behind), her very long straight "
            "jet-black hair drapes smoothly down the back of the slouchy cream-white chunky cable-knit off-shoulder "
            "cardigan exposing her bare upper shoulders and back of the white fluffy choker, with the black ruffled "
            "mini-skirt hem lined with small white pom-poms, cream ribbed knee-high socks with tiny outer bows, "
            "and glossy black Mary Jane shoes clearly visible"
        ),
        "back_detail": (
            "back of her cream-white knit beret hat, very long straight glossy jet-black back hair draping over "
            "the back of her slouchy off-shoulder cream cable-knit cardigan, bare upper back shoulders and white "
            "ruffled choker, crimson plaid dress peek and layered black pom-pom ruffled mini-skirt hem, cream "
            "ribbed knee-high socks, and heels of her glossy black double-strap Mary Jane shoes"
        ),
    },
}


@app.local_entrypoint()
def probe(
    mode: str = "compare",
    out_dir: str = "",
    seed: int = 20261203,
    seconds: float = 5.0,
    seed_models_first: bool = True,
    ref_image: str = "",
    ref_image_2: str = "",
    ref_image_back: str = "",
    ref_video: str = "",
    ref_video_seg2: str = "",
    turnaround_video: str = "",
    char_preset: str = "wuwa_red",
    aspect_ratio: str = "16:9",
    resolution: str = "standard",
    checkpoint: str = "prism_uncensored",
    use_swap_lora: bool = True,
    swap_lora_pass1: float = 0.75,
    swap_lora_pass2: float = 0.30,
    refmod_ret_p1: float = 0.0,
    refmod_ret_p2: float = 0.50,
    turn_latent_frames: int = 5,
    keep_source_scene: bool = False,
    parent_pass1_vol_rel: str = "",
    parent_pass2_vol_rel: str = "",
    seconds_seg2: float = 5.875,
    prompt: str = "",
    prompt_seg2: str = "",
    ref_regions: str = "",
    ref_audio: str = "",
):
    """Step 0 live validation on Modal H200.

    For single/compare, --ref-regions takes a JSON array in picture order,
    e.g. '[[0,0,512,640],null]' selects a view of picture 1 and keeps picture 2.
    --ref-audio supplies one standalone sound reference for <Audio 1> in single/compare.
    To continue an existing clip once, use single with both --parent-pass1-vol-rel
    and --parent-pass2-vol-rel. Set --seconds to include the context window.

    Modes:
      - seed_only:         only seed pinned HF weights into pixelvault-h3-models (CPU)
      - single:            1 two-pass clip on --checkpoint, optionally with reference images
      - compare:           Clip 1A (prism_uncensored two-pass) + Clip 1B (official_ref2va two-pass)
                           + Clip 2 (Latent-level continuation from Clip 1A with OverlapRestore)
      - ref_compare:       Ref2VA test using --ref-image on BOTH prism_uncensored and official_ref2va
      - ref_video_compare: Motion-transfer Ref2VA test using --ref-image + --ref-video on BOTH checkpoints
      - ph3_ref_sheet:     Amiaomiao BV1ZVsn6nEFx pipeline — generate 4 standalone PH3 views (3:4 portrait +
                           front/side/back 9:16 A-pose on pure white) + auto-compose blurred-small-face sheet
      - ref_video_hd:      Full-quality single-checkpoint Ref2VA test (1088x1920, Character Swap LoRA v1.5,
                           6-section full-reference prompt, tau=1.0, end_percent=0.9)
    """
    import json

    if mode not in {
        "seed_only", "single", "compare", "ref_compare", "ref_video_compare",
        "ph3_ref_sheet", "ref_video_hd", "turnaround", "fnoji_charsheet", "refmod_benchmark",
    }:
        raise ValueError(f"Unknown H3 probe mode: {mode!r}")
    if resolution not in ("standard", "1080p"):
        raise ValueError("--resolution must be standard or 1080p")
    if aspect_ratio not in H3_ASPECT_PRESETS:
        raise ValueError(f"Unsupported H3 aspect ratio: {aspect_ratio!r}")
    continue_single = mode == "single" and bool(parent_pass1_vol_rel or parent_pass2_vol_rel)
    if (parent_pass1_vol_rel or parent_pass2_vol_rel) and mode not in ("single", "ref_video_hd"):
        raise ValueError("Existing parent latents require single or ref_video_hd mode")
    if continue_single:
        from h3.handler import safe_relative_subpath

        if not (parent_pass1_vol_rel and parent_pass2_vol_rel and prompt.strip()):
            raise ValueError("Single continuation requires both parent latents and --prompt")
        parent_pass1_vol_rel = safe_relative_subpath(parent_pass1_vol_rel).as_posix()
        parent_pass2_vol_rel = safe_relative_subpath(parent_pass2_vol_rel).as_posix()
        if parent_pass1_vol_rel == parent_pass2_vol_rel:
            raise ValueError("The two passes require distinct parent latents")
    clip_refs: list[Path] = []
    voice = Path(ref_audio) if ref_audio else None
    if voice is not None:
        if mode not in ("single", "compare") or not prompt.strip():
            raise ValueError("--ref-audio requires single or compare mode and --prompt")
        if not voice.is_file():
            raise ValueError(f"Reference audio not found: {voice.name!r}")
    if mode in ("single", "compare"):
        if mode == "single" and checkpoint not in H3_CHECKPOINT_RECIPES:
            raise ValueError(f"Unknown H3 checkpoint: {checkpoint!r}")
        clip_refs = [Path(src) for src in (ref_image, ref_image_2, ref_image_back) if src]
        if clip_refs and (not ref_image or not prompt.strip()):
            raise ValueError("Reference shots require --ref-image and --prompt")
        for src in clip_refs:
            if not src.is_file():
                raise ValueError(f"Reference image not found: {src.name!r}")

    regions = None
    if ref_regions:
        from PIL import Image
        from h3.workflow_builder import validate_ref_regions

        regions = json.loads(ref_regions)
        validate_ref_regions(regions, len(clip_refs))
        # ComfyUI clamps out-of-bounds crops. Catch mistakes before any remote work.
        for src, region in zip(clip_refs, regions):
            if region is None:
                continue
            with Image.open(src) as image:
                w, h = image.size
                if image.getexif().get(274) in (5, 6, 7, 8):  # LoadImage applies EXIF orientation
                    w, h = h, w
            x, y, width, height = region
            if x + width > w or y + height > h:
                raise ValueError(f"Reference region exceeds {src.name!r} ({w}x{h})")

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
        est_usd = round(wall * H200_USD_PER_SECOND, 4)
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
                        "resolution": resolution,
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

    if mode == "ref_video_compare":
        if not ref_image or not Path(ref_image).is_file():
            raise ValueError(f"--ref-image must point to an existing local image file (got {ref_image!r})")
        if not ref_video or not Path(ref_video).is_file():
            raise ValueError(f"--ref-video must point to an existing local video file (got {ref_video!r})")
        src_ref = Path(ref_image)
        src_vid = Path(ref_video)
        ref_logical = f"ref1{src_ref.suffix.lower() or '.jpg'}"
        vid_logical = f"ref_video1{src_vid.suffix.lower() or '.mp4'}"
        ref_vol_rel = f"probe-inputs/{run_tag}/{ref_logical}"
        vid_vol_rel = f"probe-inputs/{run_tag}/{vid_logical}"
        print(
            f"=== [Step 0] Uploading ref image ({src_ref.name}) + ref video ({src_vid.name}) "
            f"to probe-inputs/{run_tag}/ ==="
        )
        with h3_volume.batch_upload(force=True) as batch:
            batch.put_file(str(src_ref), ref_vol_rel)
            batch.put_file(str(src_vid), vid_vol_rel)

        ref_vid_prompt = prompt.strip() or (
            "Zenless Zone Zero style high-craft 3D NPR anime cel-shaded game cutscene rendering "
            "featuring ONLY ONE single character (never multiple views, never split panels, never a turnaround sheet): "
            "the silver-white haired girl from <Picture 1>, strictly preserving her exact appearance and outfit — "
            "fluffy wavy silver-white bob hair with long bangs covering her left eye, twin black-and-gold ribbon hair clips, "
            "small golden bells on her lower hair tails, sharp golden-green right eye with a playful confident smirk, "
            "black tactical choker, cropped black sailor-collar jacket with red-and-white collar stripes and white cuffs, "
            "dark inner crop top, black tactical mini-shorts with hip belt pouches, asymmetric gold armored left leg greave, "
            "and chunky urban streetwear sneakers. "
            "She performs the exact full-body dance choreography, body rhythm, hand gestures, footwork, spins, and final raised-leg pose "
            "from <Video 1>, tightly synchronized to the upbeat electronic music beat in <Audio 1>. "
            "Ignore and completely replace the original dancer's face, gothic dress, devil horns, and pink heart stage from <Video 1>. "
            "Full-body vertical 9:16 shot on a stylish Zenless Zone Zero urban neon street plaza at dusk with wet asphalt reflections, "
            "glowing Japanese storefront signage, warm rim lighting, dynamic hair and jacket physics, crisp 3D cel shading, "
            "and lively stereo electronic dance soundtrack matching <Audio 1>."
        )

        for label, ckpt in (
            ("ref_vid_prism_10s_1080p", "prism_uncensored"),
            ("ref_vid_official_10s_1080p", "official_ref2va"),
        ):
            _run_and_download(
                label,
                {
                    "volume_input_files": [
                        {"filename": ref_logical, "volume_relpath": ref_vol_rel},
                        {"filename": vid_logical, "volume_relpath": vid_vol_rel},
                    ],
                    "h3_spec": {
                        "prompt": ref_vid_prompt,
                        "checkpoint_id": ckpt,
                        "mode": "two_pass",
                        "aspect_ratio": aspect_ratio,
                        "resolution": resolution,
                        "seconds": seconds,
                        "seed": seed,
                        "generate_audio": True,
                        "ref_image_files": [ref_logical],
                        "ref_video_files": [vid_logical],
                        "use_ref_video_audio": True,
                        "ref_image_size": "max",
                    },
                    "save_probe_dir": f"{run_tag}/{label}",
                },
            )

        report_path = local_out / "probe_report.json"
        report_path.write_text(json.dumps(summary, indent=2, ensure_ascii=False), encoding="utf-8")
        print(f"\n=== [Step 0] Report saved to {report_path} ===")
        return

    if mode == "ph3_ref_sheet":
        from h3.ref_sheet import (
            DEFAULT_FRONT_FACE_BOX,
            DEFAULT_SIDE_FACE_BOX,
            compose_amiaomiao_ref_sheet,
        )

        if not ref_image or not Path(ref_image).is_file():
            raise ValueError(f"--ref-image must point to an existing local image file (got {ref_image!r})")
        preset_cfg = CHAR_PRESETS.get(char_preset)
        if not preset_cfg:
            raise ValueError(f"Unknown --char-preset {char_preset!r}; choose from {sorted(CHAR_PRESETS)}")
        src_ref = Path(ref_image)
        src_logical = f"src{src_ref.suffix.lower() or '.jpg'}"
        src_vol_rel = f"probe-inputs/{run_tag}/{src_logical}"

        src_ref2: Path | None = None
        src2_logical = ""
        src2_vol_rel = ""
        if ref_image_2:
            if not Path(ref_image_2).is_file():
                raise ValueError(f"--ref-image-2 not found: {ref_image_2!r}")
            src_ref2 = Path(ref_image_2)
            src2_logical = f"src2{src_ref2.suffix.lower() or '.png'}"
            src2_vol_rel = f"probe-inputs/{run_tag}/{src2_logical}"

        print(
            f"=== [PH3] Uploading {2 if src_ref2 else 1} source image(s) for preset={char_preset} "
            f"-> probe-inputs/{run_tag}/ ==="
        )
        with h3_volume.batch_upload(force=True) as batch:
            batch.put_file(str(src_ref), src_vol_rel)
            if src_ref2 is not None:
                batch.put_file(str(src_ref2), src2_vol_rel)

        char_desc = f"the single female anime game character from <Picture 1>: {preset_cfg['desc']}."
        style_rule = (
            "Preserve the original stylized high-craft anime game rendering style, controlled delicate linework, "
            "softly graduated 3D-like cel-shaded surfaces, silky hair specular highlights, natural luminous skin "
            "shading, and tactile knit, plaid, and fabric materials from <Picture 1>. "
            f"{preset_cfg['cleanup']} "
            "Use a pure white seamless background and soft neutral directional studio illumination, without "
            "dramatic bloom, particles, cinematic backlighting, or environmental elements."
        )

        def _run_ph3_view(
            view_label: str,
            aspect: str,
            vol_inputs: list[dict],
            ref_files: list[str],
            view_prompt: str,
            view_seed: int,
        ) -> tuple[dict, Path]:
            print(f"\n=== [PH3] Generating {view_label} ({aspect}, 4MP) on Modal H200 ===")
            t0 = time.monotonic()
            res = runner.run.remote(
                {
                    "volume_input_files": vol_inputs,
                    "ph3_spec": {
                        "prompt": view_prompt,
                        "aspect_ratio": aspect,
                        "seed": view_seed,
                        "ref_image_files": ref_files,
                    },
                    "save_probe_dir": f"{run_tag}/{view_label}",
                }
            )
            wall = round(time.monotonic() - t0, 2)
            est_usd = round(wall * H200_USD_PER_SECOND, 4)
            res["clientWallSeconds"] = wall
            res["estimatedH200Usd"] = est_usd
            print(
                f"[PH3] {view_label} DONE in {wall}s (ComfyUI={res['timings']['comfyExecutionSeconds']}s, "
                f"est ~${est_usd}, {res.get('width')}x{res.get('height')})"
            )
            img_rel = (res.get("probeFiles") or {}).get("image")
            dst = local_out / f"{view_label}.png"
            if img_rel:
                with dst.open("wb") as fh:
                    for chunk in h3_volume.read_file(img_rel):
                        fh.write(chunk)
                print(f"[PH3] Downloaded {dst}")
                res["localImagePath"] = str(dst)
            summary.append({"label": view_label, **res})
            return res, dst

        # 01: Frontal upper-body portrait (3:4) — crisp bust portrait from src1
        p1_prompt = (
            "subject_definitions:\n"
            f"<Subject 1> is {char_desc}\n\n"
            "summary:\n"
            "A single 3:4 frontal upper-body character reference portrait of <Subject 1>, strictly preserving "
            "her exact facial features, eyes, hair silhouette, headwear, choker, cardigan/outfit upper details, "
            "and original rendering style from <Picture 1>, on a pure white seamless background.\n\n"
            "retention_analysis:\n"
            f"<Subject 1> (appears in [Shot 1]): attribute_transfer — Preserve the {preset_cfg['portrait_keep']}. "
            f"{preset_cfg['cleanup']} Replace the original pose with a clean neutral frontal chest-up portrait.\n\n"
            "detailed_description:\n"
            f"One clean, high-resolution character reference portrait. {style_rule}\n"
            "[Shot 1] <Subject 1> is framed cleanly from the chest/bust up in a centered vertical 3:4 frontal "
            "portrait, head upright and level, shoulders relaxed and facing straight toward the camera, looking "
            "directly into the lens with a calm, gentle slight smile. Both hands are outside the frame and nothing "
            "is held or near her face/chest. Every hair accessory, knit pattern, bow, and eye highlight is razor sharp."
        )
        res_p1, local_p1 = _run_ph3_view(
            "01_portrait_3x4",
            "3:4",
            [{"filename": src_logical, "volume_relpath": src_vol_rel}],
            [src_logical],
            p1_prompt,
            seed,
        )
        p1_vol_rel = res_p1["probeFiles"]["image"]

        # 02: Frontal full-body A-pose (9:16) anchored on src1 + [src2 full-body if provided] + 01_portrait
        p2_vol_inputs = [{"filename": src_logical, "volume_relpath": src_vol_rel}]
        p2_ref_files = [src_logical]
        if src_ref2 is not None:
            p2_vol_inputs.append({"filename": src2_logical, "volume_relpath": src2_vol_rel})
            p2_ref_files.append(src2_logical)
            p2_pic_map = (
                "<Picture 1> defines her sharp upper-body costume details, knit textures, bows, buttons, and "
                "high-craft rendering style; <Picture 2> defines her exact full-body A-pose silhouette, lower-body "
                "proportions, socks, and footwear; <Picture 3> defines her clean frontal face, eyes, pure white "
                "studio lighting, and finish."
            )
            p2_face_ref = "<Picture 3>"
            p2_body_ref = "<Picture 1> and <Picture 2>"
        else:
            p2_pic_map = (
                "<Picture 1> defines her full costume, accessories, skirt, footwear, and original body proportions; "
                "<Picture 2> defines her clean frontal face, eyes, expression, pure white lighting, and rendering finish."
            )
            p2_face_ref = "<Picture 2>"
            p2_body_ref = "<Picture 1>"
        p2_vol_inputs.append({"filename": "portrait.png", "volume_relpath": p1_vol_rel})
        p2_ref_files.append("portrait.png")

        p2_prompt = (
            "subject_definitions:\n"
            f"<Subject 1> is {char_desc} {p2_pic_map}\n\n"
            "summary:\n"
            "A single 9:16 frontal full-body A-pose character reference sheet view of <Subject 1> from head to "
            f"toe on a pure white seamless background, matching {p2_body_ref} and {p2_face_ref} exactly.\n\n"
            "retention_analysis:\n"
            f"<Subject 1> (appears in [Shot 1]): fully_preserved — Preserve the exact body proportions, height "
            f"ratio, facial identity from {p2_face_ref}, and every upper and lower outfit detail, socks, and "
            f"shoes from {p2_body_ref}. {preset_cfg['cleanup']}\n\n"
            "detailed_description:\n"
            f"One clean, high-resolution single full-body front view (not a multi-view collage). {style_rule}\n"
            "[Shot 1] <Subject 1> stands upright and centered head-to-toe in a vertical 9:16 frame, facing "
            "directly forward in a symmetrical relaxed standing A-pose with empty hands angled slightly outward "
            "away from her torso, palms relaxed and fingers clearly visible, legs straight and slightly apart, "
            "shoes planted flat on an invisible pure white floor with a minimal faint ground contact shadow."
        )
        res_p2, local_p2 = _run_ph3_view(
            "02_front_9x16",
            "9:16",
            p2_vol_inputs,
            p2_ref_files,
            p2_prompt,
            seed + 1,
        )
        p2_vol_rel = res_p2["probeFiles"]["image"]

        # 03: Side full-body A-pose (9:16) anchored on 02_front + src1 + 01_portrait
        p3_prompt = (
            "subject_definitions:\n"
            f"<Subject 1> is {char_desc} <Picture 1> defines her exact standing full-body height, proportions, "
            "outfit silhouette, socks, footwear, and pure white studio lighting; <Picture 2> and <Picture 3> "
            "confirm her original hair accessories, knit textures, and rendering finish.\n\n"
            "summary:\n"
            "A single 9:16 strict 90-degree side-profile full-body character reference view of <Subject 1> facing "
            "image-right on a pure white seamless background, matching the exact height and outfit of <Picture 1>.\n\n"
            "retention_analysis:\n"
            "<Subject 1> (appears in [Shot 1]): fully_preserved — Preserve the identical head-to-toe scale, "
            "body proportions, headwear, hair accessories, cardigan, dress, ruffled skirt hem, socks, and shoes "
            "from <Picture 1>.\n\n"
            "detailed_description:\n"
            f"One clean, high-resolution single full-body side-profile view (not a collage). {style_rule}\n"
            "[Shot 1] <Subject 1> stands upright head-to-toe centered in a vertical 9:16 frame at the exact same "
            "camera distance and vertical height as <Picture 1>, turned cleanly 90 degrees to face image-right "
            f"showing her anatomical right profile, clearly displaying {preset_cfg['side_detail']}."
        )
        res_p3, local_p3 = _run_ph3_view(
            "03_side_9x16",
            "9:16",
            [
                {"filename": "front.png", "volume_relpath": p2_vol_rel},
                {"filename": src_logical, "volume_relpath": src_vol_rel},
                {"filename": "portrait.png", "volume_relpath": p1_vol_rel},
            ],
            ["front.png", src_logical, "portrait.png"],
            p3_prompt,
            seed + 2,
        )
        p3_vol_rel = res_p3["probeFiles"]["image"]

        # 04: Back full-body A-pose (9:16) anchored on 02_front + 03_side + src1
        p4_prompt = (
            "subject_definitions:\n"
            f"<Subject 1> is {char_desc} <Picture 1> (frontal full-body) and <Picture 2> (side full-body) define "
            "her exact standing height, proportions, pure white studio lighting, and full costume structure; "
            "<Picture 3> is the original character design source.\n\n"
            "summary:\n"
            "A single 9:16 strict 180-degree rear full-body A-pose character reference view of <Subject 1> facing "
            "directly away from the camera on a pure white seamless background, strictly consistent with <Picture 1> "
            "and <Picture 2>.\n\n"
            "retention_analysis:\n"
            "<Subject 1> (appears in [Shot 1]): fully_preserved — Preserve exact head-to-toe scale and anatomical "
            f"left/right consistency from behind: {preset_cfg['back_mirror']}.\n\n"
            "detailed_description:\n"
            f"One clean, high-resolution single full-body back view (not a collage). {style_rule}\n"
            "[Shot 1] <Subject 1> stands upright head-to-toe centered in a vertical 9:16 frame at the exact same "
            "camera distance and vertical height as <Picture 1>, facing directly away from the camera in a matching "
            f"relaxed standing A-pose, showing the {preset_cfg['back_detail']}."
        )
        _res_p4, local_p4 = _run_ph3_view(
            "04_back_9x16",
            "9:16",
            [
                {"filename": "front.png", "volume_relpath": p2_vol_rel},
                {"filename": "side.png", "volume_relpath": p3_vol_rel},
                {"filename": src_logical, "volume_relpath": src_vol_rel},
            ],
            ["front.png", "side.png", src_logical],
            p4_prompt,
            seed + 3,
        )

        clean_sheet = compose_amiaomiao_ref_sheet(
            [local_p1, local_p2, local_p3, local_p4],
            local_out / "ref_sheet_clean.png",
            target_height=2048,
        )
        masked_sheet = compose_amiaomiao_ref_sheet(
            [local_p1, local_p2, local_p3, local_p4],
            local_out / "ref_sheet_face_masked.png",
            target_height=2048,
            blur_panel_boxes={
                1: DEFAULT_FRONT_FACE_BOX,
                2: DEFAULT_SIDE_FACE_BOX,
            },
        )
        print(f"\n=== [PH3] Composed clean sheet:  {clean_sheet} ===")
        print(f"=== [PH3] Composed masked sheet: {masked_sheet} ===")
        report_path = local_out / "ph3_report.json"
        report_path.write_text(
            json.dumps(
                {
                    "views": summary,
                    "cleanSheet": str(clean_sheet),
                    "faceMaskedSheet": str(masked_sheet),
                },
                indent=2,
                ensure_ascii=False,
            ),
            encoding="utf-8",
        )
        return

    if mode == "ref_video_hd":
        if not ref_image or not Path(ref_image).is_file():
            raise ValueError(f"--ref-image must point to an existing local image file (got {ref_image!r})")
        if not ref_video or not Path(ref_video).is_file():
            raise ValueError(f"--ref-video must point to an existing local video file (got {ref_video!r})")

        src_front = Path(ref_image)
        src_vid = Path(ref_video)
        front_logical = f"ref1{src_front.suffix.lower() or '.jpg'}"
        vid_logical = f"ref_video1{src_vid.suffix.lower() or '.mp4'}"
        front_vol_rel = f"probe-inputs/{run_tag}/{front_logical}"
        vid_vol_rel = f"probe-inputs/{run_tag}/{vid_logical}"

        vol_inputs = [
            {"filename": front_logical, "volume_relpath": front_vol_rel},
            {"filename": vid_logical, "volume_relpath": vid_vol_rel},
        ]
        ref_image_list = [front_logical]
        pic_refs_label = "<Picture 1>"

        src_back: Path | None = None
        back_vol_rel = ""
        if ref_image_back:
            if not Path(ref_image_back).is_file():
                raise ValueError(f"--ref-image-back not found: {ref_image_back!r}")
            src_back = Path(ref_image_back)
            back_logical = f"ref2{src_back.suffix.lower() or '.jpg'}"
            back_vol_rel = f"probe-inputs/{run_tag}/{back_logical}"
            vol_inputs.insert(1, {"filename": back_logical, "volume_relpath": back_vol_rel})
            ref_image_list.append(back_logical)
            pic_refs_label = "<Picture 1> (front view) and <Picture 2> (back view)"

        src_vid_seg2: Path | None = None
        vid2_logical = ""
        vid2_vol_rel = ""
        if ref_video_seg2:
            if not Path(ref_video_seg2).is_file():
                raise ValueError(f"--ref-video-seg2 not found: {ref_video_seg2!r}")
            src_vid_seg2 = Path(ref_video_seg2)
            vid2_logical = f"ref_video2{src_vid_seg2.suffix.lower() or '.mp4'}"
            vid2_vol_rel = f"probe-inputs/{run_tag}/{vid2_logical}"

        print(
            f"=== [Step 0] Uploading HD refs ({len(ref_image_list)} image(s) + "
            f"{2 if src_vid_seg2 else 1} video(s)) to probe-inputs/{run_tag}/ ==="
        )
        with h3_volume.batch_upload(force=True) as batch:
            batch.put_file(str(src_front), front_vol_rel)
            if src_back is not None:
                batch.put_file(str(src_back), back_vol_rel)
            batch.put_file(str(src_vid), vid_vol_rel)
            if src_vid_seg2 is not None:
                batch.put_file(str(src_vid_seg2), vid2_vol_rel)

        def _build_hd_prompt(sec_val: float) -> str:
            if prompt.strip():
                return prompt.strip()
            sec_label = int(round(sec_val))
            if keep_source_scene:
                subject2_def = (
                    "<Subject 2> is the background environment inherited from <Video 1>: the indoor/outdoor "
                    "stage space, environment lighting, color palette, and depth-of-field atmosphere. "
                    "Only the background and lighting are carried over; the original character in <Video 1> "
                    "is not retained."
                )
                summary_scene = ""
                retention_scene = (
                    "the source video's environment, lighting, and depth-of-field atmosphere are maintained "
                    "consistently across all shots."
                )
                detail_scene = "Preserve the source video's camera, background, lighting, objects, and all other elements as defined by <Subject 2>."
            else:
                subject2_def = (
                    "<Subject 2> is the target scene: a clean, minimal warm golden-hour studio stage with a smooth "
                    "warm taupe-to-charcoal gradient backdrop, soft champagne-amber rim lighting outlining the "
                    "character's hair, shoulders, and silhouette, subtle soft studio floor shadows, and gentle bokeh "
                    "warm light falloff. Clean and minimal."
                )
                summary_scene = "the scene is set to <Subject 2>, "
                retention_scene = (
                    "the clean minimal warm golden-hour studio stage and rim lighting are maintained "
                    "consistently across all shots."
                )
                detail_scene = "The scene is a clean minimal warm golden-hour studio stage as defined by <Subject 2>."

            swap_directive = (
                "\n\nReplace the character in <Video 1> with the character in <Picture 1> as defined by "
                "<Subject 1>. Keep the replacement character's identity, outfit, and 3D anime game art style "
                f"from <Picture 1>. {detail_scene} Match the target person's exact position, full-body scale, "
                "camera framing, pose, eye gaze, exact eye openness, natural blinking timing, and subtle mouth "
                "shapes from <Video 1>. Keep both eyes clearly open and symmetrical whenever the dancer in "
                "<Video 1> has open eyes, blinking or smiling gently only on the exact brief beats when "
                "<Video 1> does; preserve <Subject 1>'s composed character expression without forced squinting, "
                "asymmetric winking, exaggerated wide-open grins, or distorted eyelids. Do not zoom the camera "
                "closer than <Video 1>, and do not show the reference sheet or its background."
                if use_swap_lora
                else f" {detail_scene}"
            )
            preset_cfg = CHAR_PRESETS.get(char_preset, CHAR_PRESETS["wuwa_red"])
            return (
                "## subject_definitions\n\n"
                f"<Subject 1> is the target character defined by {pic_refs_label}: {preset_cfg['desc']}. "
                "Facial identity, eye shape, eye color, hairstyle silhouette, and outfit structure are fixed, while "
                "eye openness, blinking timing, gaze direction, and subtle mouth shapes follow <Video 1> faithfully "
                "and naturally in-character. "
                f"This subject is the sole character appearance reference for the entire target video; "
                f"{pic_refs_label} is used only for identity and appearance, not as the target video's first frame.\n\n"
                f"{subject2_def}\n\n"
                "<Subject 3> is the overall visual style defined by <Picture 1>: Wuthering Waves high-craft 3D "
                "Unreal Engine 5 NPR anime character render style with silky anisotropic hair highlights, "
                "luminous translucent subsurface skin shading, tactile knit and leather specular reflections, "
                "soft warm rim light, and clean 3D depth separation without heavy black 2D outlines.\n\n"
                f"<Video 1> is the source video. Only its first {sec_label} seconds are used as the sole reference "
                "for actions, poses, hand and foot movements, body turns, exact eye openness, blinking timing, "
                "subtle smiles, mouth shapes, eye gaze, action rhythm, pauses, camera movement, cuts, framing, "
                "and perspective. All actions, facial timing, and camera framing must be replicated faithfully.\n\n"
                "## summary\n\n"
                f"[action transfer + reference generation] The target video is generated from the first {sec_label} "
                "seconds of <Video 1> for action and expression transfer. The original character in <Video 1> is "
                f"replaced by <Subject 1>, {summary_scene}and the overall visual style is unified to "
                "<Subject 3>. All actions, poses, faithful facial timing, and camera framing from <Video 1> "
                "are replicated faithfully.\n\n"
                "## retention_analysis\n\n"
                "<Subject 1> (appears throughout): fully_preserved — the character's full appearance, identity, "
                "composed facial proportions, symmetrical eye shape, and outfit as defined are preserved consistently "
                "across all shots while faithfully tracking <Video 1>'s natural eye openness and subtle expressions.\n"
                f"<Subject 2> (scene throughout): fully_preserved — {retention_scene}\n"
                "<Subject 3> (visual style throughout): fully_preserved — the Wuthering Waves 3D UE5 NPR "
                "character render style is applied consistently across the entire target video.\n"
                f"<Video 1> (first {sec_label} seconds, action, expression and camera structure): fully_preserved — "
                "all actions, poses, hand/foot movements, body turns, exact eye openness, brief blinking beats, "
                "subtle mouth shapes, eye gaze, rhythm, pauses, camera framing, and composition are replicated faithfully.\n\n"
                "## detailed_description\n\n"
                "The target video is rendered in a Wuthering Waves 3D UE5 NPR character render style as defined "
                f"by <Subject 3>.{swap_directive}\n\n"
                f"All actions, poses, exact facial timing, and camera framing are inherited from the first "
                f"{sec_label} seconds of <Video 1>.\n\n"
                "## overall_soundscape\n\n"
                "Inherited from <Video 1>'s original ambient and physical sound layers.\n\n"
                "## non_diegetic_music\n\n"
                "Inherited from <Video 1>'s original background music track."
            )

        # Optional Pass-2-only lightweight 360 turnaround RefMod extraction on the SAME warm container
        hd_refmods: list[dict] = []
        refmod_tag = ""
        if turnaround_video:
            src_turn = Path(turnaround_video)
            if not src_turn.is_file():
                raise ValueError(f"--turnaround-video not found: {turnaround_video!r}")
            turn_logical = f"turnaround{src_turn.suffix.lower() or '.mp4'}"
            turn_vol_rel = f"probe-inputs/{run_tag}/{turn_logical}"
            with h3_volume.batch_upload(force=True) as batch:
                batch.put_file(str(src_turn), turn_vol_rel)
            preset_cfg = CHAR_PRESETS.get(char_preset, CHAR_PRESETS["wuwa_red"])
            turn_mod_name = f"{char_preset}_turn_{turn_latent_frames}f_{run_tag}"
            print(
                f"\n=== [HD RefMod] Extracting {turn_latent_frames}f 360 turnaround RefMod: "
                f"{turn_mod_name} (ret p1={refmod_ret_p1}, p2={refmod_ret_p2}) ==="
            )
            t0 = time.monotonic()
            res_turn_mod = runner.run.remote(
                {
                    "volume_input_files": [{"filename": turn_logical, "volume_relpath": turn_vol_rel}],
                    "refmod_extract_spec": {
                        "name": turn_mod_name,
                        "subfolder": "chars",
                        "mode": "Full Reference",
                        "concept_type": "identity",
                        "ref_video_files": [turn_logical],
                        "ref_resolution": 544,
                        "latent_frames": turn_latent_frames,
                        "max_tokens": 0,
                        "image_refs": "separate",
                        "description": f"{char_preset} 360 turnaround: {preset_cfg['desc']}",
                        "save": True,
                    },
                    "save_probe_dir": f"{run_tag}/refmod_turn",
                }
            )
            res_turn_mod["label"] = "extract_turnaround_refmod"
            res_turn_mod["clientWallSeconds"] = round(time.monotonic() - t0, 2)
            summary.append(res_turn_mod)
            print(
                f"[HD RefMod] Extracted -> {res_turn_mod.get('modName')} "
                f"({res_turn_mod.get('sizeBytes', 0) / 1024:.1f} KB, details={res_turn_mod.get('details')}) "
                f"in {res_turn_mod['clientWallSeconds']}s"
            )
            hd_refmods = [{"name": res_turn_mod["modName"], "strength": 1.0, "copies": 1}]
            refmod_tag = f"_rm{int(round(refmod_ret_p1*100))}_{int(round(refmod_ret_p2*100))}"

        res_tier = resolution
        lora_tag = f"_swap{int(round(swap_lora_pass1*100))}_{int(round(swap_lora_pass2*100))}" if use_swap_lora else ""
        extra_loras: list[dict] = []
        if use_swap_lora:
            if swap_lora_pass1 > 0:
                extra_loras.append(
                    {"filename": DEFAULT_CHARACTER_SWAP_LORA_FILENAME, "strength": swap_lora_pass1, "pass": "pass1"}
                )
            if swap_lora_pass2 > 0:
                extra_loras.append(
                    {"filename": DEFAULT_CHARACTER_SWAP_LORA_FILENAME, "strength": swap_lora_pass2, "pass": "pass2"}
                )

        cont_tag = "_seg2" if (parent_pass1_vol_rel or parent_pass2_vol_rel) else ("_seg1" if src_vid_seg2 else "")
        label = f"ref_vid_hd_{char_preset}_{checkpoint}{lora_tag}{refmod_tag}{cont_tag}_{int(round(seconds))}s_{res_tier}"
        h3_spec: dict = {
            "prompt": _build_hd_prompt(seconds),
            "checkpoint_id": checkpoint,
            "mode": "two_pass",
            "aspect_ratio": aspect_ratio,
            "resolution": res_tier,
            "seconds": seconds,
            "seed": seed,
            "generate_audio": True,
            "loras": extra_loras,
            "ref_image_files": ref_image_list,
            "ref_video_files": [vid_logical],
            "use_ref_video_audio": True,
            "ref_image_size": "max",
        }
        if hd_refmods:
            h3_spec["refmods"] = hd_refmods
            h3_spec["refmod_retention_pass1"] = refmod_ret_p1
            h3_spec["refmod_retention_pass2"] = refmod_ret_p2
        if parent_pass1_vol_rel:
            vol_inputs.append({"filename": "parent_p1.safetensors", "volume_relpath": parent_pass1_vol_rel})
            h3_spec["parent_pass1_latent_file"] = "parent_p1.safetensors"
        if parent_pass2_vol_rel:
            vol_inputs.append({"filename": "parent_p2.safetensors", "volume_relpath": parent_pass2_vol_rel})
            h3_spec["parent_pass2_latent_file"] = "parent_p2.safetensors"
        if parent_pass1_vol_rel or parent_pass2_vol_rel:
            h3_spec["overlap_frames"] = 22
            h3_spec["audio_overlap_frames"] = 18
            h3_spec["enable_overlap_restore"] = True

        seg1_res = _run_and_download(
            label,
            {
                "volume_input_files": vol_inputs,
                "h3_spec": h3_spec,
                "save_probe_dir": f"{run_tag}/{label}",
            },
        )

        # Optional warm-chained Segment 2 on the SAME H200 container (exact 10.125s = 124 + 119 frames)
        if src_vid_seg2 is not None:
            p1_rel = (seg1_res.get("probeFiles") or {}).get("pass1_latent")
            p2_rel = (seg1_res.get("probeFiles") or {}).get("pass2_latent")
            if p1_rel and p2_rel:
                seg2_vol_inputs = [
                    {"filename": front_logical, "volume_relpath": front_vol_rel},
                    {"filename": vid2_logical, "volume_relpath": vid2_vol_rel},
                    {"filename": "parent_p1.safetensors", "volume_relpath": p1_rel},
                    {"filename": "parent_p2.safetensors", "volume_relpath": p2_rel},
                ]
                if src_back is not None:
                    seg2_vol_inputs.insert(1, {"filename": back_logical, "volume_relpath": back_vol_rel})
                seg2_label = (
                    f"ref_vid_hd_{char_preset}_{checkpoint}{lora_tag}{refmod_tag}_seg2_{int(round(seconds_seg2))}s_{res_tier}"
                )
                seg2_spec: dict = {
                    "prompt": prompt_seg2.strip() or _build_hd_prompt(seconds_seg2),
                    "checkpoint_id": checkpoint,
                    "mode": "two_pass",
                    "aspect_ratio": aspect_ratio,
                    "resolution": res_tier,
                    "seconds": seconds_seg2,
                    "seed": seed + 100,
                    "generate_audio": True,
                    "loras": extra_loras,
                    "ref_image_files": ref_image_list,
                    "ref_video_files": [vid2_logical],
                    "use_ref_video_audio": True,
                    "ref_image_size": "max",
                    "parent_pass1_latent_file": "parent_p1.safetensors",
                    "parent_pass2_latent_file": "parent_p2.safetensors",
                    "overlap_frames": 22,
                    "audio_overlap_frames": 18,
                    "enable_overlap_restore": True,
                }
                if hd_refmods:
                    seg2_spec["refmods"] = hd_refmods
                    seg2_spec["refmod_retention_pass1"] = refmod_ret_p1
                    seg2_spec["refmod_retention_pass2"] = refmod_ret_p2
                _run_and_download(
                    seg2_label,
                    {
                        "volume_input_files": seg2_vol_inputs,
                        "h3_spec": seg2_spec,
                        "save_probe_dir": f"{run_tag}/{seg2_label}",
                    },
                )

        report_path = local_out / "probe_report.json"
        report_path.write_text(json.dumps(summary, indent=2, ensure_ascii=False), encoding="utf-8")
        print(f"\n=== [Step 0] Report saved to {report_path} ===")
        return

    if mode == "turnaround":
        if not ref_image or not Path(ref_image).is_file():
            raise ValueError(f"--ref-image must point to an existing local image file (got {ref_image!r})")
        preset_cfg = CHAR_PRESETS.get(char_preset, CHAR_PRESETS["wuwa_red"])
        src_ref = Path(ref_image)
        ref_logical = f"ref1{src_ref.suffix.lower() or '.png'}"
        ref_vol_rel = f"probe-inputs/{run_tag}/{ref_logical}"
        print(f"=== [Turnaround] Uploading ref sheet {src_ref.name} (preset={char_preset}) -> {ref_vol_rel} ===")
        with h3_volume.batch_upload(force=True) as batch:
            batch.put_file(str(src_ref), ref_vol_rel)

        turnaround_prompt = prompt.strip() or (
            "## subject_definitions\n\n"
            f"<Subject 1> is the single character defined by <Picture 1>: {preset_cfg['desc']}. "
            "<Picture 1> is a multi-view character reference sheet used ONLY for identity and 3D design; "
            "render ONLY ONE single full-body character centered in frame — never split panels, never multiple copies.\n\n"
            "<Subject 2> is a pure solid seamless white studio cyclorama backdrop (#FFFFFF) with clean even "
            "diffuse softbox studio lighting and subtle soft floor contact shadow beneath her footwear.\n\n"
            "<Subject 3> is Wuthering Waves high-craft 3D Unreal Engine 5 NPR anime character render style "
            "with crisp silky hair highlights, smooth subsurface skin shading, clean fabric and knit textures, "
            "and sharp 3D depth.\n\n"
            "## summary\n\n"
            "Full-body 360-degree studio character turnaround turntable video of <Subject 1> on <Subject 2> "
            "in <Subject 3> visual style.\n\n"
            "## detailed_description\n\n"
            "A locked, completely stationary studio camera at eye level frames ONLY ONE full-body <Subject 1> "
            "head-to-toe in the center of a vertical 9:16 pure white seamless studio background (<Subject 2>). "
            "She stands upright in a neat relaxed A-pose with a gentle calm smile, arms relaxed slightly away "
            "from her sides, feet shoulder-width apart on an invisible turntable. "
            "She rotates smoothly and continuously a full 360 degrees clockwise at steady constant speed over "
            "5 seconds: starting facing straight front, turning cleanly through right three-quarter view, "
            f"right side profile, back three-quarter view, full back view (clearly showing {preset_cfg['back_detail']}), "
            "left side profile, left three-quarter view, and finishing back facing straight front. "
            "Her proportions, head-to-body ratio, facial features, hair silhouette, and every outfit detail "
            "stay completely rigid and consistent throughout the entire 360-degree rotation."
        )
        res_tier = resolution
        label = f"turnaround_360_{char_preset}_{checkpoint}_{int(round(seconds))}s_{res_tier}"
        _run_and_download(
            label,
            {
                "volume_input_files": [{"filename": ref_logical, "volume_relpath": ref_vol_rel}],
                "h3_spec": {
                    "prompt": turnaround_prompt,
                    "checkpoint_id": checkpoint,
                    "mode": "two_pass",
                    "aspect_ratio": aspect_ratio,
                    "resolution": res_tier,
                    "seconds": seconds,
                    "seed": seed,
                    "generate_audio": False,
                    "ref_image_files": [ref_logical],
                    "ref_image_size": "max",
                },
                "save_probe_dir": f"{run_tag}/{label}",
            },
        )
        report_path = local_out / "probe_report.json"
        report_path.write_text(json.dumps(summary, indent=2, ensure_ascii=False), encoding="utf-8")
        print(f"\n=== [Turnaround] Report saved to {report_path} ===")
        return

    if mode == "fnoji_charsheet":
        if not ref_image or not Path(ref_image).is_file():
            raise ValueError(f"--ref-image must point to an existing local image file (got {ref_image!r})")
        preset_cfg = CHAR_PRESETS.get(char_preset, CHAR_PRESETS["chisa_pizzahut"])
        src1 = Path(ref_image)
        l1 = f"ref1{src1.suffix.lower() or '.jpg'}"
        v1 = f"probe-inputs/{run_tag}/{l1}"
        vol_inputs = [{"filename": l1, "volume_relpath": v1}]
        ref_imgs = [l1]

        src2: Path | None = None
        v2 = ""
        if ref_image_2:
            if not Path(ref_image_2).is_file():
                raise ValueError(f"--ref-image-2 not found: {ref_image_2!r}")
            src2 = Path(ref_image_2)
            l2 = f"ref2{src2.suffix.lower() or '.png'}"
            v2 = f"probe-inputs/{run_tag}/{l2}"
            vol_inputs.append({"filename": l2, "volume_relpath": v2})
            ref_imgs.append(l2)

        print(f"=== [fnoji CharSheet] Uploading {len(ref_imgs)} ref image(s) for preset={char_preset} ===")
        with h3_volume.batch_upload(force=True) as batch:
            batch.put_file(str(src1), v1)
            if src2 is not None:
                batch.put_file(str(src2), v2)

        pic_desc = (
            "<Picture 1> defines her crisp high-resolution facial identity, narrow glossy crimson eyes, "
            "beret, hair accessories, knit textures, bows, and dress details; <Picture 2> defines her exact "
            "3D Wuthering Waves full-body A-pose proportions, socks, footwear, and neutral medium-gray 3D "
            "studio lighting."
            if src2 is not None
            else "<Picture 1> defines her identity, outfit, and rendering style."
        )
        charsheet_prompt = prompt.strip() or (
            "## subject_definitions\n\n"
            f"<Subject 1> is the single 3D anime game character: {preset_cfg['desc']}. {pic_desc} "
            f"{preset_cfg['cleanup']} Render ONLY ONE single 3D character at a time — never split panels.\n\n"
            "<Subject 2> is a clean neutral matte medium-gray 3D studio backdrop (#787878) with crisp "
            "directional studio key lighting from upper-left casting subtle soft 3D cel shadows across the "
            "nose bridge, jawline, neck, knit folds, and subtle floor contact shadow.\n\n"
            "<Subject 3> is Wuthering Waves playable 3D Unreal Engine 5 NPR game character model render "
            "style: sculptural 3D cel-shaded anime geometry with delicate directional face shading, silky "
            "anisotropic hair highlights, crisp knit and ribbon detail, sharp dark upper eyelashes, and "
            "authentic in-game 3D character showcase polish.\n\n"
            "## summary\n\n"
            "A 5-second, 2-shot 3D character showcase turnaround video of <Subject 1> on <Subject 2> in "
            "<Subject 3> visual style: [Shot 1] smooth full-body 360-degree turntable spin, followed by "
            "[Shot 2] tight face-and-shoulders close-up head turn showing straight front and 3/4 angles.\n\n"
            "## detailed_description\n\n"
            "[Shot 1] (0.0s to 3.3s) A stationary studio camera frames <Subject 1> head-to-toe centered on "
            "the neutral medium-gray studio backdrop (<Subject 2>). Standing upright in a neat relaxed "
            "standing A-pose with empty hands and calm composed expression, she rotates smoothly and "
            "continuously a full 360 degrees clockwise on an invisible turntable: facing straight front, "
            "turning cleanly through right side profile, full back view (showing "
            f"{preset_cfg['back_detail']}), left side profile, and returning to front view.\n\n"
            "[Shot 2] (3.3s to 5.17s) Clean hard cut to a tight extreme close-up portrait framing <Subject 1> "
            "from the collarbone/shoulders to the top of her beret filling the 4:5 frame on the exact same "
            "neutral medium-gray studio backdrop (<Subject 2>) and crisp directional 3D cel lighting. "
            "She first looks straight into the camera with her signature composed cool-cute gentle closed-mouth "
            "slight smile and symmetrical narrow glossy crimson-red eyes, then smoothly rotates her head and "
            "shoulders to a clean 3/4 right-side portrait angle (clearly revealing her crisp nose bridge, "
            "jawline shadow, crimson ribbon bow, white pom-pom earring, and choker), and finishes gently "
            "turned toward a 3/4 left-side angle (revealing her twin white hairpins and beret side tag). "
            "Strict 3D model consistency across both shots."
        )
        label = f"fnoji_charsheet_{char_preset}_{checkpoint}_124f_4x5"
        _run_and_download(
            label,
            {
                "volume_input_files": vol_inputs,
                "h3_spec": {
                    "prompt": charsheet_prompt,
                    "checkpoint_id": checkpoint,
                    "mode": "two_pass",
                    "pass1_width": 640,
                    "pass1_height": 800,
                    "pass2_width": 1280,
                    "pass2_height": 1600,
                    "seconds": 5.0,
                    "seed": seed,
                    "generate_audio": False,
                    "ref_image_files": ref_imgs,
                    "ref_image_size": "max",
                },
                "save_probe_dir": f"{run_tag}/{label}",
            },
        )
        report_path = local_out / "probe_report.json"
        report_path.write_text(json.dumps(summary, indent=2, ensure_ascii=False), encoding="utf-8")
        print(f"\n=== [fnoji CharSheet] Report saved to {report_path} ===")
        return

    if mode == "refmod_benchmark":
        if not ref_image or not Path(ref_image).is_file():
            raise ValueError(f"--ref-image must point to an existing local image file (got {ref_image!r})")
        if not turnaround_video or not Path(turnaround_video).is_file():
            raise ValueError(f"--turnaround-video must point to an existing local MP4 (got {turnaround_video!r})")
        if not ref_video or not Path(ref_video).is_file():
            raise ValueError(f"--ref-video must point to an existing local dance MP4 (got {ref_video!r})")

        src_sheet = Path(ref_image)
        src_turn = Path(turnaround_video)
        src_dance = Path(ref_video)
        sheet_logical = f"ref_sheet{src_sheet.suffix.lower() or '.png'}"
        turn_logical = f"turnaround{src_turn.suffix.lower() or '.mp4'}"
        dance_logical = f"dance_ref{src_dance.suffix.lower() or '.mp4'}"
        sheet_vol_rel = f"probe-inputs/{run_tag}/{sheet_logical}"
        turn_vol_rel = f"probe-inputs/{run_tag}/{turn_logical}"
        dance_vol_rel = f"probe-inputs/{run_tag}/{dance_logical}"

        print(
            f"=== [RefMod Benchmark] Uploading sheet ({src_sheet.name}) + turnaround ({src_turn.name}) "
            f"+ dance ({src_dance.name}) to probe-inputs/{run_tag}/ ==="
        )
        with h3_volume.batch_upload(force=True) as batch:
            batch.put_file(str(src_sheet), sheet_vol_rel)
            batch.put_file(str(src_turn), turn_vol_rel)
            batch.put_file(str(src_dance), dance_vol_rel)

        char_desc = (
            "a petite anime game girl with glossy crimson-red hair, a tall curved crimson ahoge, "
            "a fluffy white ruffled headband, a silver triangular clip and twin dark hairpins on her right bangs, "
            "twin side hair buns with a black ribbon bow and a single long asymmetric crimson ponytail with dark "
            "navy-black tips hanging down her right side, bright luminous ruby-pink eyes, a white-and-crimson "
            "collar choker with silver clasp, a white ribbed halter top beneath a slouchy black chunky-knit "
            "off-shoulder long-sleeve sweater with knitted bow details along the sleeves, a wide black leather "
            "waist belt with silver buckle and triangular hip charm, a layered cream pleated mini-skirt with an "
            "asymmetric dark crimson tartan plaid overskirt panel, a black garter strap on her left thigh, black "
            "ribbed socks with a red stripe, and chunky black lace-up platform combat boots."
        )

        # Step 1: Extract sheet RefMod (Full Reference, 1024px short edge, separate image ref)
        sheet_mod_name = f"wuwa_sheet_{run_tag}"
        print(f"\n=== [RefMod 1/4] Extracting sheet RefMod: {sheet_mod_name} ===")
        t0 = time.monotonic()
        res_sheet_mod = runner.run.remote(
            {
                "volume_input_files": [{"filename": sheet_logical, "volume_relpath": sheet_vol_rel}],
                "refmod_extract_spec": {
                    "name": sheet_mod_name,
                    "subfolder": "bench",
                    "mode": "Full Reference",
                    "concept_type": "identity",
                    "ref_image_files": [sheet_logical],
                    "ref_resolution": 1024,
                    "max_tokens": 0,
                    "image_refs": "separate",
                    "description": f"Wuthering Waves 3D NPR character sheet: {char_desc}",
                    "save": True,
                },
                "save_probe_dir": f"{run_tag}/refmod_sheet",
            }
        )
        res_sheet_mod["label"] = "extract_sheet_refmod"
        res_sheet_mod["clientWallSeconds"] = round(time.monotonic() - t0, 2)
        summary.append(res_sheet_mod)
        print(
            f"[RefMod] Sheet extracted -> {res_sheet_mod.get('modName')} "
            f"({res_sheet_mod.get('sizeBytes', 0) / 1024:.1f} KB, "
            f"details={res_sheet_mod.get('details')}) in {res_sheet_mod['clientWallSeconds']}s"
        )

        # Step 2: Extract 360 turnaround RefMod (Full Reference, 544px short edge, 22 evenly spaced frames -> 7 latent frames)
        turn_mod_name = f"wuwa_turn_{run_tag}"
        print(f"\n=== [RefMod 2/4] Extracting 360 turnaround RefMod: {turn_mod_name} ===")
        t0 = time.monotonic()
        res_turn_mod = runner.run.remote(
            {
                "volume_input_files": [{"filename": turn_logical, "volume_relpath": turn_vol_rel}],
                "refmod_extract_spec": {
                    "name": turn_mod_name,
                    "subfolder": "bench",
                    "mode": "Full Reference",
                    "concept_type": "identity",
                    "ref_video_files": [turn_logical],
                    "ref_resolution": 544,
                    "latent_frames": 22,
                    "max_tokens": 0,
                    "image_refs": "separate",
                    "description": f"Wuthering Waves 3D NPR character 360 turnaround: {char_desc}",
                    "save": True,
                },
                "save_probe_dir": f"{run_tag}/refmod_turnaround",
            }
        )
        res_turn_mod["label"] = "extract_turnaround_refmod"
        res_turn_mod["clientWallSeconds"] = round(time.monotonic() - t0, 2)
        summary.append(res_turn_mod)
        print(
            f"[RefMod] Turnaround extracted -> {res_turn_mod.get('modName')} "
            f"({res_turn_mod.get('sizeBytes', 0) / 1024:.1f} KB, "
            f"details={res_turn_mod.get('details')}) in {res_turn_mod['clientWallSeconds']}s"
        )

        # Download both extracted .safetensors locally for inspection
        for tag, r in (("sheet", res_sheet_mod), ("turnaround", res_turn_mod)):
            rel = (r.get("probeFiles") or {}).get("refmod")
            if rel:
                dst = local_out / f"{tag}_{Path(rel).name}"
                with dst.open("wb") as fh:
                    for chunk in h3_volume.read_file(rel):
                        fh.write(chunk)
                r["localRefModPath"] = str(dst)

        extra_loras: list[dict] = []
        if use_swap_lora:
            if swap_lora_pass1 > 0:
                extra_loras.append(
                    {"filename": DEFAULT_CHARACTER_SWAP_LORA_FILENAME, "strength": swap_lora_pass1, "pass": "pass1"}
                )
            if swap_lora_pass2 > 0:
                extra_loras.append(
                    {"filename": DEFAULT_CHARACTER_SWAP_LORA_FILENAME, "strength": swap_lora_pass2, "pass": "pass2"}
                )

        sec_label = int(round(seconds))
        res_tier = resolution

        def _build_bench_prompt(has_pic1: bool) -> str:
            id_source = "defined by <Picture 1>" if has_pic1 else "defined by the injected character reference"
            pic_note = (
                "<Picture 1> is used only for identity and appearance, not as the target video's first frame."
                if has_pic1
                else "Do not show any reference sheet or white studio background."
            )
            style_src = "defined by <Picture 1>" if has_pic1 else "matching the character reference"
            swap_src = "the character in <Picture 1> as defined by <Subject 1>" if has_pic1 else "<Subject 1>"
            return (
                "## subject_definitions\n\n"
                f"<Subject 1> is the target character {id_source}: {char_desc} "
                "Facial identity, eye color, hairstyle silhouette, and outfit structure are fixed, while "
                "facial expressions, blinking, eye gaze, eyebrows, and mouth shapes remain lively, expressive, "
                f"and dynamic rather than frozen. {pic_note}\n\n"
                "<Subject 2> is the background environment inherited from <Video 1>: the indoor/outdoor "
                "stage space, environment lighting, color palette, and depth-of-field atmosphere. "
                "Only the background and lighting are carried over; the original character in <Video 1> "
                "is not retained.\n\n"
                f"<Subject 3> is the overall visual style {style_src}: Wuthering Waves high-craft 3D "
                "Unreal Engine 5 NPR anime character render style with silky anisotropic hair highlights, "
                "luminous translucent subsurface skin shading, tactile knit and leather specular reflections, "
                "soft warm rim light, and clean 3D depth separation without heavy black 2D outlines.\n\n"
                f"<Video 1> is the source video. Only its first {sec_label} seconds are used as the sole reference "
                "for actions, poses, hand and foot movements, body turns, facial expressions, blinking, smiles, "
                "mouth movements, eye gaze, action rhythm, pauses, camera movement, cuts, zoom, composition, "
                "and perspective. All actions, facial expressions, and camera work must be replicated faithfully.\n\n"
                "## summary\n\n"
                f"[action transfer + reference generation] The target video is generated from the first {sec_label} "
                "seconds of <Video 1> for action and expression transfer. The original character in <Video 1> is "
                "replaced by <Subject 1>, and the overall visual style is unified to <Subject 3>. "
                "All actions, poses, lively facial expressions, and camera work from <Video 1> are replicated faithfully.\n\n"
                "## retention_analysis\n\n"
                "<Subject 1> (appears throughout): fully_preserved — the character's full appearance, identity, "
                "and outfit as defined are preserved consistently across all shots while allowing natural, lively "
                "idol facial expressions.\n"
                "<Subject 2> (scene throughout): fully_preserved — the source video's environment, lighting, "
                "and depth-of-field atmosphere are maintained consistently across all shots.\n"
                "<Subject 3> (visual style throughout): fully_preserved — the Wuthering Waves 3D UE5 NPR "
                "character render style is applied consistently across the entire target video.\n"
                f"<Video 1> (first {sec_label} seconds, action, expression and camera structure): fully_preserved — "
                "all actions, poses, hand/foot movements, body turns, facial expressions, blinking, joyful smiles, "
                "eye gaze, rhythm, pauses, camera movement, and composition are replicated faithfully.\n\n"
                "## detailed_description\n\n"
                "The target video is rendered in a Wuthering Waves 3D UE5 NPR character render style as defined "
                f"by <Subject 3>.\n\nReplace the character in <Video 1> with {swap_src}. "
                "Keep the replacement character's identity, outfit, and art style. "
                "Preserve the source video's camera, background, lighting, objects, and all other elements as defined by <Subject 2>. "
                "Match the target person's position, scale, pose, eye gaze, lively facial expressions "
                "(including natural blinking, cheerful closed-eye smiles, playful winks, expressive eyebrow motion, "
                "and joyful mouth movements synced to the beat), and movement from <Video 1>. "
                "Do not freeze the face into a static neutral smile, and do not show any turnaround or reference sheet.\n\n"
                f"All actions, poses, lively facial expressions, and camera work are inherited from the first "
                f"{sec_label} seconds of <Video 1>.\n\n"
                "## overall_soundscape\n\n"
                "Inherited from <Video 1>'s original ambient and physical sound layers.\n\n"
                "## non_diegetic_music\n\n"
                "Inherited from <Video 1>'s original background music track."
            )

        # Step 3 (Variant 1): Pure RefMod (sheet + 360 turnaround RefMod, NO <Picture 1> in R2V)
        v1_label = f"bench_v1_refmod_only_{checkpoint}_{sec_label}s_{res_tier}"
        _run_and_download(
            v1_label,
            {
                "volume_input_files": [{"filename": dance_logical, "volume_relpath": dance_vol_rel}],
                "h3_spec": {
                    "prompt": _build_bench_prompt(has_pic1=False),
                    "checkpoint_id": checkpoint,
                    "mode": "two_pass",
                    "aspect_ratio": aspect_ratio,
                    "resolution": res_tier,
                    "seconds": seconds,
                    "seed": seed,
                    "generate_audio": True,
                    "loras": extra_loras,
                    "ref_video_files": [dance_logical],
                    "use_ref_video_audio": True,
                    "ref_image_size": "max",
                    "refmods": [
                        {"name": res_sheet_mod["modName"], "strength": 1.0, "copies": 1},
                        {"name": res_turn_mod["modName"], "strength": 1.0, "copies": 1},
                    ],
                    "refmod_retention": 1.0,
                },
                "save_probe_dir": f"{run_tag}/{v1_label}",
            },
        )

        # Step 4 (Variant 2): Hybrid (<Picture 1> sheet in Qwen3-VL + 360 turnaround RefMod in DiT)
        v2_label = f"bench_v2_hybrid_pic1_plus_turn_refmod_{checkpoint}_{sec_label}s_{res_tier}"
        _run_and_download(
            v2_label,
            {
                "volume_input_files": [
                    {"filename": sheet_logical, "volume_relpath": sheet_vol_rel},
                    {"filename": dance_logical, "volume_relpath": dance_vol_rel},
                ],
                "h3_spec": {
                    "prompt": _build_bench_prompt(has_pic1=True),
                    "checkpoint_id": checkpoint,
                    "mode": "two_pass",
                    "aspect_ratio": aspect_ratio,
                    "resolution": res_tier,
                    "seconds": seconds,
                    "seed": seed,
                    "generate_audio": True,
                    "loras": extra_loras,
                    "ref_image_files": [sheet_logical],
                    "ref_video_files": [dance_logical],
                    "use_ref_video_audio": True,
                    "ref_image_size": "max",
                    "refmods": [
                        {"name": res_turn_mod["modName"], "strength": 0.85, "copies": 1},
                    ],
                    "refmod_retention": 1.0,
                },
                "save_probe_dir": f"{run_tag}/{v2_label}",
            },
        )

        report_path = local_out / "probe_report.json"
        report_path.write_text(json.dumps(summary, indent=2, ensure_ascii=False), encoding="utf-8")
        print(f"\n=== [RefMod Benchmark] Report saved to {report_path} ===")
        return

    # Keep all comparison inputs identical except the checkpoint. The next
    # segment must use the same latent dimensions as its parent.
    first_checkpoint = checkpoint if mode == "single" else "prism_uncensored"
    clip_spec = {
        "prompt": prompt.strip() or DEFAULT_PROBE_PROMPT_CLIP1,
        "checkpoint_id": first_checkpoint,
        "mode": "two_pass",
        "aspect_ratio": aspect_ratio,
        "resolution": resolution,
        "seconds": seconds,
        "seed": seed,
        "generate_audio": True,
    }
    clip_inputs = []
    if clip_refs or voice is not None:
        with h3_volume.batch_upload(force=True) as batch:
            for index, src in enumerate(clip_refs, start=1):
                filename = f"ref{index}{src.suffix.lower()}"
                rel = f"probe-inputs/{run_tag}/{filename}"
                batch.put_file(str(src), rel)
                clip_inputs.append({"filename": filename, "volume_relpath": rel})
            if clip_refs:
                clip_spec["ref_image_files"] = [item["filename"] for item in clip_inputs]
                clip_spec["ref_image_size"] = "max"
                if regions is not None:
                    clip_spec["ref_image_regions"] = regions
            if voice is not None:
                filename = f"voice1{voice.suffix.lower()}"
                rel = f"probe-inputs/{run_tag}/{filename}"
                batch.put_file(str(voice), rel)
                clip_inputs.append({"filename": filename, "volume_relpath": rel})
                clip_spec["ref_audio_files"] = [filename]

    model_label = "prism" if first_checkpoint == "prism_uncensored" else "official_ref2va"
    if not continue_single:
        clip1a = _run_and_download(
            f"clip1a_{model_label}_two_pass",
            {
                "volume_input_files": clip_inputs,
                "h3_spec": clip_spec,
                "save_probe_dir": f"{run_tag}/clip1a_{model_label}",
            },
        )

    if mode == "compare":
        parent_pass1_vol_rel = (clip1a.get("probeFiles") or {}).get("pass1_latent")
        parent_pass2_vol_rel = (clip1a.get("probeFiles") or {}).get("pass2_latent")
        if not parent_pass1_vol_rel or not parent_pass2_vol_rel:
            raise RuntimeError("H3 compare requires both parent latents for continuation")
        _run_and_download(
            "clip1b_official_ref2va_two_pass",
            {
                "volume_input_files": clip_inputs,
                "h3_spec": {**clip_spec, "checkpoint_id": "official_ref2va"},
                "save_probe_dir": f"{run_tag}/clip1b_official",
            },
        )

        clip_spec = {
            **clip_spec,
            "prompt": prompt_seg2.strip() or prompt.strip() or DEFAULT_PROBE_PROMPT_CLIP2,
            "seed": seed + 100,
        }

    if continue_single or mode == "compare":
        _run_and_download(
            f"clip2_{model_label}_latent_continue",
            {
                "volume_input_files": [
                    *clip_inputs,
                    {"filename": "parent_p1.safetensors", "volume_relpath": parent_pass1_vol_rel},
                    {"filename": "parent_p2.safetensors", "volume_relpath": parent_pass2_vol_rel},
                ],
                "h3_spec": {
                    **clip_spec,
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

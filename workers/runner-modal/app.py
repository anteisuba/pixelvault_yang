"""ANTEI Runner on Modal —— 统一 ComfyUI v0.46.0 + GPU Memory Snapshot + R2 直写输出。

2026-10-06 从 RunPod 切过来，2026-10-21 Worker 里的 RunPod 分支已删，Modal 是唯一后端。
2026-11-29 升级：
- 统一 MainRunner 与 QwenRunner 到同一个 ComfyUI v0.46.0 底座（支持 MOSS-Image /
  Qwen-Image 2.1 / Krea 2 / Z-Image / Anima），直接从仓库内嵌 `workers/runner-comfyui-fork/`
  脚本（不再需要手工同步到外部 fork 仓）。
- 开启 GPU Memory Snapshot（`@modal.enter(snap=True)` 预热 ComfyUI，`@modal.enter(snap=False)`
  与每次任务前 `volume.reload()` 保证看见最新网络卷权重）。
- 通过 `modal.Dict` 区分真 `IN_QUEUE`（排队/冷启动）与 `IN_PROGRESS`（已进 GPU 执行）并带回
  阶段名，供 Execution Worker 准确区分排队与执行超时。

HTTP（全部要 `Authorization: Bearer $RUNNER_MODAL_TOKEN`）：
  POST /run          {"input": {...}, "target": "main" | "qwen"} -> {"id": "fc-..."}
  GET  /status/{id}  -> {"status": "IN_QUEUE" | "IN_PROGRESS" | "COMPLETED" | "FAILED", "phase"?, "output"?, "error"?}
  POST /cancel/{id}  -> {"ok": true}
  GET  /health       -> {"ok": true}
  POST /tag          {"imageUrl": "https://..."} -> {"style": [[tag, score], ...], "character": ..., ...}
                     （PixAI Tagger 认图，同步返回；助手反推画风用，见下方 Tagger）

部署：modal deploy workers/runner-modal/app.py
"""

import hmac
import os
from pathlib import Path
import subprocess
import sys
import time
import urllib.request

import modal

APP_NAME = os.environ.get("RUNNER_MODAL_APP", "pixelvault-runner")
VOLUME_NAME = os.environ.get("RUNNER_MODAL_VOLUME", "pixelvault-runner-models")
JOB_STATE_DICT_NAME = os.environ.get(
    "RUNNER_MODAL_JOB_STATE_DICT", f"{APP_NAME}-job-states"
)
# 两把 Secret 分开：`pixelvault-runner` 由 owner 在 Modal 后台建（CIVITAI_KEY，下载
# Civitai 底模/LoRA 用）；`pixelvault-runner-token` 放 Worker 调这里的 bearer token。
SECRET_NAME = os.environ.get("RUNNER_MODAL_SECRET", "pixelvault-runner")
TOKEN_SECRET_NAME = os.environ.get("RUNNER_MODAL_TOKEN_SECRET", "pixelvault-runner-token")

# 统一 ComfyUI v0.46.0 底座（在 5.10.0-base 的 CUDA 12.8 PyTorch 上升级，不拉 cu130）。
COMFYUI_BASE_IMAGE = "runpod/worker-comfyui:5.10.0-base"
COMFYUI_COMMIT = "a277b5bf213e8a44fa34817b7770b54f86ef4cea"
FORK_DIR = Path(__file__).resolve().parent.parent / "runner-comfyui-fork"

# 挂在 stock `extra_model_paths.yaml` 本来就找的位置，fork 里的路径一个都不用改。
VOLUME_PATH = "/runpod-volume"
COMFY_URL = "http://127.0.0.1:8188"
COMFY_START_TIMEOUT_S = 180

app = modal.App(APP_NAME)
volume = modal.Volume.from_name(VOLUME_NAME, create_if_missing=True)
job_states = modal.Dict.from_name(JOB_STATE_DICT_NAME, create_if_missing=True)
secret = modal.Secret.from_name(SECRET_NAME)
token_secret = modal.Secret.from_name(TOKEN_SECRET_NAME)

comfy_base_image = (
    modal.Image.from_registry(COMFYUI_BASE_IMAGE)
    .run_commands(
        f"git -C /comfyui fetch --depth 1 origin {COMFYUI_COMMIT} "
        f"&& git -C /comfyui checkout --detach {COMFYUI_COMMIT} "
        "&& grep -vE '^(torch|torchvision|torchaudio)([<>=!~ ]|$)' /comfyui/requirements.txt > /tmp/comfy-reqs.txt "
        '&& uv pip install --python "$(which python)" -r /tmp/comfy-reqs.txt onnxruntime '
        "&& rm -f /tmp/comfy-reqs.txt",
        "mv /handler.py /handler_base.py "
        "&& grep -q -- '--disable-metadata' /start.sh "
        "&& sed -i 's/ --disable-metadata//g' /start.sh "
        "&& ! grep -q -- '--disable-metadata' /start.sh",
    )
    .add_local_file(str(FORK_DIR / "rp_handler.py"), "/handler.py", copy=True)
    .add_local_file(str(FORK_DIR / "runner_payload.py"), "/runner_payload.py", copy=True)
    .add_local_file(str(FORK_DIR / "comfy_models.py"), "/comfy_models.py", copy=True)
    .add_local_file(str(FORK_DIR / "cache_policy.py"), "/cache_policy.py", copy=True)
    .add_local_file(str(FORK_DIR / "cache_manifest.py"), "/cache_manifest.py", copy=True)
    .add_local_file(
        str(FORK_DIR / "model_evidence.py"),
        "/comfyui/custom_nodes/pixelvault_model_evidence/__init__.py",
        copy=True,
    )
    .add_local_file(
        str(FORK_DIR / "face_detailer.py"),
        "/comfyui/custom_nodes/pixelvault_face_detailer/__init__.py",
        copy=True,
    )
    .run_commands("cd /comfyui && timeout 300 python main.py --quick-test-for-ci --cpu")
)

# Modal Volume 没有硬配额（1 TiB 内免费）；fork 的 LRU 按这个数清缓存。
main_image = comfy_base_image.env({"RUNNER_VOLUME_QUOTA_BYTES": "300000000000"})
# Turbo（owner 11-02 换上）：8 步出图。基于同一套 ComfyUI v0.46.0 底座只下载 Turbo 实际使用的
# 3 份权重（省掉已淘汰原版 7.25 GB UNet，全部钉 HF revision + sha256），Worker 侧工作流见
# workers/execution/src/providers/runner/qwen-workflow-builder.ts。
QWEN_HF_REPO = "https://huggingface.co/Comfy-Org/Qwen-Image-2.1"
QWEN_TURBO_ASSETS = (
    (
        "aacf31a6d48e707f352ecba714cee0680da3479b",
        "diffusion_models/qwen_image_2.1_turbo_int8_convrot.safetensors",
        "8144a0182964aa8403ad6dbc011db837304167d235161b9aabaa8532e967314c",
    ),
    (
        "ace0edeb3791a594ddfa36ed5f41a178a394e921",
        "text_encoders/qwen3vl_8b_int8_convrot.safetensors",
        "8bfd0f6e12abf2d2d697ecc888e5e90b0d6741d6708f05799f53afa560452e8f",
    ),
    (
        "ace0edeb3791a594ddfa36ed5f41a178a394e921",
        "vae/qwen_image_2.1_vae_bf16.safetensors",
        "bb21f7473051e1ac368515dd3f2e15cd44d7a11748ee8823e1ddca3e4876b7c9",
    ),
)
QWEN_LICENSE_URL = (
    "https://raw.githubusercontent.com/QwenLM/Qwen-Image-2.1/"
    "fb7ae1d1f9611cd91524d03c53c5246b36ac8577/LICENSE"
)


def _fetch_qwen_turbo_assets():
    """Modal 构建层：下载 Qwen 2.1 Turbo 所需权重并校验 sha256（基础镜像不保证有 curl）。"""
    import hashlib
    from pathlib import Path
    import urllib.request

    root = Path("/comfyui/models")
    for revision, rel_path, expected_sha256 in QWEN_TURBO_ASSETS:
        target = root / rel_path
        target.parent.mkdir(parents=True, exist_ok=True)
        url = f"{QWEN_HF_REPO}/resolve/{revision}/{rel_path}"
        digest = hashlib.sha256()
        with urllib.request.urlopen(url, timeout=180) as response, target.open("wb") as out:
            while chunk := response.read(8 * 1024 * 1024):
                out.write(chunk)
                digest.update(chunk)
        if digest.hexdigest() != expected_sha256:
            raise ValueError(f"Qwen asset checksum mismatch ({rel_path}): {digest.hexdigest()}")
    with urllib.request.urlopen(QWEN_LICENSE_URL, timeout=60) as response:
        (root / "Qwen-Image-2.1-LICENSE.txt").write_bytes(response.read())


qwen_image = comfy_base_image.run_function(_fetch_qwen_turbo_assets)
web_image = modal.Image.debian_slim().pip_install("fastapi[standard]")

# PixAI Tagger v1.0（Apache-2.0）：认图出 Danbooru 标签，style 一类多为画师。权重 1.9 GB
# 构建时烤进镜像（钉 revision），冷启动不再下载。transformers 照模型卡 config 的 4.57.6。
TAGGER_REPO = "pixai-labs/pixai-tagger-v1.0"
TAGGER_REVISION = "9fe10addf9326e292da8a85a98ea74cd91b41771"
TAGGER_DIR = "/tagger"
# 每类最多回几个（已过模型卡推荐阈值，按分数从高到低）。
TAGGER_TOP = {
    "style": 8,
    "character": 6,
    "copyright": 4,
    "general": 40,
    "meta": 6,
    "rating": 1,
}
TAGGER_MAX_IMAGE_BYTES = 25 * 1024 * 1024


def _download_tagger():
    from huggingface_hub import snapshot_download

    snapshot_download(
        TAGGER_REPO,
        revision=TAGGER_REVISION,
        local_dir=TAGGER_DIR,
        allow_patterns=["*.json", "*.py", "*.safetensors"],
    )


# 跑 CPU（10-25 实测 4 核一张约 5 秒）：比 GPU 便宜一个数量级、冷启动不等卡；助手一步本来就几十秒。
tagger_image = (
    modal.Image.debian_slim(python_version="3.12")
    .pip_install(
        "torch==2.8.0",
        "torchvision==0.23.0",
        index_url="https://download.pytorch.org/whl/cpu",
    )
    .pip_install(
        "transformers==4.57.6",
        "timm==1.0.19",
        "pillow",
        "numpy",
        "httpx",
        "huggingface_hub",
    )
    .run_function(_download_tagger)
)


def _start_comfy():
    """start.sh 里起 ComfyUI 的那一句（⛔ 不跑 start.sh：它最后会进 RunPod 的作业循环）。

    fork 构建时已去掉 `--disable-metadata`，这里同样不带——保存节点要写加载证据。
    """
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
                break
        except Exception:
            if time.time() > deadline:
                raise RuntimeError("ComfyUI did not start within the timeout")
            time.sleep(0.5)
    sys.path.insert(0, "/")
    import handler  # fork 的 /handler.py（包着官方 /handler_base.py）

    return handler.handler


def _set_job_state(call_id: str | None, status: str, phase: str | None = None) -> None:
    if not call_id:
        return
    try:
        payload = {"status": status, "updatedAt": time.time()}
        if phase:
            payload["phase"] = phase
        job_states[call_id] = payload
    except Exception as error:
        print(f"[runner-modal] job state update skipped ({status}/{phase}): {error}", flush=True)


def _clear_job_state(call_id: str | None) -> None:
    if not call_id:
        return
    try:
        job_states.pop(call_id, None)
    except Exception:
        pass


def _run(fork_handler, job_input: dict) -> dict:
    call_id = modal.current_function_call_id()
    _set_job_state(call_id, "IN_PROGRESS", "starting")
    try:
        # 每次跑之前刷新网络卷：热容器也能立即看见别的容器刚缓存的底模 / 配件 / LoRA。
        volume.reload()
        return fork_handler(
            {"id": call_id, "input": job_input},
            progress_callback=lambda phase: _set_job_state(call_id, "IN_PROGRESS", phase),
        )
    except Exception as error:
        # web 容器没装 fork 的依赖（requests 等），反序列化不了原异常类型，会把原话吞掉；
        # 转成内置 RuntimeError 带回原话。
        raise RuntimeError(f"{type(error).__name__}: {error}") from None
    finally:
        # 新下的底模 / LoRA 要提交，别的容器下次启动或 reload 才看得见。
        try:
            volume.commit()
        finally:
            _clear_job_state(call_id)


common = dict(
    volumes={VOLUME_PATH: volume},
    secrets=[secret],
    timeout=600,  # 与 RunPod 端点的 Execution Timeout 一致
    enable_memory_snapshot=True,
    experimental_options={"enable_gpu_snapshot": True},
)


@app.cls(
    image=main_image,
    gpu=["L40S", "A100-40GB"],  # 按顺序回退，取代 RunPod 端点的 48G 回退档
    max_containers=2,
    scaledown_window=60,
    **common,
)
class MainRunner:
    @modal.enter(snap=True)
    def start(self):
        self.handler = _start_comfy()

    @modal.enter(snap=False)
    def after_restore(self):
        volume.reload()

    @modal.method()
    def run(self, job_input: dict) -> dict:
        return _run(self.handler, job_input)


@app.cls(
    image=qwen_image,
    gpu=["L40S", "A100-40GB"],
    max_containers=1,
    scaledown_window=10,
    **common,
)
class QwenRunner:
    @modal.enter(snap=True)
    def start(self):
        self.handler = _start_comfy()

    @modal.enter(snap=False)
    def after_restore(self):
        volume.reload()

    @modal.method()
    def run(self, job_input: dict) -> dict:
        return _run(self.handler, job_input)


@app.cls(
    image=tagger_image,
    cpu=8.0,
    memory=8192,
    max_containers=2,
    # 一轮对话里常连着认几张：留 2 分钟热着，之后关掉不花钱。
    scaledown_window=120,
    timeout=180,
)
class Tagger:
    @modal.enter()
    def load(self):
        import torch
        from transformers import pipeline

        self.pipe = pipeline(
            model=TAGGER_DIR,
            image_processor=TAGGER_DIR,
            trust_remote_code=True,
            device="cpu",
            dtype=torch.bfloat16,
        )

    @modal.method()
    def tag(self, image_url: str) -> dict:
        import io

        import httpx
        from PIL import Image

        with httpx.Client(
            follow_redirects=True,
            timeout=60,
            headers={"User-Agent": "pixelvault-runner/1.0"},
        ) as client:
            response = client.get(image_url)
            response.raise_for_status()
            data = response.content
        if len(data) > TAGGER_MAX_IMAGE_BYTES:
            raise RuntimeError("image is too large to tag")
        image = Image.open(io.BytesIO(data))
        image.load()
        results = self.pipe(image)["results"]
        return {
            category: [
                [name, round(float(score), 3)]
                for name, score in sorted(
                    results.get(category, {}).items(), key=lambda item: -item[1]
                )[:top]
            ]
            for category, top in TAGGER_TOP.items()
        }


# 清单里没有下载地址、在 RunPod 卷上是手工预置的那几个 SDXL 底模（其余 Anima /
# Z-Image / 放大模型都随作业带 HF 地址 + SHA 按需下）。文件名与 checkpoints.ts 一致。
SEED_CHECKPOINTS = {
    "waiIllustriousSDXL_v150.safetensors": 2167369,
    "animaPencilXL_v500.safetensors": 597138,
    "ponyDiffusionV6XL.safetensors": 290640,
    "sdXL_v10VAEFix.safetensors": 128078,
}


@app.function(
    image=web_image, volumes={VOLUME_PATH: volume}, secrets=[secret], timeout=3600
)
def seed_checkpoints() -> dict:
    """modal run workers/runner-modal/app.py::seed_checkpoints —— 只用 CPU，可重复跑。"""
    import hashlib

    import httpx

    # Civitai 前面是 Cloudflare，默认 UA 会被 403；下载会 302 到存储的预签名地址，
    # httpx 跨域重定向时会去掉 Authorization（urllib 不会，带着它会被存储回 400）。
    headers = {
        "Authorization": f"Bearer {os.environ['CIVITAI_KEY']}",
        "User-Agent": "pixelvault-runner/1.0",
    }
    target_dir = f"{VOLUME_PATH}/models/checkpoints"
    os.makedirs(target_dir, exist_ok=True)
    report = {}
    with httpx.Client(headers=headers, follow_redirects=True, timeout=1800) as client:
        for filename, version_id in SEED_CHECKPOINTS.items():
            dst = f"{target_dir}/{filename}"
            meta = client.get(
                f"https://civitai.com/api/v1/model-versions/{version_id}"
            ).raise_for_status().json()
            file = next(
                f
                for f in meta["files"]
                if f.get("primary") or len(meta["files"]) == 1
            )
            expected = file["hashes"]["SHA256"].lower()
            if not os.path.exists(dst):
                tmp = f"{dst}.part"
                with client.stream("GET", file["downloadUrl"]) as resp, open(
                    tmp, "wb"
                ) as out:
                    resp.raise_for_status()
                    for chunk in resp.iter_bytes(8 << 20):
                        out.write(chunk)
                os.replace(tmp, dst)
            digest = hashlib.sha256()
            with open(dst, "rb") as fh:
                while chunk := fh.read(8 << 20):
                    digest.update(chunk)
            ok = digest.hexdigest() == expected
            if not ok:
                os.remove(dst)
            report[filename] = {
                "bytes": os.path.getsize(dst) if ok else 0,
                "sha_ok": ok,
            }
            volume.commit()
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
        return {"ok": True}

    @web.post("/run")
    async def run(body: dict, authorization: str | None = Header(default=None)):
        check(authorization)
        job_input = body.get("input")
        if not isinstance(job_input, dict):
            raise HTTPException(status_code=400, detail="input must be an object")
        runner = QwenRunner() if body.get("target") == "qwen" else MainRunner()
        call = await runner.run.spawn.aio(job_input)
        # 故意不在 /run 写 IN_QUEUE：避免热容器先写 IN_PROGRESS 后被 /run 竞态覆盖。
        # /status 在 job_states 未命中且任务未完成时默认回报 IN_QUEUE。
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
        except Exception as error:  # 远端抛的错原样带回，Worker 按原话归类
            return {"status": "FAILED", "error": str(error)[:500]}
        return {"status": "COMPLETED", "output": output}

    @web.post("/tag")
    async def tag(body: dict, authorization: str | None = Header(default=None)):
        check(authorization)
        image_url = body.get("imageUrl")
        if not isinstance(image_url, str) or not image_url.startswith("https://"):
            raise HTTPException(status_code=400, detail="imageUrl must be an https URL")
        try:
            return await Tagger().tag.remote.aio(image_url)
        except Exception as error:  # 原话带回，Worker / app 照着说
            raise HTTPException(status_code=502, detail=str(error)[:300])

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

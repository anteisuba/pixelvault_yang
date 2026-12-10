"""
ANTEI Runner — worker-comfyui fork handler (runtime LoRA + checkpoint download).

设计：docs/references/domains/runner.md（v2 运行时 LoRA + v3 底模按需下载）。

官方 runpod/worker-comfyui:5.8.6-base 的 /start.sh 先后台起 ComfyUI，再跑
`python -u /handler.py`（handler 通过 127.0.0.1:8188 和 ComfyUI 通信）。本 fork
不改 start.sh／CMD：Dockerfile 把官方 /handler.py 挪成 /handler_base.py，再把本文件
放到 /handler.py。于是 start.sh 那句 `python -u /handler.py` 跑的是本 wrapper——它在把
job 交给官方 handler 之前：
- v2：把 input.loras_to_fetch 里每把 LoRA 从 **R2 预签名 URL** 拉到
  /runpod-volume/models/loras/（缺则下、有则跳＝缓存）。
- v3：把 input.checkpoint_to_fetch 的底模从 **Civitai** 直下到
  /runpod-volume/models/checkpoints/（同样缓存）。
- v6：把 allowlist 中的后处理放大模型从 **Hugging Face** 拉到
  /runpod-volume/models/upscale_models/，并在落盘前校验 SHA-256。
- v9：checkpoint_to_fetch / companions_to_fetch 带了来源公布的 `sha256` 就在落盘前核对，
  对不上删掉 `.part`、这次不出图（错误里写 `SHA-256 mismatch`，app 据此说清原因）；
  没带 = 来源没公布，照下，实际 SHA 由加载证据节点记进成图。
下载完成**不等于** ComfyUI 看得见：folder_paths 的文件清单缓存活在 ComfyUI 自己的进程里
（按目录 mtime 失效），而模型目录是网络卷，属性还有客户端缓存。2026-09-04 生产上首次使用
的 LoRA 就因此被 `value_not_in_list` 挡回，原样重点一次即成功。所以交给官方 handler 之前
先过 `wait_for_workflow_models`——按 ComfyUI 自己的 /object_info 视角验收每个权重。

安全：
- LoRA 只认 source == "r2"（app 生成的短时效预签名链）；checkpoint 只认 source ==
  "civitai" 且 URL host 属 civitai.com（防 SSRF）。
- 文件名必须是纯 basename（无路径分隔 / ..），防目录穿越。

⚠ 部署前须核对（见 README，随 worker-comfyui 版本可能变）：
- 官方 handler 现为 /handler.py 且 serverless.start 有 __main__ 卫（5.8.6 已确认）。
- 目录由 /comfyui/extra_model_paths.yaml 决定：base_path /runpod-volume →
  loras models/loras/ · checkpoints models/checkpoints/（5.8.6 已确认）。
- v3 底模直下需给端点配 CIVITAI_KEY secret（gated/限流兜底；公开底模无 token 也能下）。
"""

import base64
import errno
import hashlib
import importlib.util
import os
import time
from urllib.parse import urlparse

import requests
import runpod

from comfy_models import wait_for_workflow_models
from runner_payload import (
    attach_model_evidence,
    build_input_image_specs,
    extract_primary_image_payload,
    normalize_workflow_seeds,
    optional_sha256,
    parse_output_upload_spec,
    safe_basename,
)
from cache_policy import cache_inventory, ensure_cache_capacity, touch_cache_hit
from cache_manifest import append_download_event, write_volume_manifest

# ── 需按 base 镜像核对的常量 ──────────────────────────────────────
LORA_DIR = os.environ.get("RUNNER_LORA_DIR", "/runpod-volume/models/loras")
CHECKPOINT_DIR = os.environ.get(
    "RUNNER_CHECKPOINT_DIR", "/runpod-volume/models/checkpoints"
)
# v4：Anima 等 DiT 底模是 UNET-only，配 UNETLoader（ComfyUI 的 "diffusion_models"
# folder）。worker-comfyui 的 extra_model_paths.yaml 把 volume 的 `models/unet/` 经
# ComfyUI legacy 别名 `unet→diffusion_models` 并入该 folder——所以落 models/unet/，
# UNETLoader 才找得到（volume 上没映射 models/diffusion_models/）。
DIFFUSION_MODELS_DIR = os.environ.get(
    "RUNNER_DIFFUSION_MODELS_DIR", "/runpod-volume/models/unet"
)
UPSCALER_DIR = os.environ.get(
    "RUNNER_UPSCALER_DIR", "/runpod-volume/models/upscale_models"
)
DETECTOR_DIR = os.environ.get(
    "RUNNER_DETECTOR_DIR", "/runpod-volume/models/detectors"
)
# checkpoint_to_fetch.target_dir 允许值 → 落盘目录。白名单，防写到卷上任意目录。
CHECKPOINT_TARGET_DIRS = {
    "checkpoints": CHECKPOINT_DIR,
    "diffusion_models": DIFFUSION_MODELS_DIR,
}
DOWNLOAD_TIMEOUT_SECONDS = int(os.environ.get("RUNNER_LORA_DL_TIMEOUT", "600"))
# 底模大（6.5GB+），给足下载窗口。
CHECKPOINT_DL_TIMEOUT_SECONDS = int(os.environ.get("RUNNER_CKPT_DL_TIMEOUT", "1800"))
BASE_HANDLER_PATH = os.environ.get("RUNNER_BASE_HANDLER", "/handler_base.py")
# v7：参考图走 URL 后，唯一还需要的护栏是「别让一张异常巨图把 worker 撑爆」。
# 正常参考图是几 MB，64MB 远超任何真实用例，只用来兜住畸形输入。
INPUT_IMAGE_MAX_BYTES = 64 * 1024 * 1024
# 新下载的权重进入 ComfyUI 候选清单的等待窗口。等的是另一个进程的目录清单缓存 + 网络卷
# 属性缓存过期，秒级；给到 3 分钟是为了把冷启动（ComfyUI 还没起来）也一并覆盖。
COMFY_HOST = os.environ.get("COMFY_HOST", "127.0.0.1:8188")
MODEL_VISIBILITY_TIMEOUT_SECONDS = int(
    os.environ.get("RUNNER_MODEL_VISIBILITY_TIMEOUT", "180")
)
MODEL_VISIBILITY_POLL_SECONDS = float(
    os.environ.get("RUNNER_MODEL_VISIBILITY_POLL", "1")
)
OBJECT_INFO_TIMEOUT_SECONDS = 10
ALLOWED_LORA_SOURCES = frozenset({"r2", "civitai", "huggingface"})
LORA_MAX_BYTES = int(
    os.environ.get("RUNNER_LORA_MAX_BYTES", str(2 * 1024 * 1024 * 1024))
)
OUTPUT_UPLOAD_TIMEOUT_SECONDS = int(
    os.environ.get("RUNNER_OUTPUT_UPLOAD_TIMEOUT", "120")
)
LORA_BACKFILL_TIMEOUT_SECONDS = int(
    os.environ.get("RUNNER_LORA_BACKFILL_TIMEOUT", "300")
)
ALLOWED_CHECKPOINT_SOURCE = "civitai"
# v3：worker 发的是不带 token 的 civitai URL，fork 用自己的 secret 加鉴权。
CIVITAI_TOKEN = os.environ.get("CIVITAI_KEY") or os.environ.get("CIVITAI_API_TOKEN")
VOLUME_ROOT = os.environ.get("RUNNER_VOLUME_ROOT", "/runpod-volume")
CACHE_MANIFEST_PATH = os.environ.get(
    "RUNNER_CACHE_MANIFEST_PATH",
    os.path.join(VOLUME_ROOT, "pixelvault-cache-manifest.json"),
)
DOWNLOAD_HISTORY_PATH = os.environ.get(
    "RUNNER_DOWNLOAD_HISTORY_PATH",
    os.path.join(VOLUME_ROOT, "pixelvault-download-history.jsonl"),
)

# 载入官方 handler 模块。因其 serverless.start 有 __main__ 卫，import 不会用官方
# handler 抢先 start —— 由本 wrapper 统一 start（见文件末）。容器里存在
# /handler_base.py 时启动即加载；本地单测按需替换 base_handler。
def _load_base_handler():
    spec = importlib.util.spec_from_file_location("handler_base", BASE_HANDLER_PATH)
    if spec is None or spec.loader is None:
        raise RuntimeError(
            f"Cannot load base worker-comfyui handler at {BASE_HANDLER_PATH!r}"
        )
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod.handler


base_handler = _load_base_handler() if os.path.exists(BASE_HANDLER_PATH) else None


def _is_civitai_url(url: str) -> bool:
    try:
        host = (urlparse(url).hostname or "").lower()
    except ValueError:
        return False
    return host == "civitai.com" or host.endswith(".civitai.com")


def _is_huggingface_url(url: str) -> bool:
    try:
        host = (urlparse(url).hostname or "").lower()
    except ValueError:
        return False
    return host == "huggingface.co" or host.endswith(".huggingface.co")


# v4：Anima DiT 的共享配件（文本编码器/VAE）+ 默认底模落盘目录白名单。source 限
# 'huggingface'（公开、无需鉴权），host 白名单防 SSRF。
COMPANION_TARGET_DIRS = {
    "unet": DIFFUSION_MODELS_DIR,
    "clip": os.environ.get("RUNNER_CLIP_DIR", "/runpod-volume/models/clip"),
    "vae": os.environ.get("RUNNER_VAE_DIR", "/runpod-volume/models/vae"),
}
ALLOWED_COMPANION_SOURCE = "huggingface"
ALLOWED_UPSCALER_SOURCE = "huggingface"
UPSCALER_SHA256_ALLOWLIST = {
    "4x-AnimeSharp.pth": "e7a7de2dafd7331c1992862bbbcd9e9712a9f9f8e6303f0aaa59b4341d359bab",
}
ALLOWED_DETECTOR_SOURCE = "huggingface"
DETECTOR_SHA256_ALLOWLIST = {
    "anime_face_detect_v1.4_s.onnx": "403b5bc93b6ff789b7d183418df4a1364049bac00c24acd927604a7ff6891483",
    "face_detection_yunet_2023mar.onnx": "8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4",
}


def _record_cache_event(action, kind, source, path, size_bytes=None):
    try:
        append_download_event(
            DOWNLOAD_HISTORY_PATH,
            action=action,
            kind=kind,
            source=source,
            filename=os.path.basename(path),
            target_path=os.path.relpath(path, VOLUME_ROOT),
            size_bytes=size_bytes,
        )
    except Exception as error:
        print(
            f"[runner-fork] cache history write failed: {error}",
            flush=True,
        )


def _persist_cache_manifest(inventory):
    try:
        manifest = write_volume_manifest(
            CACHE_MANIFEST_PATH,
            VOLUME_ROOT,
            inventory,
            DOWNLOAD_HISTORY_PATH,
        )
        print(
            f"[runner-fork] persisted cache manifest: {manifest['fileCount']} files",
            flush=True,
        )
    except Exception as error:
        print(
            f"[runner-fork] cache manifest write failed: {error}",
            flush=True,
        )


def _read_error_excerpt(resp, limit: int = 300) -> str:
    try:
        chunk = next(resp.iter_content(chunk_size=1024), b"")
    except Exception:
        return ""
    if isinstance(chunk, bytes):
        return chunk.decode("utf-8", errors="replace").strip()[:limit]
    return str(chunk).strip()[:limit]


def _civitai_download_headers() -> dict:
    # Civitai 前面是 Cloudflare，默认 python-requests UA 会被 403；无论有没有 token 都带 UA。
    headers = {"User-Agent": "pixelvault-runner/1.0"}
    if CIVITAI_TOKEN:
        headers["Authorization"] = f"Bearer {CIVITAI_TOKEN}"
    return headers


def _download_to(
    url: str,
    dest: str,
    timeout: int = DOWNLOAD_TIMEOUT_SECONDS,
    headers=None,
    protected_paths=(),
    expected_sha256=None,
    max_bytes=None,
) -> list:
    tmp = dest + ".part"
    try:
        with requests.get(
            url, stream=True, timeout=timeout, headers=headers
        ) as resp:
            if resp.status_code >= 400:
                excerpt = _read_error_excerpt(resp)
                detail = f": {excerpt}" if excerpt else ""
                raise RuntimeError(
                    f"HTTP {resp.status_code} downloading {os.path.basename(dest)!r} from {url}{detail}"
                )
            resp.raise_for_status()
            incoming_bytes = int(resp.headers.get("content-length") or 0)
            if max_bytes is not None and incoming_bytes > max_bytes:
                raise ValueError(
                    f"Remote file {os.path.basename(dest)!r} exceeds maximum size of {max_bytes} bytes "
                    f"(declared {incoming_bytes})."
                )
            evicted = ensure_cache_capacity(
                dest,
                incoming_bytes,
                LORA_DIR,
                CHECKPOINT_DIR,
                DIFFUSION_MODELS_DIR,
                protected_paths=protected_paths,
                volume_root=VOLUME_ROOT,
            )
            for path in evicted:
                print(f"[runner-fork] evicted LRU cache file {path}", flush=True)
                _record_cache_event(
                    action="evicted",
                    kind="cache",
                    source="runner",
                    path=path,
                )
            written = 0
            try:
                with open(tmp, "wb") as fh:
                    for chunk in resp.iter_content(chunk_size=1024 * 1024):
                        if chunk:
                            written += len(chunk)
                            if max_bytes is not None and written > max_bytes:
                                raise ValueError(
                                    f"Remote file {os.path.basename(dest)!r} exceeds maximum size of {max_bytes} bytes."
                                )
                            fh.write(chunk)
            except OSError as error:
                # 卷配额写满（EDQUOT）或盘满：说成「存储满」，app 据此归类，别让它落到
                # 「quota exceeded」→ 服务商余额不足那条通用规则上（2026-09-27 生产实见）。
                if error.errno in (errno.EDQUOT, errno.ENOSPC):
                    raise RuntimeError(
                        "Runner volume has insufficient free space "
                        f"(disk quota exceeded while writing {os.path.basename(dest)!r})"
                    ) from error
                raise
        if expected_sha256:
            _verify_sha256(tmp, expected_sha256)
        os.replace(tmp, dest)
        return evicted
    finally:
        if os.path.exists(tmp):
            os.remove(tmp)


def _verify_sha256(path: str, expected_sha256: str) -> None:
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    actual = digest.hexdigest()
    if actual.lower() != expected_sha256.lower():
        raise ValueError(
            f"SHA-256 mismatch for {os.path.basename(path).removesuffix('.part')!r}: "
            f"expected {expected_sha256.lower()}, got {actual}"
        )


def ensure_checkpoint(spec, protected_paths=()) -> None:
    """v3：把源图配方的精确底模从 Civitai 直下到 models/checkpoints/（缺则下、有则跳）。"""
    if not spec:
        return
    source = spec.get("source")
    if source != ALLOWED_CHECKPOINT_SOURCE:
        raise ValueError(f"Refusing checkpoint from disallowed source: {source!r}")
    filename = safe_basename(spec.get("filename", ""))
    url = spec.get("url")
    if not url:
        raise ValueError(f"Missing download url for checkpoint {filename!r}")
    if not _is_civitai_url(url):
        raise ValueError(
            f"Refusing checkpoint from non-civitai url (SSRF blocked): {url!r}"
        )
    expected_sha256 = optional_sha256(spec.get("sha256"), f"checkpoint {filename!r}")
    # v4：按 target_dir 白名单选落盘目录（缺省 checkpoints/；Anima DiT→diffusion_models/）。
    target_dir_key = spec.get("target_dir") or "checkpoints"
    target_dir = CHECKPOINT_TARGET_DIRS.get(target_dir_key)
    if target_dir is None:
        raise ValueError(f"Refusing checkpoint with unknown target_dir: {target_dir_key!r}")
    os.makedirs(target_dir, exist_ok=True)
    dest = os.path.join(target_dir, filename)
    if os.path.exists(dest):
        touch_cache_hit(dest)
        return  # 缓存命中：Volume 上已有，跳过下载
    headers = _civitai_download_headers()
    print(f"[runner-fork] downloading checkpoint {filename} …", flush=True)
    _download_to(
        url,
        dest,
        timeout=CHECKPOINT_DL_TIMEOUT_SECONDS,
        headers=headers,
        protected_paths=protected_paths,
        expected_sha256=expected_sha256,
    )
    _record_cache_event(
        action="downloaded",
        kind="checkpoint",
        source=source,
        path=dest,
        size_bytes=os.path.getsize(dest),
    )
    print(f"[runner-fork] cached checkpoint {filename}", flush=True)


def ensure_companions(companions_to_fetch, protected_paths=()) -> None:
    """v4：把 DiT 的共享配件（文本编码器/VAE）+ 固定底模从 HuggingFace 拉到对应目录
    （缺则下、有则跳＝一次入卷永久缓存）。公开文件无需鉴权；v9 起 app 钉 HF 版本并带 sha256。"""
    if not companions_to_fetch:
        return
    for spec in companions_to_fetch:
        source = spec.get("source")
        if source != ALLOWED_COMPANION_SOURCE:
            raise ValueError(f"Refusing companion from disallowed source: {source!r}")
        filename = safe_basename(spec.get("filename", ""))
        url = spec.get("url")
        if not url:
            raise ValueError(f"Missing download url for companion {filename!r}")
        if not _is_huggingface_url(url):
            raise ValueError(
                f"Refusing companion from non-huggingface url (SSRF blocked): {url!r}"
            )
        expected_sha256 = optional_sha256(
            spec.get("sha256"), f"companion {filename!r}"
        )
        dir_key = spec.get("target_dir")
        target_dir = COMPANION_TARGET_DIRS.get(dir_key)
        if target_dir is None:
            raise ValueError(f"Refusing companion with unknown target_dir: {dir_key!r}")
        os.makedirs(target_dir, exist_ok=True)
        dest = os.path.join(target_dir, filename)
        if os.path.exists(dest):
            touch_cache_hit(dest)
            continue  # 缓存命中
        print(f"[runner-fork] downloading companion {filename} → {dir_key} …", flush=True)
        _download_to(
            url,
            dest,
            timeout=CHECKPOINT_DL_TIMEOUT_SECONDS,
            protected_paths=protected_paths,
            expected_sha256=expected_sha256,
        )
        _record_cache_event(
            action="downloaded",
            kind=dir_key,
            source=source,
            path=dest,
            size_bytes=os.path.getsize(dest),
        )
        print(f"[runner-fork] cached companion {filename}", flush=True)


def _backfill_lora_to_r2(dest: str, put_url: str) -> None:
    """Best-effort R2 cache backfill after Modal fetches an uncached public LoRA."""
    if not isinstance(put_url, str) or not put_url.lower().startswith("https://"):
        return
    try:
        with open(dest, "rb") as fh:
            resp = requests.put(
                put_url,
                data=fh,
                headers={
                    "Content-Type": "application/octet-stream",
                    "If-None-Match": "*",
                },
                timeout=LORA_BACKFILL_TIMEOUT_SECONDS,
            )
        if resp.status_code in (200, 201, 204):
            print(
                f"[runner-fork] backfilled LoRA {os.path.basename(dest)} to R2 cache",
                flush=True,
            )
        elif resp.status_code == 412:
            print(
                f"[runner-fork] LoRA {os.path.basename(dest)} already present in R2 cache",
                flush=True,
            )
        else:
            print(
                f"[runner-fork] R2 backfill skipped ({resp.status_code}) for {os.path.basename(dest)}",
                flush=True,
            )
    except Exception as error:
        print(
            f"[runner-fork] R2 backfill failed for {os.path.basename(dest)}: {error}",
            flush=True,
        )


def ensure_loras(loras_to_fetch, protected_paths=()) -> None:
    if not loras_to_fetch:
        return
    os.makedirs(LORA_DIR, exist_ok=True)
    for spec in loras_to_fetch:
        source = spec.get("source")
        if source not in ALLOWED_LORA_SOURCES:
            raise ValueError(f"Refusing LoRA from disallowed source: {source!r}")
        filename = safe_basename(spec.get("filename", ""))
        url = spec.get("url")
        if not url:
            raise ValueError(f"Missing download url for LoRA {filename!r}")
        if source == "civitai" and not _is_civitai_url(url):
            raise ValueError(
                f"Refusing LoRA from non-civitai url (SSRF blocked): {url!r}"
            )
        if source == "huggingface" and not _is_huggingface_url(url):
            raise ValueError(
                f"Refusing LoRA from non-huggingface url (SSRF blocked): {url!r}"
            )
        if source == "r2" and not str(url).lower().startswith("https://"):
            raise ValueError(f"LoRA url must be https: {filename!r}")
        expected_sha256 = optional_sha256(spec.get("sha256"), f"LoRA {filename!r}")
        dest = os.path.join(LORA_DIR, filename)
        if os.path.exists(dest):
            touch_cache_hit(dest)
            continue  # 缓存命中：Volume 上已有，跳过下载
        headers = _civitai_download_headers() if source == "civitai" else None
        print(f"[runner-fork] downloading LoRA {filename} ({source}) …", flush=True)
        _download_to(
            url,
            dest,
            headers=headers,
            protected_paths=protected_paths,
            expected_sha256=expected_sha256,
            max_bytes=LORA_MAX_BYTES,
        )
        _record_cache_event(
            action="downloaded",
            kind="lora",
            source=source,
            path=dest,
            size_bytes=os.path.getsize(dest),
        )
        print(f"[runner-fork] cached LoRA {filename}", flush=True)
        r2_put_url = spec.get("r2_cache_put_url")
        if r2_put_url and source in ("civitai", "huggingface"):
            _backfill_lora_to_r2(dest, r2_put_url)


def ensure_upscaler(spec, protected_paths=()) -> None:
    """Cache one hash-pinned, allowlisted ComfyUI upscale model."""
    if not spec:
        return
    source = spec.get("source")
    if source != ALLOWED_UPSCALER_SOURCE:
        raise ValueError(f"Refusing upscaler from disallowed source: {source!r}")
    filename = safe_basename(spec.get("filename", ""))
    expected_sha256 = UPSCALER_SHA256_ALLOWLIST.get(filename)
    if expected_sha256 is None:
        raise ValueError(f"Refusing unknown upscaler: {filename!r}")
    requested_sha256 = (spec.get("sha256") or "").lower()
    if requested_sha256 != expected_sha256:
        raise ValueError(f"Refusing upscaler with unexpected digest: {filename!r}")
    url = spec.get("url")
    if not url:
        raise ValueError(f"Missing download url for upscaler {filename!r}")
    if not _is_huggingface_url(url):
        raise ValueError(
            f"Refusing upscaler from non-huggingface url (SSRF blocked): {url!r}"
        )

    os.makedirs(UPSCALER_DIR, exist_ok=True)
    dest = os.path.join(UPSCALER_DIR, filename)
    if os.path.exists(dest):
        _verify_sha256(dest, expected_sha256)
        touch_cache_hit(dest)
        return

    print(f"[runner-fork] downloading upscaler {filename} …", flush=True)
    _download_to(
        url,
        dest,
        protected_paths=protected_paths,
        expected_sha256=expected_sha256,
    )
    _record_cache_event(
        action="downloaded",
        kind="upscale_models",
        source=source,
        path=dest,
        size_bytes=os.path.getsize(dest),
    )
    print(f"[runner-fork] cached upscaler {filename}", flush=True)


def ensure_detectors(detectors_to_fetch, protected_paths=()) -> None:
    """Cache hash-pinned, allowlisted MIT ONNX face detector models into models/detectors/."""
    if not detectors_to_fetch:
        return
    os.makedirs(DETECTOR_DIR, exist_ok=True)
    for spec in detectors_to_fetch:
        source = spec.get("source")
        if source != ALLOWED_DETECTOR_SOURCE:
            raise ValueError(f"Refusing detector from disallowed source: {source!r}")
        filename = safe_basename(spec.get("filename", ""))
        expected_sha256 = DETECTOR_SHA256_ALLOWLIST.get(filename)
        if expected_sha256 is None:
            raise ValueError(f"Refusing unknown detector: {filename!r}")
        requested_sha256 = (spec.get("sha256") or "").lower()
        if requested_sha256 != expected_sha256:
            raise ValueError(f"Refusing detector with unexpected digest: {filename!r}")
        url = spec.get("url")
        if not url:
            raise ValueError(f"Missing download url for detector {filename!r}")
        if not _is_huggingface_url(url):
            raise ValueError(
                f"Refusing detector from non-huggingface url (SSRF blocked): {url!r}"
            )
        dest = os.path.join(DETECTOR_DIR, filename)
        if os.path.exists(dest):
            _verify_sha256(dest, expected_sha256)
            touch_cache_hit(dest)
            continue
        print(f"[runner-fork] downloading detector {filename} …", flush=True)
        _download_to(
            url,
            dest,
            protected_paths=protected_paths,
            expected_sha256=expected_sha256,
        )
        _record_cache_event(
            action="downloaded",
            kind="detectors",
            source=source,
            path=dest,
            size_bytes=os.path.getsize(dest),
        )
        print(f"[runner-fork] cached detector {filename}", flush=True)


def ensure_input_images(images_to_fetch) -> list:
    """Fetch `input.images_to_fetch` into official-handler `input.images` entries.

    官方 handler 的契约是 base64（upload_images() 解码后 POST 到 ComfyUI 的
    /upload/image），所以这里仍然要 base64——区别在于**编码发生在 GPU worker**：
    内存以 GB 计、base64 是 C 实现，一张几 MB 的图零压力。旧路径把这一步放在
    128MB 的 Cloudflare Worker 里，那才是它撑不住的原因。

    不落盘：参考图是一次性的，写进 Volume 只会去和模型文件抢 LRU 缓存名额。
    """
    specs = build_input_image_specs(images_to_fetch)
    if not specs:
        return []

    images = []
    for name, url in specs:
        print(f"[runner-fork] downloading input image {name} …", flush=True)
        chunks = []
        total = 0
        with requests.get(
            url, stream=True, timeout=DOWNLOAD_TIMEOUT_SECONDS
        ) as resp:
            resp.raise_for_status()
            for chunk in resp.iter_content(chunk_size=1024 * 1024):
                if not chunk:
                    continue
                total += len(chunk)
                if total > INPUT_IMAGE_MAX_BYTES:
                    raise ValueError(
                        f"Input image {name!r} exceeds {INPUT_IMAGE_MAX_BYTES} bytes"
                    )
                chunks.append(chunk)
        images.append(
            {
                "name": name,
                "image": base64.b64encode(b"".join(chunks)).decode("ascii"),
            }
        )
        print(
            f"[runner-fork] fetched input image {name} ({total} bytes)",
            flush=True,
        )
    return images


def fetch_object_info(class_type: str) -> dict:
    """ComfyUI 对某个节点当前的输入规格——combo 候选清单即它这一刻看到的模型文件。"""
    response = requests.get(
        f"http://{COMFY_HOST}/object_info/{class_type}",
        timeout=OBJECT_INFO_TIMEOUT_SECONDS,
    )
    response.raise_for_status()
    return response.json()


def await_model_visibility(workflow) -> None:
    """提交前确认 workflow 引用的每个权重都已进 ComfyUI 的候选清单。

    ⛔ 别把这步去掉换成「下完就提交」：下载与 ComfyUI 的清单缓存分属两个进程，那正是
    首次使用的 LoRA 必失败一次的原因（2026-09-04）。
    """
    requirements = wait_for_workflow_models(
        workflow,
        fetch_object_info,
        timeout_seconds=MODEL_VISIBILITY_TIMEOUT_SECONDS,
        poll_interval_seconds=MODEL_VISIBILITY_POLL_SECONDS,
        sleep=time.sleep,
        monotonic=time.monotonic,
    )
    print(
        f"[runner-fork] ComfyUI lists all {len(requirements)} workflow model file(s)",
        flush=True,
    )


def _emit_progress(progress_callback, phase: str) -> None:
    if progress_callback is None:
        return
    try:
        progress_callback(phase)
    except Exception as error:
        print(f"[runner-fork] progress callback failed ({phase}): {error}", flush=True)


def _upload_output_to_r2(output, workflow, upload_spec):
    """PUT rendered image bytes directly to R2 and return lightweight metadata JSON."""
    if not isinstance(output, dict) or output.get("error"):
        return output
    extracted = extract_primary_image_payload(output, workflow)
    if extracted is None:
        return output
    headers = {
        "Content-Type": upload_spec["content_type"],
        "If-None-Match": "*",
    }
    if upload_spec.get("cache_control"):
        headers["Cache-Control"] = upload_spec["cache_control"]
    resp = requests.put(
        upload_spec["url"],
        data=extracted["raw"],
        headers=headers,
        timeout=OUTPUT_UPLOAD_TIMEOUT_SECONDS,
    )
    if resp.status_code != 412:
        resp.raise_for_status()
    result = {
        "uploaded": True,
        "width": extracted["width"],
        "height": extracted["height"],
        "sizeBytes": len(extracted["raw"]),
        "contentType": upload_spec["content_type"],
    }
    if extracted["runnerExecution"] is not None:
        result["runnerExecution"] = extracted["runnerExecution"]
    print(
        f"[runner-fork] uploaded output directly to R2 ({result['sizeBytes']} bytes, {result['width']}x{result['height']})",
        flush=True,
    )
    return result


def handler(job, progress_callback=None):
    inp = (job or {}).get("input", {}) or {}
    output_upload = parse_output_upload_spec(inp.get("output_upload"))
    os.makedirs(LORA_DIR, exist_ok=True)
    os.makedirs(CHECKPOINT_DIR, exist_ok=True)
    protected_paths = set()
    for spec in inp.get("loras_to_fetch") or []:
        protected_paths.add(
            os.path.join(LORA_DIR, safe_basename(spec.get("filename", "")))
        )
    checkpoint_spec = inp.get("checkpoint_to_fetch")
    if checkpoint_spec:
        checkpoint_dir = CHECKPOINT_TARGET_DIRS.get(
            checkpoint_spec.get("target_dir") or "checkpoints", CHECKPOINT_DIR
        )
        protected_paths.add(
            os.path.join(
                checkpoint_dir,
                safe_basename(checkpoint_spec.get("filename", "")),
            )
        )
    upscaler_spec = inp.get("upscaler_to_fetch")
    if upscaler_spec:
        protected_paths.add(
            os.path.join(
                UPSCALER_DIR,
                safe_basename(upscaler_spec.get("filename", "")),
            )
        )
    for spec in inp.get("detectors_to_fetch") or []:
        protected_paths.add(
            os.path.join(
                DETECTOR_DIR,
                safe_basename(spec.get("filename", "")),
            )
        )
    print(
        f"[runner-fork] cache inventory before job: {cache_inventory(LORA_DIR, CHECKPOINT_DIR, DIFFUSION_MODELS_DIR)}",
        flush=True,
    )
    # 底模先于 LoRA：checkpoint 就位后 LoRA 才有意义。v4：DiT 的共享配件（编码器/VAE/
    # 默认底模）也先备好，UNETLoader/CLIPLoader/VAELoader 才找得到。
    _emit_progress(progress_callback, "downloading_models")
    try:
        ensure_checkpoint(inp.get("checkpoint_to_fetch"), protected_paths)
        ensure_companions(inp.get("companions_to_fetch"), protected_paths)
        ensure_upscaler(inp.get("upscaler_to_fetch"), protected_paths)
        ensure_detectors(inp.get("detectors_to_fetch"), protected_paths)
        ensure_loras(inp.get("loras_to_fetch"), protected_paths)
    except Exception:
        _persist_cache_manifest(
            cache_inventory(LORA_DIR, CHECKPOINT_DIR, DIFFUSION_MODELS_DIR)
        )
        raise
    # 参考图在模型就位之后拉：它不进 Volume、不参与 LRU，失败也不该污染 cache manifest。
    fetched_images = ensure_input_images(inp.get("images_to_fetch"))
    if fetched_images:
        inp.setdefault("images", []).extend(fetched_images)
    normalize_workflow_seeds(job)
    _emit_progress(progress_callback, "waiting_for_models")
    await_model_visibility(inp.get("workflow"))
    inventory = cache_inventory(LORA_DIR, CHECKPOINT_DIR, DIFFUSION_MODELS_DIR)
    print(f"[runner-fork] cache inventory after job: {inventory}", flush=True)
    _persist_cache_manifest(inventory)
    _emit_progress(progress_callback, "generating")
    run_base = base_handler if base_handler is not None else _load_base_handler()
    raw_output = run_base(job)
    if output_upload is not None:
        _emit_progress(progress_callback, "uploading_output")
        return _upload_output_to_r2(raw_output, inp.get("workflow"), output_upload)
    return attach_model_evidence(raw_output, inp.get("workflow"))


if __name__ == "__main__":
    print(
        "[runner-fork] starting wrapped handler (runtime LoRA + checkpoint download) …",
        flush=True,
    )
    runpod.serverless.start({"handler": handler})

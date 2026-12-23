"""Native ComfyUI HTTP + WebSocket execution handler for MiniMax H3 Runner.

Unlike the image runner (which wraps RunPod's image-only /handler_base.py), H3
produces MP4 video + poster JPEG + Pass 1 / Pass 2 AV latent safetensors and
consumes streaming multi-modal inputs (images, audio, video, parent latents).
Talking directly to ComfyUI's /prompt, /ws, and /history APIs keeps this module
self-contained, testable, and decoupled from the live image runner.
"""

from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
import shutil
import time
from typing import Any, Callable
from urllib.parse import urlparse
import uuid

import requests

from .workflow_builder import (
    BuiltH3Workflow,
    BuiltPH3Workflow,
    BuiltRefModExtractWorkflow,
    build_h3_workflow,
    build_ph3_image_workflow,
    build_refmod_extract_workflow,
)

COMFY_HOST = os.environ.get("COMFY_HOST", "127.0.0.1:8188")
COMFY_INPUT_DIR = os.environ.get("RUNNER_COMFY_INPUT_DIR", "/comfyui/input")
COMFY_OUTPUT_DIR = os.environ.get("RUNNER_COMFY_OUTPUT_DIR", "/comfyui/output")
VOLUME_ROOT = os.environ.get("RUNNER_VOLUME_ROOT", "/runpod-volume")
LORA_DIR = os.environ.get("RUNNER_LORA_DIR", "/runpod-volume/models/loras")
CIVITAI_TOKEN = os.environ.get("CIVITAI_KEY") or os.environ.get("CIVITAI_API_TOKEN")

INPUT_FILE_MAX_BYTES = int(os.environ.get("RUNNER_H3_INPUT_MAX_BYTES", str(512 * 1024 * 1024)))
LORA_MAX_BYTES = int(os.environ.get("RUNNER_LORA_MAX_BYTES", str(2 * 1024 * 1024 * 1024)))
DOWNLOAD_TIMEOUT_SECONDS = int(os.environ.get("RUNNER_H3_DL_TIMEOUT", "600"))
UPLOAD_TIMEOUT_SECONDS = int(os.environ.get("RUNNER_H3_UPLOAD_TIMEOUT", "300"))
MODEL_VISIBILITY_TIMEOUT_SECONDS = int(os.environ.get("RUNNER_MODEL_VISIBILITY_TIMEOUT", "180"))
MODEL_VISIBILITY_POLL_SECONDS = float(os.environ.get("RUNNER_MODEL_VISIBILITY_POLL", "1"))
EXECUTION_POLL_TIMEOUT_SECONDS = int(os.environ.get("RUNNER_H3_EXEC_TIMEOUT", "840"))

ALLOWED_LORA_SOURCES = frozenset({"r2", "civitai", "huggingface"})
ALLOWED_UPLOAD_ROLES = frozenset({"video", "poster", "pass1_latent", "pass2_latent"})


def safe_basename(name: str) -> str:
    if not isinstance(name, str):
        raise ValueError("Filename must be a string")
    cleaned = name.strip()
    if (
        not cleaned
        or "/" in cleaned
        or "\\" in cleaned
        or ".." in cleaned
        or cleaned in (".", "..")
        or os.path.isabs(cleaned)
    ):
        raise ValueError(f"Unsafe filename rejected: {name!r}")
    return cleaned


def safe_relative_subpath(rel: str) -> Path:
    if not isinstance(rel, str) or not rel.strip():
        raise ValueError("Relative path must be a non-empty string")
    raw = rel.strip().replace("\\", "/")
    if raw.startswith("/") or ":" in raw:
        raise ValueError(f"Absolute path rejected: {rel!r}")
    parts = [p for p in raw.split("/") if p]
    if not parts or any(p in (".", "..") for p in parts):
        raise ValueError(f"Path traversal rejected: {rel!r}")
    return Path(*parts)


def _is_https_url(url: str) -> bool:
    try:
        parsed = urlparse(url)
    except ValueError:
        return False
    return parsed.scheme.lower() == "https" and bool(parsed.hostname)


def _is_civitai_url(url: str) -> bool:
    try:
        host = (urlparse(url).hostname or "").lower()
    except ValueError:
        return False
    return _is_https_url(url) and (host == "civitai.com" or host.endswith(".civitai.com"))


def _is_huggingface_url(url: str) -> bool:
    try:
        host = (urlparse(url).hostname or "").lower()
    except ValueError:
        return False
    return _is_https_url(url) and (host == "huggingface.co" or host.endswith(".huggingface.co"))


def _verify_sha256(path: Path, expected_sha256: str) -> None:
    digest = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(4 * 1024 * 1024), b""):
            digest.update(chunk)
    actual = digest.hexdigest().lower()
    if actual != expected_sha256.lower():
        raise ValueError(
            f"SHA-256 mismatch for {path.name!r}: expected {expected_sha256.lower()}, got {actual}"
        )


def _stream_download(
    url: str,
    dest: Path,
    *,
    max_bytes: int,
    timeout: int = DOWNLOAD_TIMEOUT_SECONDS,
    headers: dict[str, str] | None = None,
    expected_sha256: str | None = None,
    http_get=requests.get,
) -> int:
    if not _is_https_url(url):
        raise ValueError(f"Refusing non-HTTPS download URL: {url!r}")
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_name(dest.name + ".part")
    written = 0
    try:
        with http_get(url, stream=True, timeout=timeout, headers=headers) as resp:
            resp.raise_for_status()
            declared = int(resp.headers.get("content-length") or 0)
            if declared > max_bytes:
                raise ValueError(
                    f"Remote file {dest.name!r} exceeds limit {max_bytes} bytes (declared {declared})"
                )
            with tmp.open("wb") as fh:
                for chunk in resp.iter_content(chunk_size=1024 * 1024):
                    if not chunk:
                        continue
                    written += len(chunk)
                    if written > max_bytes:
                        raise ValueError(
                            f"Remote file {dest.name!r} exceeded limit {max_bytes} bytes"
                        )
                    fh.write(chunk)
        if expected_sha256:
            _verify_sha256(tmp, expected_sha256)
        os.replace(tmp, dest)
        return written
    finally:
        if tmp.exists():
            tmp.unlink(missing_ok=True)


def ensure_h3_loras(
    loras_to_fetch: list[dict[str, Any]] | None,
    *,
    lora_dir: Path | None = None,
    http_get=requests.get,
) -> None:
    if not loras_to_fetch:
        return
    target_dir = lora_dir or Path(LORA_DIR)
    target_dir.mkdir(parents=True, exist_ok=True)
    for spec in loras_to_fetch:
        source = spec.get("source")
        if source not in ALLOWED_LORA_SOURCES:
            raise ValueError(f"Refusing LoRA from disallowed source: {source!r}")
        filename = safe_basename(spec.get("filename", ""))
        url = str(spec.get("url") or "")
        if source == "civitai" and not _is_civitai_url(url):
            raise ValueError(f"Refusing non-Civitai LoRA URL: {url!r}")
        if source == "huggingface" and not _is_huggingface_url(url):
            raise ValueError(f"Refusing non-HuggingFace LoRA URL: {url!r}")
        if source == "r2" and not _is_https_url(url):
            raise ValueError(f"Refusing non-HTTPS R2 LoRA URL: {url!r}")
        sha256 = spec.get("sha256")
        if sha256 is not None:
            sha256 = str(sha256).strip().lower()
            if len(sha256) != 64 or any(c not in "0123456789abcdef" for c in sha256):
                raise ValueError(f"Invalid SHA-256 for LoRA {filename!r}")
        dest = target_dir / filename
        if dest.exists():
            continue
        headers = None
        if source == "civitai" and CIVITAI_TOKEN:
            headers = {
                "Authorization": f"Bearer {CIVITAI_TOKEN}",
                "User-Agent": "pixelvault-h3-runner/1.0",
            }
        _stream_download(
            url,
            dest,
            max_bytes=LORA_MAX_BYTES,
            headers=headers,
            expected_sha256=sha256,
            http_get=http_get,
        )


def stage_input_files(
    job_prefix: str,
    *,
    input_files_to_fetch: list[dict[str, Any]] | None = None,
    volume_input_files: list[dict[str, Any]] | None = None,
    comfy_input_dir: Path | None = None,
    volume_root: Path | None = None,
    http_get=requests.get,
) -> tuple[dict[str, str], list[Path]]:
    """Stage remote HTTPS or volume-local input files into ComfyUI's input dir.

    Returns (logical_name -> staged_basename, list_of_staged_paths_for_cleanup).
    """
    in_dir = comfy_input_dir or Path(COMFY_INPUT_DIR)
    vol_root = volume_root or Path(VOLUME_ROOT)
    in_dir.mkdir(parents=True, exist_ok=True)

    staged_map: dict[str, str] = {}
    staged_paths: list[Path] = []

    for item in input_files_to_fetch or []:
        logical = safe_basename(str(item.get("filename") or ""))
        url = str(item.get("url") or "")
        max_bytes = int(item.get("max_bytes") or INPUT_FILE_MAX_BYTES)
        staged_name = f"{job_prefix}_{logical}"
        dest = in_dir / staged_name
        _stream_download(url, dest, max_bytes=max_bytes, http_get=http_get)
        staged_map[logical] = staged_name
        staged_paths.append(dest)

    for item in volume_input_files or []:
        logical = safe_basename(str(item.get("filename") or ""))
        rel = safe_relative_subpath(str(item.get("volume_relpath") or ""))
        src = (vol_root / rel).resolve()
        vol_resolved = vol_root.resolve()
        if vol_resolved not in src.parents and src != vol_resolved:
            raise ValueError(f"Volume input escapes root: {rel}")
        if not src.is_file():
            raise FileNotFoundError(f"Volume input file not found: {src}")
        staged_name = f"{job_prefix}_{logical}"
        dest = in_dir / staged_name
        shutil.copy2(src, dest)
        staged_map[logical] = staged_name
        staged_paths.append(dest)

    return staged_map, staged_paths


def _rewrite_spec_inputs(h3_spec: dict[str, Any], staged_map: dict[str, str]) -> dict[str, Any]:
    """Replace logical input filenames in h3_spec with job-scoped staged filenames."""
    if not staged_map:
        return dict(h3_spec)
    updated = dict(h3_spec)
    for key in ("first_frame_file", "last_frame_file", "parent_pass1_latent_file", "parent_pass2_latent_file"):
        val = updated.get(key)
        if isinstance(val, str) and val in staged_map:
            updated[key] = staged_map[val]
    for list_key in ("ref_image_files", "ref_video_files", "ref_audio_files"):
        if isinstance(updated.get(list_key), list):
            updated[list_key] = [
                staged_map.get(str(f), str(f)) for f in updated[list_key]
            ]
    return updated


def extract_history_file(
    history_outputs: dict[str, Any],
    node_id: str | None,
    *,
    output_dir: Path,
    keys: tuple[str, ...] = ("videos", "images", "gifs", "latents"),
) -> Path | None:
    if not node_id or not isinstance(history_outputs, dict):
        return None
    node_out = history_outputs.get(str(node_id))
    if not isinstance(node_out, dict):
        return None
    for key in keys:
        entries = node_out.get(key)
        if not isinstance(entries, list) or not entries:
            continue
        first = entries[0]
        if not isinstance(first, dict):
            continue
        filename = first.get("filename")
        if not isinstance(filename, str) or not filename:
            continue
        subfolder = str(first.get("subfolder") or "").strip("/")
        candidate = output_dir / subfolder / filename if subfolder else output_dir / filename
        if candidate.is_file():
            return candidate
    return None


def probe_video_and_extract_poster(
    video_path: Path,
    poster_path: Path | None = None,
) -> dict[str, Any]:
    """Read MP4 dimensions/duration/audio info and optionally save first frame JPEG via PyAV."""
    info: dict[str, Any] = {
        "sizeBytes": video_path.stat().st_size,
    }
    try:
        import av
    except ImportError:
        return info

    try:
        with av.open(str(video_path)) as container:
            v_streams = [s for s in container.streams if s.type == "video"]
            a_streams = [s for s in container.streams if s.type == "audio"]
            info["hasAudio"] = len(a_streams) > 0
            if v_streams:
                vs = v_streams[0]
                info["width"] = int(vs.width)
                info["height"] = int(vs.height)
                if vs.average_rate:
                    info["fps"] = round(float(vs.average_rate), 3)
                if container.duration is not None:
                    info["duration"] = round(float(container.duration) / 1_000_000.0, 3)
                elif vs.duration is not None and vs.time_base is not None:
                    info["duration"] = round(float(vs.duration * vs.time_base), 3)
                if poster_path is not None:
                    for frame in container.decode(video=0):
                        img = frame.to_image()
                        poster_path.parent.mkdir(parents=True, exist_ok=True)
                        img.save(str(poster_path), format="JPEG", quality=88)
                        info["posterSaved"] = True
                        break
    except Exception as error:
        print(f"[h3-runner] best-effort video probe skipped ({video_path.name}): {error}", flush=True)
    return info


def _upload_file_to_r2(
    path: Path,
    spec: dict[str, Any],
    *,
    http_put=requests.put,
) -> dict[str, Any]:
    url = str(spec.get("url") or "")
    if not _is_https_url(url):
        raise ValueError(f"Refusing non-HTTPS R2 upload URL: {url!r}")
    content_type = str(spec.get("content_type") or "application/octet-stream")
    headers = {
        "Content-Type": content_type,
        "If-None-Match": "*",
    }
    if spec.get("cache_control"):
        headers["Cache-Control"] = str(spec["cache_control"])
    with path.open("rb") as fh:
        resp = http_put(url, data=fh, headers=headers, timeout=UPLOAD_TIMEOUT_SECONDS)
    if resp.status_code != 412:
        resp.raise_for_status()
    return {
        "uploaded": True,
        "sizeBytes": path.stat().st_size,
        "contentType": content_type,
    }


def _emit_progress(cb: Callable[[str], None] | None, phase: str) -> None:
    if cb is None:
        return
    try:
        cb(phase)
    except Exception as error:
        print(f"[h3-runner] progress callback skipped ({phase}): {error}", flush=True)


def execute_comfy_prompt(
    workflow: dict[str, Any],
    *,
    comfy_host: str = COMFY_HOST,
    node_phases: dict[str, str] | None = None,
    progress_callback: Callable[[str], None] | None = None,
    timeout_seconds: int = EXECUTION_POLL_TIMEOUT_SECONDS,
    http_get=requests.get,
    http_post=requests.post,
    ws_factory=None,
) -> tuple[str, dict[str, Any]]:
    """Submit a ComfyUI workflow, stream WebSocket progress, and return (prompt_id, history_entry)."""
    client_id = uuid.uuid4().hex
    ws = None
    read_timeouts = (TimeoutError,)
    if ws_factory is None:
        try:
            import websocket as websocket_client  # type: ignore

            # The first model load can stay silent longer than the socket read timeout.
            read_timeouts += (websocket_client.WebSocketTimeoutException,)
            ws_factory = lambda url: websocket_client.create_connection(url, timeout=30)
        except ImportError:
            ws_factory = None

    if ws_factory is not None:
        try:
            ws = ws_factory(f"ws://{comfy_host}/ws?clientId={client_id}")
        except Exception as err:
            print(f"[h3-runner] websocket connect failed, falling back to history poll: {err}", flush=True)
            ws = None

    try:
        resp = http_post(
            f"http://{comfy_host}/prompt",
            json={"prompt": workflow, "client_id": client_id},
            timeout=30,
        )
        if resp.status_code >= 400:
            raise RuntimeError(f"ComfyUI rejected prompt ({resp.status_code}): {resp.text[:800]}")
        payload = resp.json()
        if payload.get("node_errors"):
            raise RuntimeError(f"ComfyUI node validation errors: {json.dumps(payload['node_errors'])[:800]}")
        prompt_id = str(payload.get("prompt_id") or "")
        if not prompt_id:
            raise RuntimeError(f"ComfyUI /prompt response missing prompt_id: {payload!r}")

        deadline = time.monotonic() + timeout_seconds
        last_phase: str | None = None

        if ws is not None:
            while time.monotonic() < deadline:
                try:
                    raw_msg = ws.recv()
                except read_timeouts:
                    # Check /history in case the completion message was missed
                    hist = _fetch_history_entry(comfy_host, prompt_id, http_get=http_get)
                    if hist is not None:
                        return prompt_id, hist
                    continue
                except Exception as ws_err:
                    print(f"[h3-runner] websocket loop ended ({ws_err}); switching to /history poll", flush=True)
                    break

                if not isinstance(raw_msg, str):
                    continue  # binary preview frames
                try:
                    msg = json.loads(raw_msg)
                except ValueError:
                    continue
                msg_type = msg.get("type")
                data = msg.get("data") or {}
                if data.get("prompt_id") and data.get("prompt_id") != prompt_id:
                    continue
                if msg_type == "executing":
                    node_id = data.get("node")
                    if node_id is None:
                        break  # execution finished
                    phase = (node_phases or {}).get(str(node_id))
                    if phase and phase != last_phase:
                        last_phase = phase
                        _emit_progress(progress_callback, phase)
                elif msg_type == "execution_error":
                    node_type = data.get("node_type") or "unknown"
                    exc_msg = data.get("exception_message") or "ComfyUI execution error"
                    raise RuntimeError(f"ComfyUI {node_type} failed: {exc_msg}")
                elif msg_type == "execution_interrupted":
                    raise RuntimeError("ComfyUI execution was interrupted")

        # Confirm completion via /history/{prompt_id}
        while time.monotonic() < deadline:
            hist = _fetch_history_entry(comfy_host, prompt_id, http_get=http_get)
            if hist is not None:
                return prompt_id, hist
            time.sleep(1.0)

        raise TimeoutError(f"ComfyUI prompt {prompt_id} did not finish within {timeout_seconds}s")
    finally:
        if ws is not None:
            try:
                ws.close()
            except Exception:
                pass


def _fetch_history_entry(comfy_host: str, prompt_id: str, *, http_get=requests.get) -> dict[str, Any] | None:
    resp = http_get(f"http://{comfy_host}/history/{prompt_id}", timeout=15)
    resp.raise_for_status()
    data = resp.json()
    entry = data.get(prompt_id) if isinstance(data, dict) else None
    if not isinstance(entry, dict):
        return None
    status_info = entry.get("status") or {}
    if status_info.get("status_str") == "error":
        messages = status_info.get("messages") or []
        raise RuntimeError(f"ComfyUI execution failed: {str(messages)[:800]}")
    return entry


def run_h3_job(
    job_input: dict[str, Any],
    *,
    progress_callback: Callable[[str], None] | None = None,
    comfy_host: str = COMFY_HOST,
    comfy_input_dir: Path | None = None,
    comfy_output_dir: Path | None = None,
    volume_root: Path | None = None,
    lora_dir: Path | None = None,
    wait_models_fn=None,
    http_get=requests.get,
    http_post=requests.post,
    http_put=requests.put,
    ws_factory=None,
) -> dict[str, Any]:
    """Execute one MiniMax H3 generation job end-to-end inside the Modal container."""
    t_start = time.monotonic()
    in_dir = comfy_input_dir or Path(COMFY_INPUT_DIR)
    out_dir = comfy_output_dir or Path(COMFY_OUTPUT_DIR)
    vol_root = volume_root or Path(VOLUME_ROOT)

    job_prefix = f"h3_{uuid.uuid4().hex[:12]}"
    staged_paths: list[Path] = []
    temp_poster: Path | None = None

    try:
        _emit_progress(progress_callback, "downloading_models")
        ensure_h3_loras(job_input.get("loras_to_fetch"), lora_dir=lora_dir, http_get=http_get)

        staged_map, staged_paths = stage_input_files(
            job_prefix,
            input_files_to_fetch=job_input.get("input_files_to_fetch"),
            volume_input_files=job_input.get("volume_input_files"),
            comfy_input_dir=in_dir,
            volume_root=vol_root,
            http_get=http_get,
        )

        built: BuiltH3Workflow | None = None
        if isinstance(job_input.get("h3_spec"), dict):
            spec = _rewrite_spec_inputs(job_input["h3_spec"], staged_map)
            spec["job_prefix"] = job_prefix
            built = build_h3_workflow(spec)
            workflow = built.workflow
            video_node_id = built.video_node_id
            pass1_node_id = built.pass1_latent_node_id
            pass2_node_id = built.pass2_latent_node_id
            node_phases = built.node_phases
            spec_meta = built.metadata
        elif isinstance(job_input.get("workflow"), dict):
            workflow = job_input["workflow"]
            output_nodes = job_input.get("output_nodes") or {}
            video_node_id = str(output_nodes.get("video") or "")
            pass1_node_id = str(output_nodes.get("pass1_latent")) if output_nodes.get("pass1_latent") else None
            pass2_node_id = str(output_nodes.get("pass2_latent")) if output_nodes.get("pass2_latent") else None
            node_phases = dict(job_input.get("node_phases") or {})
            spec_meta = dict(job_input.get("metadata") or {})
        else:
            raise ValueError("H3 job input requires either 'h3_spec' or 'workflow'")

        t_inputs_ready = time.monotonic()

        _emit_progress(progress_callback, "waiting_for_models")
        if wait_models_fn is None:
            from comfy_models import wait_for_workflow_models

            def _fetch_obj_info(class_type: str) -> dict[str, Any]:
                r = http_get(f"http://{comfy_host}/object_info/{class_type}", timeout=15)
                r.raise_for_status()
                return r.json()

            wait_for_workflow_models(
                workflow,
                _fetch_obj_info,
                timeout_seconds=MODEL_VISIBILITY_TIMEOUT_SECONDS,
                poll_interval_seconds=MODEL_VISIBILITY_POLL_SECONDS,
                sleep=time.sleep,
                monotonic=time.monotonic,
            )
        else:
            wait_models_fn(workflow)

        t_models_visible = time.monotonic()

        _emit_progress(progress_callback, "generating")
        prompt_id, history_entry = execute_comfy_prompt(
            workflow,
            comfy_host=comfy_host,
            node_phases=node_phases,
            progress_callback=progress_callback,
            http_get=http_get,
            http_post=http_post,
            ws_factory=ws_factory,
        )
        t_sampled = time.monotonic()

        outputs = history_entry.get("outputs") or {}
        video_path = extract_history_file(
            outputs, video_node_id, output_dir=out_dir, keys=("videos", "images", "gifs")
        )
        if video_path is None:
            raise RuntimeError(
                f"ComfyUI finished prompt {prompt_id} but video output was not found for node {video_node_id!r}"
            )
        pass1_path = extract_history_file(
            outputs, pass1_node_id, output_dir=out_dir, keys=("latents",)
        )
        pass2_path = extract_history_file(
            outputs, pass2_node_id, output_dir=out_dir, keys=("latents",)
        )

        output_uploads = job_input.get("output_uploads") or {}
        save_probe_dir = job_input.get("save_probe_dir")
        need_poster = "poster" in output_uploads or bool(save_probe_dir)
        if need_poster:
            temp_poster = out_dir / job_prefix / "poster.jpg"

        video_info = probe_video_and_extract_poster(video_path, poster_path=temp_poster)
        poster_path = temp_poster if (temp_poster and temp_poster.is_file()) else None

        artifacts_by_role: dict[str, Path] = {"video": video_path}
        if poster_path is not None:
            artifacts_by_role["poster"] = poster_path
        if pass1_path is not None:
            artifacts_by_role["pass1_latent"] = pass1_path
        if pass2_path is not None:
            artifacts_by_role["pass2_latent"] = pass2_path

        _emit_progress(progress_callback, "uploading_output")
        uploaded_report: dict[str, Any] = {}
        for role, upload_spec in output_uploads.items():
            if role not in ALLOWED_UPLOAD_ROLES:
                raise ValueError(f"Unsupported output upload role: {role!r}")
            file_path = artifacts_by_role.get(role)
            if file_path is None:
                continue
            uploaded_report[role] = _upload_file_to_r2(file_path, upload_spec, http_put=http_put)

        probe_files: dict[str, str] = {}
        if save_probe_dir:
            rel_dir = safe_relative_subpath(str(save_probe_dir))
            probe_root = vol_root / "probe-outputs" / rel_dir
            probe_root.mkdir(parents=True, exist_ok=True)
            role_names = {
                "video": "output.mp4",
                "poster": "poster.jpg",
                "pass1_latent": "pass1_latent.safetensors",
                "pass2_latent": "pass2_latent.safetensors",
            }
            for role, file_path in artifacts_by_role.items():
                dst = probe_root / role_names[role]
                shutil.copy2(file_path, dst)
                probe_files[role] = str(Path("probe-outputs") / rel_dir / role_names[role]).replace("\\", "/")

        t_end = time.monotonic()
        return {
            "uploaded": bool(uploaded_report),
            "promptId": prompt_id,
            "width": video_info.get("width") or spec_meta.get("width"),
            "height": video_info.get("height") or spec_meta.get("height"),
            "duration": video_info.get("duration"),
            "fps": video_info.get("fps") or spec_meta.get("fps"),
            "hasAudio": video_info.get("hasAudio"),
            "sizeBytes": video_info.get("sizeBytes"),
            "pass1LatentBytes": pass1_path.stat().st_size if pass1_path else None,
            "pass2LatentBytes": pass2_path.stat().st_size if pass2_path else None,
            "artifacts": uploaded_report,
            "probeFiles": probe_files,
            "metadata": spec_meta,
            "timings": {
                "inputsSeconds": round(t_inputs_ready - t_start, 2),
                "modelVisibilitySeconds": round(t_models_visible - t_inputs_ready, 2),
                "comfyExecutionSeconds": round(t_sampled - t_models_visible, 2),
                "uploadSeconds": round(t_end - t_sampled, 2),
                "totalSeconds": round(t_end - t_start, 2),
            },
        }
    finally:
        for p in staged_paths:
            try:
                p.unlink(missing_ok=True)
            except OSError:
                pass
        job_out_dir = out_dir / job_prefix
        if job_out_dir.exists():
            shutil.rmtree(job_out_dir, ignore_errors=True)


def run_ph3_image_job(
    job_input: dict[str, Any],
    *,
    progress_callback: Callable[[str], None] | None = None,
    comfy_host: str = COMFY_HOST,
    comfy_input_dir: Path | None = None,
    comfy_output_dir: Path | None = None,
    volume_root: Path | None = None,
    wait_models_fn=None,
    http_get=requests.get,
    http_post=requests.post,
    ws_factory=None,
) -> dict[str, Any]:
    """Execute one P-H3-Image (P-Image-OSS) generation/edit job inside the Modal container."""
    t_start = time.monotonic()
    in_dir = comfy_input_dir or Path(COMFY_INPUT_DIR)
    out_dir = comfy_output_dir or Path(COMFY_OUTPUT_DIR)
    vol_root = volume_root or Path(VOLUME_ROOT)

    job_prefix = f"ph3_{uuid.uuid4().hex[:12]}"
    staged_paths: list[Path] = []

    try:
        _emit_progress(progress_callback, "staging_inputs")
        staged_map, staged_paths = stage_input_files(
            job_prefix,
            input_files_to_fetch=job_input.get("input_files_to_fetch"),
            volume_input_files=job_input.get("volume_input_files"),
            comfy_input_dir=in_dir,
            volume_root=vol_root,
            http_get=http_get,
        )

        raw_spec = job_input.get("ph3_spec")
        if not isinstance(raw_spec, dict):
            raise ValueError("PH3 job input requires a 'ph3_spec' dict")

        spec = _rewrite_spec_inputs(raw_spec, staged_map)
        spec["job_prefix"] = job_prefix
        built: BuiltPH3Workflow = build_ph3_image_workflow(spec)
        t_inputs_ready = time.monotonic()

        _emit_progress(progress_callback, "waiting_for_models")
        if wait_models_fn is None:
            from comfy_models import wait_for_workflow_models

            def _fetch_obj_info(class_type: str) -> dict[str, Any]:
                r = http_get(f"http://{comfy_host}/object_info/{class_type}", timeout=15)
                r.raise_for_status()
                return r.json()

            wait_for_workflow_models(
                built.workflow,
                _fetch_obj_info,
                timeout_seconds=MODEL_VISIBILITY_TIMEOUT_SECONDS,
                poll_interval_seconds=MODEL_VISIBILITY_POLL_SECONDS,
                sleep=time.sleep,
                monotonic=time.monotonic,
            )
        else:
            wait_models_fn(built.workflow)
        t_models_visible = time.monotonic()

        _emit_progress(progress_callback, "generating")
        prompt_id, history_entry = execute_comfy_prompt(
            built.workflow,
            comfy_host=comfy_host,
            node_phases=built.node_phases,
            progress_callback=progress_callback,
            http_get=http_get,
            http_post=http_post,
            ws_factory=ws_factory,
        )
        t_sampled = time.monotonic()

        outputs = history_entry.get("outputs") or {}
        image_path = extract_history_file(
            outputs, built.image_node_id, output_dir=out_dir, keys=("images",)
        )
        if image_path is None:
            raise RuntimeError(
                f"ComfyUI finished PH3 prompt {prompt_id} but image output was not found for node {built.image_node_id!r}"
            )

        width = built.metadata.get("width")
        height = built.metadata.get("height")
        try:
            from PIL import Image

            with Image.open(image_path) as im:
                width, height = im.size
        except Exception:
            pass

        probe_files: dict[str, str] = {}
        save_probe_dir = job_input.get("save_probe_dir")
        if save_probe_dir:
            rel_dir = safe_relative_subpath(str(save_probe_dir))
            probe_root = vol_root / "probe-outputs" / rel_dir
            probe_root.mkdir(parents=True, exist_ok=True)
            dst = probe_root / "output.png"
            shutil.copy2(image_path, dst)
            probe_files["image"] = str(Path("probe-outputs") / rel_dir / "output.png").replace("\\", "/")

        t_end = time.monotonic()
        return {
            "promptId": prompt_id,
            "width": width,
            "height": height,
            "sizeBytes": image_path.stat().st_size,
            "probeFiles": probe_files,
            "metadata": built.metadata,
            "timings": {
                "inputsSeconds": round(t_inputs_ready - t_start, 2),
                "modelVisibilitySeconds": round(t_models_visible - t_inputs_ready, 2),
                "comfyExecutionSeconds": round(t_sampled - t_models_visible, 2),
                "saveSeconds": round(t_end - t_sampled, 2),
                "totalSeconds": round(t_end - t_start, 2),
            },
        }
    finally:
        for p in staged_paths:
            try:
                p.unlink(missing_ok=True)
            except OSError:
                pass
        job_out_dir = out_dir / job_prefix
        if job_out_dir.exists():
            shutil.rmtree(job_out_dir, ignore_errors=True)


def run_refmod_extract_job(
    job_input: dict[str, Any],
    *,
    progress_callback: Callable[[str], None] | None = None,
    comfy_host: str = COMFY_HOST,
    comfy_input_dir: Path | None = None,
    volume_root: Path | None = None,
    wait_models_fn=None,
    http_get=requests.get,
    http_post=requests.post,
    ws_factory=None,
) -> dict[str, Any]:
    """Extract and persist a MiniMax H3 RefMod (.safetensors) using the H3 Video VAE."""
    t_start = time.monotonic()
    in_dir = comfy_input_dir or Path(COMFY_INPUT_DIR)
    vol_root = volume_root or Path(VOLUME_ROOT)

    job_prefix = f"refmod_{uuid.uuid4().hex[:12]}"
    staged_paths: list[Path] = []

    try:
        _emit_progress(progress_callback, "staging_inputs")
        staged_map, staged_paths = stage_input_files(
            job_prefix,
            input_files_to_fetch=job_input.get("input_files_to_fetch"),
            volume_input_files=job_input.get("volume_input_files"),
            comfy_input_dir=in_dir,
            volume_root=vol_root,
            http_get=http_get,
        )

        raw_spec = job_input.get("refmod_extract_spec")
        if not isinstance(raw_spec, dict):
            raise ValueError("RefMod extract job requires a 'refmod_extract_spec' dict")

        spec = _rewrite_spec_inputs(raw_spec, staged_map)
        built: BuiltRefModExtractWorkflow = build_refmod_extract_workflow(spec)
        t_inputs_ready = time.monotonic()

        _emit_progress(progress_callback, "waiting_for_models")
        if wait_models_fn is None:
            from comfy_models import wait_for_workflow_models

            def _fetch_obj_info(class_type: str) -> dict[str, Any]:
                r = http_get(f"http://{comfy_host}/object_info/{class_type}", timeout=15)
                r.raise_for_status()
                return r.json()

            wait_for_workflow_models(
                built.workflow,
                _fetch_obj_info,
                timeout_seconds=MODEL_VISIBILITY_TIMEOUT_SECONDS,
                poll_interval_seconds=MODEL_VISIBILITY_POLL_SECONDS,
                sleep=time.sleep,
                monotonic=time.monotonic,
            )
        else:
            wait_models_fn(built.workflow)
        t_models_visible = time.monotonic()

        _emit_progress(progress_callback, "encoding_refmod")
        prompt_id, history_entry = execute_comfy_prompt(
            built.workflow,
            comfy_host=comfy_host,
            node_phases=built.node_phases,
            progress_callback=progress_callback,
            http_get=http_get,
            http_post=http_post,
            ws_factory=ws_factory,
        )
        t_extracted = time.monotonic()

        outputs = history_entry.get("outputs") or {}
        node_out = outputs.get(str(built.extract_node_id)) or {}
        text_list = node_out.get("text") if isinstance(node_out, dict) else None
        raw_details = text_list[0] if isinstance(text_list, list) and text_list else ""
        details: dict[str, Any] = {}
        if isinstance(raw_details, str) and raw_details.strip():
            try:
                parsed = json.loads(raw_details)
                if isinstance(parsed, dict):
                    details = parsed
            except ValueError:
                details = {"raw": raw_details}

        saved_paths = details.get("saved_paths") if isinstance(details.get("saved_paths"), list) else []
        size_bytes = 0
        probe_files: dict[str, str] = {}
        first_saved = Path(saved_paths[0]) if saved_paths else None
        if first_saved and first_saved.is_file():
            size_bytes = first_saved.stat().st_size
            save_probe_dir = job_input.get("save_probe_dir")
            if save_probe_dir:
                rel_dir = safe_relative_subpath(str(save_probe_dir))
                probe_root = vol_root / "probe-outputs" / rel_dir
                probe_root.mkdir(parents=True, exist_ok=True)
                dst = probe_root / first_saved.name
                shutil.copy2(first_saved, dst)
                probe_files["refmod"] = str(Path("probe-outputs") / rel_dir / first_saved.name).replace("\\", "/")

        subfolder = built.metadata.get("subfolder") or ""
        mod_ref_name = f"{subfolder}/{built.metadata['name']}" if subfolder else built.metadata["name"]

        t_end = time.monotonic()
        return {
            "promptId": prompt_id,
            "modName": mod_ref_name,
            "sizeBytes": size_bytes,
            "details": details,
            "probeFiles": probe_files,
            "metadata": built.metadata,
            "timings": {
                "inputsSeconds": round(t_inputs_ready - t_start, 2),
                "modelVisibilitySeconds": round(t_models_visible - t_inputs_ready, 2),
                "comfyExecutionSeconds": round(t_extracted - t_models_visible, 2),
                "saveSeconds": round(t_end - t_extracted, 2),
                "totalSeconds": round(t_end - t_start, 2),
            },
        }
    finally:
        for p in staged_paths:
            try:
                p.unlink(missing_ok=True)
            except OSError:
                pass

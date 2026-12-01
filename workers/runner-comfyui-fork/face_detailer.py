"""Lightweight, MIT-licensed face detection + inpaint detailer node for ComfyUI.

Detects faces via ONNX Runtime on CPU (zero VRAM overhead, zero AGPL ultralytics
dependency):
- Primary: `deepghs/anime_face_detection` (`face_detect_v1.4_s`, YOLOv8 ONNX, MIT)
- Fallback: `opencv/face_detection_yunet` (`face_detection_yunet_2023mar.onnx`, MIT)

For each detected face (skipping tiny noise and huge close-ups that already have
full native resolution), crops a padded context window, upscales to `guide_size`
(16px-aligned so SDXL and DiT/Flux2 VAEs both work), runs native ComfyUI
VAEEncode -> KSampler(denoise) -> VAEDecode with the active model/LoRAs/prompts,
and composites back with a Gaussian-feathered elliptical mask.

Pure geometry / ONNX decode / mask helpers are isolated from ComfyUI/torch imports
so they can be unit-tested directly without GPU dependencies.
"""

from __future__ import annotations

import math
import os
from typing import Any, Callable, Sequence

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

DETECTOR_DIR = os.environ.get("RUNNER_DETECTOR_DIR", "/runpod-volume/models/detectors")
DEFAULT_ANIME_MODEL = "anime_face_detect_v1.4_s.onnx"
DEFAULT_PHOTO_MODEL = "face_detection_yunet_2023mar.onnx"
DETECTOR_INPUT_SIZE = 640
MIN_FACE_PX = 24
MAX_FACE_AREA_RATIO = 0.50
CROP_FACTOR = 2.0
ALIGN_PX = 16
MIN_GUIDE_SIZE = 256
MAX_GUIDE_SIZE = 1024

_SESSION_CACHE: dict[tuple[str, int, int], Any] = {}


def _safe_detector_path(filename: str, detector_dir: str = DETECTOR_DIR) -> str:
    if not filename or "/" in filename or "\\" in filename or ".." in filename:
        raise ValueError(f"Invalid detector filename: {filename!r}")
    return os.path.join(detector_dir, filename)


def _load_onnx_session(path: str):
    if not os.path.exists(path):
        raise FileNotFoundError(f"Detector model not found: {path}")
    stat = os.stat(path)
    key = (path, stat.st_mtime_ns, stat.st_size)
    cached = _SESSION_CACHE.get(key)
    if cached is not None:
        return cached
    import onnxruntime as ort  # Lazy import so pure unit tests don't require ORT.

    opts = ort.SessionOptions()
    opts.intra_op_num_threads = max(1, min(4, os.cpu_count() or 1))
    session = ort.InferenceSession(
        path,
        sess_options=opts,
        providers=["CPUExecutionProvider"],
    )
    _SESSION_CACHE[key] = session
    return session


def letterbox_rgb_for_yolo(
    image_rgb: np.ndarray, input_size: int = DETECTOR_INPUT_SIZE
) -> tuple[np.ndarray, float, int, int]:
    """Resize RGB uint8 HWC image with aspect-preserving gray(114) letterbox -> NCHW float32 [0,1]."""
    orig_h, orig_w = image_rgb.shape[:2]
    scale = min(input_size / orig_w, input_size / orig_h)
    new_w = max(1, int(round(orig_w * scale)))
    new_h = max(1, int(round(orig_h * scale)))
    resized = np.asarray(
        Image.fromarray(image_rgb).resize((new_w, new_h), Image.Resampling.BILINEAR),
        dtype=np.uint8,
    )
    canvas = np.full((input_size, input_size, 3), 114, dtype=np.uint8)
    pad_x = (input_size - new_w) // 2
    pad_y = (input_size - new_h) // 2
    canvas[pad_y : pad_y + new_h, pad_x : pad_x + new_w] = resized
    tensor = canvas.astype(np.float32) / 255.0
    tensor = np.transpose(tensor, (2, 0, 1))[None, ...]
    return np.ascontiguousarray(tensor), scale, pad_x, pad_y


def decode_yolov8_boxes(
    raw_output: np.ndarray,
    *,
    orig_w: int,
    orig_h: int,
    scale: float,
    pad_x: int,
    pad_y: int,
    conf_threshold: float = 0.35,
    iou_threshold: float = 0.45,
) -> list[tuple[float, float, float, float, float]]:
    """Decode YOLOv8 anchor-free ONNX output ([1, 4+C, N] or [1, N, 4+C]) into (x1, y1, x2, y2, score)."""
    arr = np.asarray(raw_output, dtype=np.float32)
    if arr.ndim == 3:
        arr = arr[0]
    if arr.ndim != 2:
        return []
    # Standard YOLOv8 ONNX export is [4+C, 8400]; transpose to [N, 4+C] when rows < cols.
    if arr.shape[0] < arr.shape[1] and arr.shape[0] <= 64:
        arr = arr.T
    if arr.shape[1] < 5:
        return []

    class_scores = arr[:, 4:]
    scores = class_scores.max(axis=1)
    keep = scores >= conf_threshold
    if not np.any(keep):
        return []

    filtered = arr[keep]
    scores = scores[keep]
    cx = filtered[:, 0]
    cy = filtered[:, 1]
    bw = filtered[:, 2]
    bh = filtered[:, 3]

    x1 = np.clip((cx - bw * 0.5 - pad_x) / scale, 0.0, float(orig_w))
    y1 = np.clip((cy - bh * 0.5 - pad_y) / scale, 0.0, float(orig_h))
    x2 = np.clip((cx + bw * 0.5 - pad_x) / scale, 0.0, float(orig_w))
    y2 = np.clip((cy + bh * 0.5 - pad_y) / scale, 0.0, float(orig_h))

    candidates = [
        (float(x1[i]), float(y1[i]), float(x2[i]), float(y2[i]), float(scores[i]))
        for i in range(len(scores))
        if x2[i] > x1[i] and y2[i] > y1[i]
    ]
    return nms_boxes(candidates, iou_threshold=iou_threshold)


def letterbox_bgr_for_yunet(
    image_rgb: np.ndarray, input_size: int = DETECTOR_INPUT_SIZE
) -> tuple[np.ndarray, float]:
    """Top-left scale RGB uint8 HWC -> unnormalized BGR float32 [1, 3, 640, 640] for OpenCV YuNet."""
    orig_h, orig_w = image_rgb.shape[:2]
    scale = min(input_size / orig_w, input_size / orig_h)
    new_w = max(1, int(round(orig_w * scale)))
    new_h = max(1, int(round(orig_h * scale)))
    resized_rgb = np.asarray(
        Image.fromarray(image_rgb).resize((new_w, new_h), Image.Resampling.BILINEAR),
        dtype=np.uint8,
    )
    canvas_bgr = np.zeros((input_size, input_size, 3), dtype=np.float32)
    canvas_bgr[:new_h, :new_w] = resized_rgb[:, :, ::-1].astype(np.float32)
    tensor = np.transpose(canvas_bgr, (2, 0, 1))[None, ...]
    return np.ascontiguousarray(tensor), scale


def decode_yunet_outputs(
    outputs_by_name: dict[str, np.ndarray],
    *,
    orig_w: int,
    orig_h: int,
    scale: float,
    input_size: int = DETECTOR_INPUT_SIZE,
    conf_threshold: float = 0.65,
    iou_threshold: float = 0.45,
) -> list[tuple[float, float, float, float, float]]:
    """Decode OpenCV YuNet 12-head ONNX outputs (cls/obj/bbox at strides 8, 16, 32)."""
    candidates: list[tuple[float, float, float, float, float]] = []
    for stride in (8, 16, 32):
        cls_arr = outputs_by_name.get(f"cls_{stride}")
        obj_arr = outputs_by_name.get(f"obj_{stride}")
        bbox_arr = outputs_by_name.get(f"bbox_{stride}")
        if cls_arr is None or obj_arr is None or bbox_arr is None:
            continue
        cls = np.clip(np.asarray(cls_arr, dtype=np.float32).reshape(-1), 0.0, 1.0)
        obj = np.clip(np.asarray(obj_arr, dtype=np.float32).reshape(-1), 0.0, 1.0)
        bbox = np.asarray(bbox_arr, dtype=np.float32).reshape(-1, 4)
        scores = np.sqrt(cls * obj)
        cols = input_size // stride
        if len(scores) != cols * cols:
            continue
        indices = np.nonzero(scores >= conf_threshold)[0]
        for idx in indices:
            gy, gx = divmod(int(idx), cols)
            dx, dy, dw, dh = bbox[idx]
            cx = (gx + float(dx)) * stride
            cy = (gy + float(dy)) * stride
            bw = math.exp(max(-20.0, min(20.0, float(dw)))) * stride
            bh = math.exp(max(-20.0, min(20.0, float(dh)))) * stride
            x1 = max(0.0, min(float(orig_w), (cx - bw * 0.5) / scale))
            y1 = max(0.0, min(float(orig_h), (cy - bh * 0.5) / scale))
            x2 = max(0.0, min(float(orig_w), (cx + bw * 0.5) / scale))
            y2 = max(0.0, min(float(orig_h), (cy + bh * 0.5) / scale))
            if x2 > x1 and y2 > y1:
                candidates.append((x1, y1, x2, y2, float(scores[idx])))
    return nms_boxes(candidates, iou_threshold=iou_threshold)


def box_iou(
    a: tuple[float, float, float, float], b: tuple[float, float, float, float]
) -> float:
    ix1 = max(a[0], b[0])
    iy1 = max(a[1], b[1])
    ix2 = min(a[2], b[2])
    iy2 = min(a[3], b[3])
    iw = max(0.0, ix2 - ix1)
    ih = max(0.0, iy2 - iy1)
    inter = iw * ih
    if inter <= 0.0:
        return 0.0
    area_a = max(0.0, a[2] - a[0]) * max(0.0, a[3] - a[1])
    area_b = max(0.0, b[2] - b[0]) * max(0.0, b[3] - b[1])
    union = area_a + area_b - inter
    return inter / union if union > 0.0 else 0.0


def nms_boxes(
    boxes: Sequence[tuple[float, float, float, float, float]],
    *,
    iou_threshold: float = 0.45,
) -> list[tuple[float, float, float, float, float]]:
    ordered = sorted(boxes, key=lambda item: item[4], reverse=True)
    kept: list[tuple[float, float, float, float, float]] = []
    for box in ordered:
        if all(box_iou(box[:4], prev[:4]) < iou_threshold for prev in kept):
            kept.append(box)
    return kept


def snap_multiple(value: float, multiple: int = ALIGN_PX, minimum: int = MIN_GUIDE_SIZE, maximum: int = MAX_GUIDE_SIZE) -> int:
    snapped = int(round(value / multiple)) * multiple
    return max(minimum, min(maximum, snapped))


def select_face_crops(
    boxes: Sequence[tuple[float, float, float, float, float]],
    *,
    image_w: int,
    image_h: int,
    guide_size: int = 512,
    max_faces: int = 4,
    crop_factor: float = CROP_FACTOR,
    min_face_px: int = MIN_FACE_PX,
    max_face_area_ratio: float = MAX_FACE_AREA_RATIO,
) -> list[dict[str, Any]]:
    """Filter valid faces and compute padded crop bounds + 16px-aligned sample dimensions."""
    image_area = float(max(1, image_w * image_h))
    valid: list[tuple[float, tuple[float, float, float, float, float]]] = []
    for box in boxes:
        x1, y1, x2, y2, _score = box
        bw = x2 - x1
        bh = y2 - y1
        if bw < min_face_px or bh < min_face_px:
            continue
        area = bw * bh
        if area / image_area > max_face_area_ratio:
            continue
        valid.append((area, box))

    valid.sort(key=lambda item: item[0], reverse=True)
    clamped_guide = max(MIN_GUIDE_SIZE, min(MAX_GUIDE_SIZE, int(guide_size)))
    plans: list[dict[str, Any]] = []
    for _area, (x1, y1, x2, y2, score) in valid[: max(0, int(max_faces))]:
        bw = x2 - x1
        bh = y2 - y1
        cx = (x1 + x2) * 0.5
        cy = (y1 + y2) * 0.5
        half_side = max(bw, bh) * crop_factor * 0.5
        crop_x1 = max(0, int(math.floor(cx - half_side)))
        crop_y1 = max(0, int(math.floor(cy - half_side)))
        crop_x2 = min(image_w, int(math.ceil(cx + half_side)))
        crop_y2 = min(image_h, int(math.ceil(cy + half_side)))
        crop_w = crop_x2 - crop_x1
        crop_h = crop_y2 - crop_y1
        if crop_w < min_face_px or crop_h < min_face_px:
            continue

        scale = clamped_guide / float(max(crop_w, crop_h))
        target_w = snap_multiple(crop_w * scale)
        target_h = snap_multiple(crop_h * scale)
        plans.append(
            {
                "face_box": (x1, y1, x2, y2),
                "crop_box": (crop_x1, crop_y1, crop_x2, crop_y2),
                "target_size": (target_w, target_h),
                "score": score,
            }
        )
    return plans


def build_feathered_face_mask(
    face_box: tuple[float, float, float, float],
    crop_box: tuple[float, float, float, float],
    image_size: tuple[int, int],
) -> np.ndarray:
    """Create a smooth [0,1] float32 elliptical alpha mask inside crop coordinates.

    Inset from internal crop borders so seams never show; edges flush with the full
    image boundary stay un-inset so faces near frame borders blend cleanly.
    """
    image_w, image_h = image_size
    crop_x1, crop_y1, crop_x2, crop_y2 = crop_box
    crop_w = crop_x2 - crop_x1
    crop_h = crop_y2 - crop_y1
    feather = max(6, int(round(min(crop_w, crop_h) * 0.12)))

    fx1, fy1, fx2, fy2 = face_box
    pad = max(fx2 - fx1, fy2 - fy1) * 0.25
    ex1 = (fx1 - pad) - crop_x1
    ey1 = (fy1 - pad) - crop_y1
    ex2 = (fx2 + pad) - crop_x1
    ey2 = (fy2 + pad) - crop_y1

    inset_left = 0.0 if crop_x1 == 0 else float(feather)
    inset_top = 0.0 if crop_y1 == 0 else float(feather)
    inset_right = float(crop_w) if crop_x2 >= image_w else float(crop_w - feather)
    inset_bottom = float(crop_h) if crop_y2 >= image_h else float(crop_h - feather)

    ex1 = max(inset_left, min(ex1, crop_w * 0.45))
    ey1 = max(inset_top, min(ey1, crop_h * 0.45))
    ex2 = min(inset_right, max(ex2, crop_w * 0.55))
    ey2 = min(inset_bottom, max(ey2, crop_h * 0.55))
    if ex2 <= ex1:
        ex1, ex2 = inset_left, max(inset_left + 1.0, inset_right)
    if ey2 <= ey1:
        ey1, ey2 = inset_top, max(inset_top + 1.0, inset_bottom)

    mask_img = Image.new("L", (crop_w, crop_h), 0)
    ImageDraw.Draw(mask_img).ellipse((ex1, ey1, ex2, ey2), fill=255)
    blurred = mask_img.filter(ImageFilter.GaussianBlur(radius=feather))
    alpha = np.asarray(blurred, dtype=np.float32) / 255.0
    # Strictly zero internal crop borders so compositing never creates a hard step.
    if crop_x1 > 0:
        alpha[:, 0] = 0.0
    if crop_x2 < image_w:
        alpha[:, -1] = 0.0
    if crop_y1 > 0:
        alpha[0, :] = 0.0
    if crop_y2 < image_h:
        alpha[-1, :] = 0.0
    return alpha


def composite_face_patch(
    base_rgb_float: np.ndarray,
    refined_rgb_float: np.ndarray,
    crop_box: tuple[int, int, int, int],
    alpha_mask: np.ndarray,
) -> np.ndarray:
    """Blend refined float32 [0,1] face crop back into base image using alpha_mask."""
    crop_x1, crop_y1, crop_x2, crop_y2 = crop_box
    crop_w = crop_x2 - crop_x1
    crop_h = crop_y2 - crop_y1
    if refined_rgb_float.shape[0] != crop_h or refined_rgb_float.shape[1] != crop_w:
        refined_u8 = np.clip(np.round(refined_rgb_float * 255.0), 0, 255).astype(np.uint8)
        resized = Image.fromarray(refined_u8).resize(
            (crop_w, crop_h), Image.Resampling.LANCZOS
        )
        refined_rgb_float = np.asarray(resized, dtype=np.float32) / 255.0

    out = base_rgb_float.copy()
    alpha_3 = alpha_mask[:, :, None]
    region = out[crop_y1:crop_y2, crop_x1:crop_x2]
    out[crop_y1:crop_y2, crop_x1:crop_x2] = region * (1.0 - alpha_3) + refined_rgb_float * alpha_3
    return np.clip(out, 0.0, 1.0)


def detect_faces_onnx(
    image_rgb_u8: np.ndarray,
    *,
    mode: str = "auto",
    anime_model: str = DEFAULT_ANIME_MODEL,
    photo_model: str = DEFAULT_PHOTO_MODEL,
    detector_dir: str = DETECTOR_DIR,
    session_loader: Callable[[str], Any] = _load_onnx_session,
) -> list[tuple[float, float, float, float, float]]:
    """Detect faces using MIT ONNX detectors (`auto` tries anime first, then YuNet fallback)."""
    orig_h, orig_w = image_rgb_u8.shape[:2]

    def run_anime() -> list[tuple[float, float, float, float, float]]:
        path = _safe_detector_path(anime_model, detector_dir)
        session = session_loader(path)
        inp_name = session.get_inputs()[0].name
        tensor, scale, pad_x, pad_y = letterbox_rgb_for_yolo(image_rgb_u8)
        outputs = session.run(None, {inp_name: tensor})
        if not outputs:
            return []
        return decode_yolov8_boxes(
            outputs[0],
            orig_w=orig_w,
            orig_h=orig_h,
            scale=scale,
            pad_x=pad_x,
            pad_y=pad_y,
        )

    def run_photo() -> list[tuple[float, float, float, float, float]]:
        path = _safe_detector_path(photo_model, detector_dir)
        session = session_loader(path)
        inp_name = session.get_inputs()[0].name
        out_names = [o.name for o in session.get_outputs()]
        tensor, scale = letterbox_bgr_for_yunet(image_rgb_u8)
        outputs = session.run(None, {inp_name: tensor})
        by_name = dict(zip(out_names, outputs))
        return decode_yunet_outputs(
            by_name, orig_w=orig_w, orig_h=orig_h, scale=scale
        )

    if mode == "anime":
        return run_anime()
    if mode == "photo":
        return run_photo()
    boxes = run_anime()
    if boxes:
        return boxes
    photo_path = _safe_detector_path(photo_model, detector_dir)
    if os.path.exists(photo_path) or session_loader is not _load_onnx_session:
        return run_photo()
    return []


class PixelVaultFaceDetailer:
    """ComfyUI custom node: detect faces with MIT ONNX and refine each face crop via KSampler."""

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "image": ("IMAGE",),
                "model": ("MODEL",),
                "vae": ("VAE",),
                "positive": ("CONDITIONING",),
                "negative": ("CONDITIONING",),
                "seed": ("INT", {"default": 0, "min": 0, "max": 0xFFFFFFFFFFFFFFFF}),
                "steps": ("INT", {"default": 20, "min": 1, "max": 100}),
                "cfg": ("FLOAT", {"default": 5.0, "min": 0.0, "max": 30.0, "step": 0.1}),
                "sampler_name": ("STRING", {"default": "euler_ancestral"}),
                "scheduler": ("STRING", {"default": "normal"}),
                "denoise": ("FLOAT", {"default": 0.4, "min": 0.05, "max": 0.9, "step": 0.05}),
                "guide_size": ("INT", {"default": 512, "min": MIN_GUIDE_SIZE, "max": MAX_GUIDE_SIZE}),
                "max_faces": ("INT", {"default": 4, "min": 1, "max": 8}),
                "detector_mode": (["auto", "anime", "photo"],),
                "anime_model": ("STRING", {"default": DEFAULT_ANIME_MODEL}),
                "photo_model": ("STRING", {"default": DEFAULT_PHOTO_MODEL}),
            }
        }

    RETURN_TYPES = ("IMAGE",)
    FUNCTION = "detail"
    CATEGORY = "pixelvault"

    def detail(
        self,
        image,
        model,
        vae,
        positive,
        negative,
        seed,
        steps,
        cfg,
        sampler_name,
        scheduler,
        denoise=0.4,
        guide_size=512,
        max_faces=4,
        detector_mode="auto",
        anime_model=DEFAULT_ANIME_MODEL,
        photo_model=DEFAULT_PHOTO_MODEL,
    ):
        import nodes
        import torch

        vae_encoder = nodes.VAEEncode()
        ksampler = nodes.KSampler()
        vae_decoder = nodes.VAEDecode()

        batch = image.detach().cpu().numpy()
        refined_frames = []
        for batch_idx in range(batch.shape[0]):
            frame = np.clip(batch[batch_idx, :, :, :3], 0.0, 1.0).astype(np.float32)
            orig_h, orig_w = frame.shape[:2]
            frame_u8 = np.clip(np.round(frame * 255.0), 0, 255).astype(np.uint8)
            boxes = detect_faces_onnx(
                frame_u8,
                mode=detector_mode,
                anime_model=anime_model,
                photo_model=photo_model,
            )
            plans = select_face_crops(
                boxes,
                image_w=orig_w,
                image_h=orig_h,
                guide_size=guide_size,
                max_faces=max_faces,
            )
            if not plans:
                refined_frames.append(frame)
                continue

            working = frame.copy()
            for face_idx, plan in enumerate(plans):
                cx1, cy1, cx2, cy2 = plan["crop_box"]
                tw, th = plan["target_size"]
                crop_u8 = np.clip(
                    np.round(working[cy1:cy2, cx1:cx2] * 255.0), 0, 255
                ).astype(np.uint8)
                scaled_crop = (
                    np.asarray(
                        Image.fromarray(crop_u8).resize((tw, th), Image.Resampling.LANCZOS),
                        dtype=np.float32,
                    )
                    / 255.0
                )
                crop_tensor = torch.from_numpy(scaled_crop[None, ...])
                (latent,) = vae_encoder.encode(vae, crop_tensor)
                face_seed = (int(seed) + batch_idx * 100 + face_idx + 1) & 0xFFFFFFFFFFFFFFFF
                (sampled,) = ksampler.sample(
                    model,
                    face_seed,
                    int(steps),
                    float(cfg),
                    sampler_name,
                    scheduler,
                    positive,
                    negative,
                    latent,
                    denoise=float(denoise),
                )
                (decoded,) = vae_decoder.decode(vae, sampled)
                refined_crop = np.clip(
                    decoded[0, :, :, :3].detach().cpu().numpy(), 0.0, 1.0
                ).astype(np.float32)
                alpha = build_feathered_face_mask(
                    plan["face_box"], plan["crop_box"], (orig_w, orig_h)
                )
                working = composite_face_patch(working, refined_crop, plan["crop_box"], alpha)
            refined_frames.append(working)

        output = np.stack(refined_frames, axis=0)
        return (torch.from_numpy(output),)


NODE_CLASS_MAPPINGS = {
    "PixelVaultFaceDetailer": PixelVaultFaceDetailer,
}
NODE_DISPLAY_NAME_MAPPINGS = {
    "PixelVaultFaceDetailer": "PixelVault Face Detailer",
}

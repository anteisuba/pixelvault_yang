"""Amiaomiao BV1ZVsn6nEFx 4-view character reference sheet compositor.

Stitches four separately generated high-resolution PH3 views:
  [01 Frontal Portrait 3:4 | 02 Front Full-Body | 03 Side Full-Body | 04 Back Full-Body]
onto a pure white seamless canvas, and optionally applies localized Gaussian blur
over the small faces of the Front and Side full-body panels so MiniMax H3 takes
facial identity strictly from the high-res portrait while taking body proportions
and 360-degree outfit structure from the full-body panels.
"""

from __future__ import annotations

from pathlib import Path
from typing import Iterable

from PIL import Image, ImageDraw, ImageFilter

# Default normalized (cx, cy, rx, ry) face-blur ovals for standard 9:16 A-pose
# full-body renders (where head occupies roughly y=0.06..0.22 of frame height).
# Callers can override per-panel after visual inspection for pixel-exact alignment.
DEFAULT_FRONT_FACE_BOX = (0.50, 0.145, 0.095, 0.055)
DEFAULT_SIDE_FACE_BOX = (0.52, 0.145, 0.085, 0.055)


def blur_oval_region(
    img: Image.Image,
    *,
    cx: float,
    cy: float,
    rx: float,
    ry: float,
    blur_radius: float | None = None,
    feather_radius: float | None = None,
) -> Image.Image:
    """Apply soft feathered Gaussian blur to an oval region (normalized coords 0..1)."""
    rgb = img.convert("RGB")
    w, h = rgb.size
    radius = blur_radius if blur_radius is not None else max(12.0, min(w, h) * 0.025)
    feather = feather_radius if feather_radius is not None else max(6.0, min(w, h) * 0.012)

    blurred = rgb.filter(ImageFilter.GaussianBlur(radius=radius))
    mask = Image.new("L", (w, h), 0)
    draw = ImageDraw.Draw(mask)
    x0 = int(round((cx - rx) * w))
    y0 = int(round((cy - ry) * h))
    x1 = int(round((cx + rx) * w))
    y1 = int(round((cy + ry) * h))
    draw.ellipse((x0, y0, x1, y1), fill=255)
    mask = mask.filter(ImageFilter.GaussianBlur(radius=feather))
    return Image.composite(blurred, rgb, mask)


def compose_amiaomiao_ref_sheet(
    panel_paths: Iterable[str | Path],
    out_path: str | Path,
    *,
    target_height: int = 2048,
    padding: int = 32,
    blur_panel_boxes: dict[int, tuple[float, float, float, float]] | None = None,
    bg_color: tuple[int, int, int] = (255, 255, 255),
) -> Path:
    """Compose N standalone views side-by-side onto a pure white reference sheet.

    panel_paths order: [portrait_3x4, front_9x16, side_9x16, back_9x16].
    blur_panel_boxes maps 0-based panel index -> (cx, cy, rx, ry) normalized face oval.
    """
    paths = [Path(p) for p in panel_paths]
    if not paths:
        raise ValueError("compose_amiaomiao_ref_sheet requires at least 1 panel image")

    resized: list[Image.Image] = []
    for idx, p in enumerate(paths):
        with Image.open(p) as raw:
            img = raw.convert("RGB")
        if blur_panel_boxes and idx in blur_panel_boxes:
            cx, cy, rx, ry = blur_panel_boxes[idx]
            img = blur_oval_region(img, cx=cx, cy=cy, rx=rx, ry=ry)
        scale = target_height / img.height
        new_w = max(1, int(round(img.width * scale)))
        resized.append(img.resize((new_w, target_height), Image.Resampling.LANCZOS))

    total_w = sum(im.width for im in resized) + padding * (len(resized) + 1)
    total_h = target_height + padding * 2
    canvas = Image.new("RGB", (total_w, total_h), bg_color)

    cursor_x = padding
    for im in resized:
        canvas.paste(im, (cursor_x, padding))
        cursor_x += im.width + padding

    dst = Path(out_path)
    dst.parent.mkdir(parents=True, exist_ok=True)
    canvas.save(dst, format="PNG")
    return dst


def compose_fnoji_6panel_sheet(
    panel_paths: Iterable[str | Path],
    out_path: str | Path,
    *,
    canvas_size: int = 2048,
    gap: int = 8,
    bg_color: tuple[int, int, int] = (128, 128, 128),
) -> Path:
    """Compose a 3x2 6-panel fnoji-style character sheet onto a neutral studio canvas.

    panel_paths order (exactly 6 panels):
      Row 0: [Front Full-Body, Back Full-Body, Right-Side Full-Body]
      Row 1: [Left-Side Full-Body, Front Face Close-Up, 3/4 Side Face Close-Up]

    Each panel is aspect-preserving cover-cropped cleanly into its cell so all 6
    views share uniform scale on a square (canvas_size x canvas_size) sheet.
    """
    paths = [Path(p) for p in panel_paths]
    if len(paths) != 6:
        raise ValueError(f"compose_fnoji_6panel_sheet requires exactly 6 panels, got {len(paths)}")

    cols, rows = 3, 2
    cell_w = (canvas_size - gap * (cols + 1)) // cols
    cell_h = (canvas_size - gap * (rows + 1)) // rows
    canvas = Image.new("RGB", (canvas_size, canvas_size), bg_color)

    for idx, p in enumerate(paths):
        r, c = divmod(idx, cols)
        with Image.open(p) as raw:
            im = raw.convert("RGB")
        # Cover-fit preserving aspect ratio (center crop horizontally, slight top bias for portraits)
        scale = max(cell_w / im.width, cell_h / im.height)
        sw = max(cell_w, int(round(im.width * scale)))
        sh = max(cell_h, int(round(im.height * scale)))
        resized = im.resize((sw, sh), Image.Resampling.LANCZOS)
        left = max(0, (sw - cell_w) // 2)
        top = max(0, (sh - cell_h) // 2)
        cropped = resized.crop((left, top, left + cell_w, top + cell_h))
        x = gap + c * (cell_w + gap)
        y = gap + r * (cell_h + gap)
        canvas.paste(cropped, (x, y))

    dst = Path(out_path)
    dst.parent.mkdir(parents=True, exist_ok=True)
    canvas.save(dst, format="PNG")
    return dst

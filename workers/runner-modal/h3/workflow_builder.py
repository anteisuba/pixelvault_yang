"""Headless ComfyUI API prompt builder for MiniMax H3 (pass1 / two_pass / pass2_refine).

Replicates the core mathematical pipeline of the Amiaomiao & Xiyun H3 dual-sampling
continuation workflow using only ComfyUI v0.46.3 native nodes + headless operators
from ComfyUI-ximiao-H3-Toolbox (no UI/rgthree/Easy-Use nodes).
"""

from dataclasses import dataclass
from typing import Any

from .catalog import (
    DEFAULT_AUDIO_VAE_FILENAME,
    DEFAULT_CLIP_FILENAME,
    DEFAULT_PH3_CLIP_FILENAME,
    DEFAULT_PH3_UNET_FILENAME,
    DEFAULT_PH3_VAE_FILENAME,
    DEFAULT_UPSCALER_3D_FILENAME,
    DEFAULT_VIDEO_VAE_FILENAME,
    H3_CHECKPOINT_RECIPES,
    H3_FPS,
    H3_VALID_CONTEXT_LENGTHS,
    PH3_ASPECT_PRESETS_4MP,
    PH3_DEFAULT_SIGMAS,
    resolve_h3_dimensions,
    snap_h3_dim,
    snap_h3_frames,
)

VALID_MODES = ("pass1", "two_pass", "pass2_refine")


@dataclass(frozen=True)
class BuiltH3Workflow:
    workflow: dict[str, dict[str, Any]]
    video_node_id: str
    pass1_latent_node_id: str | None
    pass2_latent_node_id: str | None
    node_phases: dict[str, str]
    metadata: dict[str, Any]


@dataclass(frozen=True)
class BuiltPH3Workflow:
    workflow: dict[str, dict[str, Any]]
    image_node_id: str
    node_phases: dict[str, str]
    metadata: dict[str, Any]


@dataclass(frozen=True)
class BuiltRefModExtractWorkflow:
    workflow: dict[str, dict[str, Any]]
    extract_node_id: str
    node_phases: dict[str, str]
    metadata: dict[str, Any]


def _normalize_seed(seed: int | None) -> int:
    if seed is None:
        return 42
    val = int(seed)
    return max(0, min(0xFFFFFFFFFFFFFFFF, val))


def validate_ref_regions(regions: Any, count: int) -> None:
    """Each entry selects one view from a sheet or keeps the whole picture."""
    if not isinstance(regions, list) or len(regions) != count or not count:
        raise ValueError("Expected one region per reference image")
    for region in regions:
        if region is None:
            continue
        if (not isinstance(region, list) or len(region) != 4
                or any(type(v) is not int for v in region)
                or min(region[:2]) < 0 or min(region[2:]) < 1):
            raise ValueError("Reference regions must be [x, y, width, height] in pixels or null")


def _chain_loras(
    add_node,
    model_ref: list[Any],
    loras: list[dict[str, Any]],
    target_pass: str,
    phase: str,
) -> list[Any]:
    current = model_ref
    for lora in loras:
        scope = str(lora.get("pass") or "both").lower()
        if scope not in ("both", target_pass):
            continue
        filename = str(lora.get("filename") or "").strip()
        if not filename:
            continue
        strength = float(lora.get("strength", 1.0))
        if strength == 0.0:
            continue
        nid = add_node(
            "LoraLoaderModelOnly",
            {
                "model": current,
                "lora_name": filename,
                "strength_model": strength,
            },
            phase=phase,
        )
        current = [nid, 0]
    return current


def build_h3_workflow(spec: dict[str, Any]) -> BuiltH3Workflow:
    """Build a deterministic ComfyUI API workflow JSON from a normalized H3 job spec.

    Supported spec keys:
      - prompt (str, required)
      - checkpoint_id (str): key in H3_CHECKPOINT_RECIPES (default "prism_uncensored")
      - mode (str): "pass1" | "two_pass" | "pass2_refine" (default "two_pass")
      - aspect_ratio (str): "16:9" | "9:16" | "1:1" | "4:3" | "3:4" (default "16:9")
      - seconds (float): target clip duration before 17k+5 snapping (default 5.0 -> 124 frames)
      - frames (int, optional): explicit frame count (snapped to 17k+5)
      - seed (int, optional): Pass 1 seed (Pass 2 uses seed + 1 unless seed_pass2 given)
      - seed_pass2 (int, optional)
      - pass1_width / pass1_height / pass2_width / pass2_height (int, optional)
      - first_steps / second_steps / extra_steps (int, optional): override recipe defaults
      - use_sparse_attention (bool, default True): enable Sol-Attn BlockSparseAttention
      - generate_audio (bool, default True): wire audio VAE & mux stereo audio
      - job_prefix (str, default "h3_job"): prefix for ComfyUI output files
      - loras (list[dict]): [{filename, strength, pass?: "both"|"pass1"|"pass2"}]
      - ref_image_files (list[str]): basenames in /comfyui/input/ for <Picture i>
      - ref_image_regions (list, optional): one [x, y, width, height] or null per picture
      - ref_video_files (list[str]): basenames in /comfyui/input/ for <Video k> (max 3)
      - ref_audio_files (list[str]): standalone <Audio j> clips after video soundtracks (max 3)
      - use_ref_video_audio (bool, default True): also wire paired <Audio j> soundtrack from ref_video_files
      - first_frame_file (str, optional): basename in /comfyui/input/ anchored at frame 0
      - last_frame_file (str, optional): basename in /comfyui/input/ anchored at frame -1
      - parent_pass1_latent_file (str, optional): basename in /comfyui/input/
      - parent_pass2_latent_file (str, optional): basename in /comfyui/input/
      - overlap_frames (int|str, default 22): "5" | "22" | "39" | "56"
      - audio_overlap_frames (int, default 18)
      - enable_overlap_restore (bool, default True)
    """
    prompt = str(spec.get("prompt") or "").strip()
    if not prompt:
        raise ValueError("H3 workflow requires a non-empty prompt")

    mode = str(spec.get("mode") or "two_pass")
    if mode not in VALID_MODES:
        raise ValueError(f"Unsupported H3 mode {mode!r}; expected one of {VALID_MODES}")

    checkpoint_id = str(spec.get("checkpoint_id") or "prism_uncensored")
    recipe = H3_CHECKPOINT_RECIPES.get(checkpoint_id)
    if recipe is None:
        raise ValueError(
            f"Unknown H3 checkpoint_id {checkpoint_id!r}; available: {sorted(H3_CHECKPOINT_RECIPES)}"
        )

    (p1_w, p1_h), (p2_w, p2_h) = resolve_h3_dimensions(
        str(spec.get("aspect_ratio") or "16:9"),
        resolution=str(spec.get("resolution") or "standard"),
        pass1_width=spec.get("pass1_width"),
        pass1_height=spec.get("pass1_height"),
        pass2_width=spec.get("pass2_width"),
        pass2_height=spec.get("pass2_height"),
    )

    if spec.get("frames") is not None:
        frames = snap_h3_frames(float(spec["frames"]) / H3_FPS)
    else:
        frames = snap_h3_frames(float(spec.get("seconds", 5.0)))

    seed_p1 = _normalize_seed(spec.get("seed"))
    seed_p2 = _normalize_seed(
        spec.get("seed_pass2") if spec.get("seed_pass2") is not None else seed_p1 + 1
    )

    first_steps = int(spec.get("first_steps") or recipe.first_steps)
    second_steps = int(spec.get("second_steps") or recipe.second_steps)
    extra_steps = int(
        spec["extra_steps"] if spec.get("extra_steps") is not None else recipe.extra_steps
    )
    use_sparse_attention = bool(spec.get("use_sparse_attention", True))
    generate_audio = bool(spec.get("generate_audio", True))
    job_prefix = str(spec.get("job_prefix") or "h3_job").strip("/")
    loras = list(spec.get("loras") or [])
    ref_image_files = [str(f) for f in (spec.get("ref_image_files") or []) if f]
    ref_video_files = [str(f) for f in (spec.get("ref_video_files") or []) if f]
    ref_audio_files = spec.get("ref_audio_files") or []
    if (not isinstance(ref_audio_files, list) or len(ref_audio_files) > 3
            or any(not isinstance(f, str) or not f.strip() for f in ref_audio_files)):
        raise ValueError("ref_audio_files must contain up to three audio filenames")
    use_ref_video_audio = bool(spec.get("use_ref_video_audio", True))
    first_frame_file = spec.get("first_frame_file") or None
    last_frame_file = spec.get("last_frame_file") or None
    parent_p1_file = spec.get("parent_pass1_latent_file") or None
    parent_p2_file = spec.get("parent_pass2_latent_file") or None
    enable_overlap_restore = bool(spec.get("enable_overlap_restore", True))

    overlap_str = str(spec.get("overlap_frames", "22"))
    if overlap_str not in H3_VALID_CONTEXT_LENGTHS:
        raise ValueError(
            f"Invalid overlap_frames {overlap_str!r}; must be one of {H3_VALID_CONTEXT_LENGTHS}"
        )
    audio_overlap_frames = int(spec.get("audio_overlap_frames", 18))

    if mode == "pass2_refine" and not parent_p1_file:
        raise ValueError("mode='pass2_refine' requires parent_pass1_latent_file")

    workflow: dict[str, dict[str, Any]] = {}
    node_phases: dict[str, str] = {}
    seq = 0

    def add_node(class_type: str, inputs: dict[str, Any], *, phase: str) -> str:
        nonlocal seq
        seq += 1
        nid = str(seq)
        workflow[nid] = {"class_type": class_type, "inputs": inputs}
        node_phases[nid] = phase
        return nid

    # ── 1. Core Model Loaders ───────────────────────────────────────
    unet_id = add_node(
        "UNETLoader",
        {"unet_name": recipe.unet_filename, "weight_dtype": "default"},
        phase="loading_models",
    )
    clip_id = add_node(
        "CLIPLoader",
        {
            "clip_name": str(spec.get("clip_filename") or DEFAULT_CLIP_FILENAME),
            "type": "minimax",
            "device": "default",
        },
        phase="loading_models",
    )
    video_vae_id = add_node(
        "VAELoader",
        {"vae_name": str(spec.get("video_vae_filename") or DEFAULT_VIDEO_VAE_FILENAME)},
        phase="loading_models",
    )
    audio_vae_id = add_node(
        "VAELoader",
        {"vae_name": str(spec.get("audio_vae_filename") or DEFAULT_AUDIO_VAE_FILENAME)},
        phase="loading_models",
    )

    # ── 2. Base Model Patch Chain (Turbo LoRA -> SigmaShift -> Sol-Attn) ──
    base_model: list[Any] = [unet_id, 0]
    if recipe.needs_turbo_lora:
        turbo_id = add_node(
            "LoraLoaderModelOnly",
            {
                "model": base_model,
                "lora_name": recipe.turbo_lora_filename,
                "strength_model": recipe.turbo_strength,
            },
            phase="loading_models",
        )
        base_model = [turbo_id, 0]

    shift_id = add_node(
        "MiniMaxH3SigmaShift",
        {
            "model": base_model,
            "shift_video": recipe.shift_video,
            "shift_audio": recipe.shift_audio,
        },
        phase="loading_models",
    )
    base_model = [shift_id, 0]

    attention_backend = (
        spec["attention_backend"]
        if "attention_backend" in spec
        else recipe.attention_backend
    )
    if attention_backend:
        attn_id = add_node(
            "ModelAttentionBackend",
            {
                "model": base_model,
                "attention": str(attention_backend),
            },
            phase="loading_models",
        )
        base_model = [attn_id, 0]

    if use_sparse_attention:
        sparse_tau = float(
            spec["sparse_tau"] if spec.get("sparse_tau") is not None else recipe.sparse_tau
        )
        sparse_end_percent = float(
            spec["sparse_end_percent"]
            if spec.get("sparse_end_percent") is not None
            else recipe.sparse_end_percent
        )
        sparse_id = add_node(
            "BlockSparseAttention",
            {
                "model": base_model,
                "selection": "sol-attn",
                "selection.tau": sparse_tau,
                "start_percent": 0.2,
                "end_percent": sparse_end_percent,
                "dense_blocks": "0-2,-1",
                "min_tokens": 12288,
                "extra_tokens": 256,
                "sink_conditioning": "exact_kv_and_rows",
                "verbose": False,
            },
            phase="loading_models",
        )
        base_model = [sparse_id, 0]

    # ── 3. Shared Reference Media Loaders ───────────────────────────
    ref_image_refs: list[list[Any]] = []
    regions = spec.get("ref_image_regions")
    if regions is not None:
        validate_ref_regions(regions, len(ref_image_files))
    for index, filename in enumerate(ref_image_files[:9]):
        img_id = add_node("LoadImage", {"image": filename}, phase="encoding_prompt")
        if regions is not None and regions[index] is not None:
            x, y, width, height = regions[index]
            box_id = add_node(
                "PrimitiveBoundingBox", {"x": x, "y": y, "width": width, "height": height},
                phase="encoding_prompt",
            )
            img_id = add_node(
                "ImageCropV2", {"image": [img_id, 0], "crop_region": [box_id, 0]},
                phase="encoding_prompt",
            )
        ref_image_refs.append([img_id, 0])

    # LoadVideo -> GetVideoComponents extracts 24fps IMAGE frames [0] + AUDIO [1]
    # required by MiniMaxH3ReferenceToVideo's ref_videos / ref_video_audios slots.
    ref_video_refs: list[tuple[list[Any], list[Any]]] = []
    for filename in ref_video_files[:3]:
        vid_id = add_node("LoadVideo", {"file": filename}, phase="encoding_prompt")
        comp_id = add_node(
            "GetVideoComponents",
            {"video": [vid_id, 0]},
            phase="encoding_prompt",
        )
        ref_video_refs.append(([comp_id, 0], [comp_id, 1]))

    # Standalone voice references are conditioning only. They do not replace
    # the continuation's audio context or the final generated soundtrack.
    ref_audio_refs = [
        [add_node("LoadAudio", {"audio": filename}, phase="encoding_prompt"), 0]
        for filename in ref_audio_files
    ]

    first_frame_ref = (
        [add_node("LoadImage", {"image": first_frame_file}, phase="encoding_prompt"), 0]
        if first_frame_file
        else None
    )
    last_frame_ref = (
        [add_node("LoadImage", {"image": last_frame_file}, phase="encoding_prompt"), 0]
        if last_frame_file
        else None
    )

    ref_image_size = str(spec.get("ref_image_size") or "max")
    if ref_image_size not in ("match", "max"):
        raise ValueError(f"Invalid ref_image_size {ref_image_size!r}; expected 'match' or 'max'")

    # Optional ComfyUI-MiniMaxH3Mod (RefMod) loader (up to 8 slots)
    raw_refmods = spec.get("refmods") or []
    refmods: list[dict[str, Any]] = [
        r for r in raw_refmods if isinstance(r, dict) and str(r.get("name") or "").strip()
    ][:8]
    refmod_default_ret = float(spec.get("refmod_retention", 1.0))
    refmod_ret_p1 = float(spec.get("refmod_retention_pass1", refmod_default_ret))
    refmod_ret_p2 = float(spec.get("refmod_retention_pass2", refmod_default_ret))
    refmod_max_tokens = int(spec.get("refmod_max_total_tokens") or 0)
    refmod_active = bool(refmods) and (
        (mode in ("pass1", "two_pass") and refmod_ret_p1 > 0.0)
        or (mode in ("two_pass", "pass2_refine") and refmod_ret_p2 > 0.0)
    )
    refmod_loader_id: str | None = None
    if refmod_active:
        loader_inputs: dict[str, Any] = {
            "show_info": True,
            "max_total_tokens": refmod_max_tokens,
        }
        for slot_idx in range(1, 9):
            if slot_idx <= len(refmods):
                entry = refmods[slot_idx - 1]
                loader_inputs[f"mod_{slot_idx}"] = str(entry["name"]).strip()
                loader_inputs[f"strength_{slot_idx}"] = float(entry.get("strength", 1.0))
                loader_inputs[f"copies_{slot_idx}"] = max(1, min(10, int(entry.get("copies", 1))))
                loader_inputs[f"components_{slot_idx}"] = str(entry.get("components") or "All")
                loader_inputs[f"visual_strength_{slot_idx}"] = float(entry.get("visual_strength", 1.0))
                loader_inputs[f"audio_strength_{slot_idx}"] = float(entry.get("audio_strength", 1.0))
            else:
                loader_inputs[f"mod_{slot_idx}"] = "(none)"
                loader_inputs[f"strength_{slot_idx}"] = 1.0
                loader_inputs[f"copies_{slot_idx}"] = 1
                loader_inputs[f"components_{slot_idx}"] = "All"
                loader_inputs[f"visual_strength_{slot_idx}"] = 1.0
                loader_inputs[f"audio_strength_{slot_idx}"] = 1.0
        refmod_loader_id = add_node(
            "MiniMaxH3RefModsLoader",
            loader_inputs,
            phase="loading_models",
        )

    def apply_refmods(positive_ref: list[Any], retention_val: float, phase: str) -> list[Any]:
        if refmod_loader_id is None or float(retention_val) <= 0.0:
            return positive_ref
        apply_id = add_node(
            "MiniMaxH3RefModApply",
            {
                "conditioning": positive_ref,
                "mods": [refmod_loader_id, 0],
                "override": bool(spec.get("refmod_override", False)),
                "retention": max(0.0, min(1.0, float(retention_val))),
                "curve_direction": str(spec.get("refmod_curve_direction") or "constant"),
                "scramble_seed": int(spec.get("refmod_scramble_seed", -1)),
                "curve_shape": str(spec.get("refmod_curve_shape") or "linear"),
                "curve_value": max(0.0, min(1.0, float(spec.get("refmod_curve_value", 1.0)))),
                "graph_preset": "(none)",
                "scramble_mode": "shuffle",
                "scramble_keep": 1,
                "max_total_tokens": refmod_max_tokens,
                "save_preset_as": "",
            },
            phase=phase,
        )
        return [apply_id, 0]

    def build_conditioning(width: int, height: int) -> tuple[list[Any], list[Any]]:
        r2v_inputs: dict[str, Any] = {
            "clip": [clip_id, 0],
            "vae": [video_vae_id, 0],
            "audio_vae": [audio_vae_id, 0],
            "prompt": prompt,
            "width": width,
            "height": height,
            "length": frames,
            "ref_image_size": ref_image_size,
        }
        for idx, ref in enumerate(ref_image_refs):
            r2v_inputs[f"ref_images.ref_image_{idx}"] = ref
        for idx, (vid_frames_ref, vid_audio_ref) in enumerate(ref_video_refs):
            r2v_inputs[f"ref_videos.ref_video_{idx}"] = vid_frames_ref
            if use_ref_video_audio:
                r2v_inputs[f"ref_video_audios.ref_video_audio_{idx}"] = vid_audio_ref
        for idx, ref in enumerate(ref_audio_refs):
            r2v_inputs[f"ref_audios.ref_audio_{idx}"] = ref

        r2v_id = add_node("MiniMaxH3ReferenceToVideo", r2v_inputs, phase="encoding_prompt")
        positive: list[Any] = [r2v_id, 0]
        latent: list[Any] = [r2v_id, 1]

        if first_frame_ref is not None:
            g_id = add_node(
                "MiniMaxH3AddGuide",
                {
                    "positive": positive,
                    "vae": [video_vae_id, 0],
                    "latent": latent,
                    "image": first_frame_ref,
                    "frame_idx": 0,
                },
                phase="encoding_prompt",
            )
            positive = [g_id, 0]

        if last_frame_ref is not None:
            g_id = add_node(
                "MiniMaxH3AddGuide",
                {
                    "positive": positive,
                    "vae": [video_vae_id, 0],
                    "latent": latent,
                    "image": last_frame_ref,
                    "frame_idx": -1,
                },
                phase="encoding_prompt",
            )
            positive = [g_id, 0]

        return positive, latent

    # ── 4. Two-Pass Sigma Schedule (shared schedule for Pass 1 & Pass 2) ──
    sigmas_id = add_node(
        "AmiaomiaoH3_TwoPassSigmas",
        {
            "model": base_model,
            "scheduler": recipe.scheduler,
            "first_steps": first_steps,
            "second_steps": second_steps,
            "extra_steps": extra_steps,
            "start_at_sigma": recipe.start_at_sigma,
            "end_at_sigma": 0.0,
            "spacing": "cosine",
        },
        phase="loading_models",
    )

    sampler_id = add_node(
        "KSamplerSelect", {"sampler_name": recipe.sampler_name}, phase="loading_models"
    )

    pass1_latent_node_id: str | None = None
    pass2_latent_node_id: str | None = None

    # ── 5. Pass 1 Sampling (for pass1 & two_pass) ───────────────────
    pass1_final_latent: list[Any]
    pass1_base_positive_for_reuse: list[Any] | None = None
    pass1_positive_for_reuse: list[Any] | None = None
    final_trim_frames: int | list[Any] = 0

    if mode in ("pass1", "two_pass"):
        p1_model = _chain_loras(add_node, base_model, loras, "pass1", phase="pass1_sampling")
        p1_base_positive, p1_empty_latent = build_conditioning(p1_w, p1_h)
        pass1_base_positive_for_reuse = p1_base_positive
        p1_positive = apply_refmods(p1_base_positive, refmod_ret_p1, phase="encoding_prompt")
        pass1_positive_for_reuse = p1_positive

        p1_loaded_ctx: list[Any] | None = None
        p1_trim_frames: int | list[Any] = 0
        if parent_p1_file:
            load_p1_id = add_node(
                "AmiaomiaoH3_MiniMaxH3MotionContextLoadLatentClipStream",
                {
                    "latent_path": parent_p1_file,
                    "clip_index": 1,
                    "stock_format": False,
                    "folder": "input",
                },
                phase="pass1_sampling",
            )
            p1_loaded_ctx = [load_p1_id, 0]
            mc_p1_id = add_node(
                "AmiaomiaoH3_MiniMaxH3MotionContextClipStream",
                {
                    "conditioning": p1_positive,
                    "vae": [video_vae_id, 0],
                    "latent": p1_empty_latent,
                    "context_length": overlap_str,
                    "audio_context_length": audio_overlap_frames,
                    "context_latent": p1_loaded_ctx,
                    "audio_vae": [audio_vae_id, 0],
                    "enable_audio_context": generate_audio,
                },
                phase="pass1_sampling",
            )
            p1_positive = [mc_p1_id, 0]
            p1_trim_frames = [mc_p1_id, 1]

        p1_guider = add_node(
            "BasicGuider",
            {"model": p1_model, "conditioning": p1_positive},
            phase="pass1_sampling",
        )
        p1_noise = add_node(
            "RandomNoise", {"noise_seed": seed_p1}, phase="pass1_sampling"
        )
        p1_sampled = add_node(
            "SamplerCustomAdvanced",
            {
                "noise": [p1_noise, 0],
                "guider": [p1_guider, 0],
                "sampler": [sampler_id, 0],
                "sigmas": [sigmas_id, 0],
                "latent_image": p1_empty_latent,
            },
            phase="pass1_sampling",
        )
        # Pass 1 stops at the split boundary sigma (e.g. ~0.7), NOT sigma=0:
        # slot 0 (`output`) still contains ~70% noise, while slot 1 (`denoised_output`)
        # is the clean x0 prediction required by 3D Latent Upscaler, VAE decode, and
        # saved Pass 1 latent (matches Amiaomiao Subgraph 一采 origin_slot=1).
        pass1_final_latent = [p1_sampled, 1]

        if p1_loaded_ctx is not None and enable_overlap_restore:
            p1_restore = add_node(
                "AmiaomiaoH3_MiniMaxH3OverlapRestoreClipStream",
                {
                    "samples": pass1_final_latent,
                    "trim_frames": p1_trim_frames,
                    "enabled": True,
                    "context_latent": p1_loaded_ctx,
                },
                phase="pass1_sampling",
            )
            pass1_final_latent = [p1_restore, 0]

        pass1_latent_node_id = add_node(
            "AmiaomiaoH3_MiniMaxH3MotionContextSaveLatentClipStream",
            {
                "latent": pass1_final_latent,
                "filename_prefix": f"{job_prefix}/pass1",
                "clip_index": 1,
            },
            phase="pass1_sampling",
        )
        final_latent_to_decode = pass1_final_latent
        final_trim_frames = p1_trim_frames
    else:
        # mode == "pass2_refine": load previously saved Pass 1 AV latent as stock H3 latent
        load_p1_stock = add_node(
            "AmiaomiaoH3_MiniMaxH3MotionContextLoadLatentClipStream",
            {
                "latent_path": parent_p1_file,
                "clip_index": 1,
                "stock_format": True,
                "folder": "input",
            },
            phase="upscaling_3d",
        )
        pass1_final_latent = [load_p1_stock, 0]

    # ── 6. Pass 2 Upscale + Refine (for two_pass & pass2_refine) ────
    if mode in ("two_pass", "pass2_refine"):
        upscaler_id = add_node(
            "LatentUpscaleModelLoader",
            {"model_name": str(spec.get("upscaler_filename") or DEFAULT_UPSCALER_3D_FILENAME)},
            phase="upscaling_3d",
        )
        template_p2_id = add_node(
            "EmptyMiniMaxH3LatentAV",
            {"width": p2_w, "height": p2_h, "length": frames},
            phase="upscaling_3d",
        )
        # Keyframe guides (first/last frame) encode resolution-matched video latents
        # that SecondPassPrepare validates against Pass 2 dimensions, so rebuild
        # conditioning at Pass 2 size whenever keyframe guides are attached.
        needs_p2_reencode = (
            pass1_base_positive_for_reuse is None
            or first_frame_ref is not None
            or last_frame_ref is not None
        )
        if not needs_p2_reencode:
            if refmod_loader_id is not None and refmod_ret_p2 != refmod_ret_p1:
                p2_positive = apply_refmods(
                    pass1_base_positive_for_reuse, refmod_ret_p2, phase="upscaling_3d"
                )
            else:
                assert pass1_positive_for_reuse is not None
                p2_positive = pass1_positive_for_reuse
        else:
            p2_base_positive, _ = build_conditioning(p2_w, p2_h)
            p2_positive = apply_refmods(p2_base_positive, refmod_ret_p2, phase="upscaling_3d")

        p2_loaded_ctx: list[Any] | None = None
        p2_trim_frames: int | list[Any] = 0
        if parent_p2_file:
            load_p2_id = add_node(
                "AmiaomiaoH3_MiniMaxH3MotionContextLoadLatentClipStream",
                {
                    "latent_path": parent_p2_file,
                    "clip_index": 1,
                    "stock_format": False,
                    "folder": "input",
                },
                phase="upscaling_3d",
            )
            p2_loaded_ctx = [load_p2_id, 0]
            mc_p2_id = add_node(
                "AmiaomiaoH3_MiniMaxH3MotionContextClipStream",
                {
                    "conditioning": p2_positive,
                    "vae": [video_vae_id, 0],
                    "latent": [template_p2_id, 0],
                    "context_length": overlap_str,
                    "audio_context_length": audio_overlap_frames,
                    "context_latent": p2_loaded_ctx,
                    "audio_vae": [audio_vae_id, 0],
                    "enable_audio_context": generate_audio,
                },
                phase="upscaling_3d",
            )
            p2_positive = [mc_p2_id, 0]
            p2_trim_frames = [mc_p2_id, 1]

        prep_id = add_node(
            "AmiaomiaoH3_SecondPassPrepare",
            {
                "upscale_model": [upscaler_id, 0],
                "first_pass": pass1_final_latent,
                "template": [template_p2_id, 0],
                "positive": p2_positive,
                "audio_policy": "auto",
                "second_pass_audio_source": "legacy_policy",
                "second_pass_audio_strength": 0.0,
            },
            phase="upscaling_3d",
        )

        p2_model = _chain_loras(add_node, base_model, loras, "pass2", phase="pass2_sampling")
        p2_guider = add_node(
            "BasicGuider",
            {"model": p2_model, "conditioning": [prep_id, 1]},
            phase="pass2_sampling",
        )
        p2_noise = add_node(
            "RandomNoise", {"noise_seed": seed_p2}, phase="pass2_sampling"
        )
        p2_sampled = add_node(
            "SamplerCustomAdvanced",
            {
                "noise": [p2_noise, 0],
                "guider": [p2_guider, 0],
                "sampler": [sampler_id, 0],
                "sigmas": [sigmas_id, 1],
                "latent_image": [prep_id, 0],
            },
            phase="pass2_sampling",
        )
        pass2_final_latent: list[Any] = [p2_sampled, 0]

        if p2_loaded_ctx is not None and enable_overlap_restore:
            p2_restore = add_node(
                "AmiaomiaoH3_MiniMaxH3OverlapRestoreClipStream",
                {
                    "samples": pass2_final_latent,
                    "trim_frames": p2_trim_frames,
                    "enabled": True,
                    "context_latent": p2_loaded_ctx,
                },
                phase="pass2_sampling",
            )
            pass2_final_latent = [p2_restore, 0]

        pass2_latent_node_id = add_node(
            "AmiaomiaoH3_MiniMaxH3MotionContextSaveLatentClipStream",
            {
                "latent": pass2_final_latent,
                "filename_prefix": f"{job_prefix}/pass2",
                "clip_index": 1,
            },
            phase="pass2_sampling",
        )
        final_latent_to_decode = pass2_final_latent
        final_trim_frames = p2_trim_frames

    # ── 7. Decode AV + Trim Overlap + Encode H.264 MP4 ──────────────
    decode_video_id = add_node(
        "VAEDecode",
        {"samples": final_latent_to_decode, "vae": [video_vae_id, 0]},
        phase="decoding_video",
    )

    trim_inputs: dict[str, Any] = {
        "images": [decode_video_id, 0],
        "trim_frames": final_trim_frames,
        "fps": H3_FPS,
        "match_tail": True,
        "frames_cap": 0,
    }
    if generate_audio:
        decode_audio_id = add_node(
            "VAEDecodeAudio",
            {"samples": final_latent_to_decode, "vae": [audio_vae_id, 0]},
            phase="decoding_video",
        )
        trim_inputs["audio"] = [decode_audio_id, 0]

    trim_id = add_node(
        "AmiaomiaoH3_MiniMaxH3MotionContextTrimClipStream",
        trim_inputs,
        phase="decoding_video",
    )

    create_video_inputs: dict[str, Any] = {
        "images": [trim_id, 0],
        "fps": H3_FPS,
    }
    if generate_audio:
        create_video_inputs["audio"] = [trim_id, 1]

    create_video_id = add_node("CreateVideo", create_video_inputs, phase="encoding_video")
    save_video_id = add_node(
        "SaveVideo",
        {
            "video": [create_video_id, 0],
            "filename_prefix": f"{job_prefix}/output",
            "format": "mp4",
            "format.codec": "h264",
            "format.codec.encoding": "re-encode",
            "format.codec.encoding.crf": 18.0,
        },
        phase="encoding_video",
    )

    out_w, out_h = (p1_w, p1_h) if mode == "pass1" else (p2_w, p2_h)
    return BuiltH3Workflow(
        workflow=workflow,
        video_node_id=save_video_id,
        pass1_latent_node_id=pass1_latent_node_id,
        pass2_latent_node_id=pass2_latent_node_id,
        node_phases=node_phases,
        metadata={
            "checkpointId": checkpoint_id,
            "unetFilename": recipe.unet_filename,
            "mode": mode,
            "width": out_w,
            "height": out_h,
            "pass1Width": p1_w,
            "pass1Height": p1_h,
            "pass2Width": p2_w,
            "pass2Height": p2_h,
            "frames": frames,
            "fps": H3_FPS,
            "seed": seed_p1,
            "seedPass2": seed_p2,
            "hasParentContinuation": bool(
                parent_p2_file if mode in ("two_pass", "pass2_refine") else parent_p1_file
            ),
            "overlapFrames": int(overlap_str),
            "refmodCount": len(refmods),
            "refmodNames": [str(r["name"]).strip() for r in refmods],
        },
    )


def build_ph3_image_workflow(spec: dict[str, Any]) -> BuiltPH3Workflow:
    """Build a deterministic ComfyUI API workflow for PrunaAI P-H3-Image (P-Image-OSS).

    Uses only native ComfyUI v0.46.3 nodes (UNETLoader -> MiniMaxH3SigmaShift(1,1)
    -> ModelAttentionBackend -> PH3ImageConditioning -> ManualSigmas 8-step grid
    -> SamplerCustomAdvanced -> VAEDecode -> SaveImage).

    Note: PH3ImageConditioning uses 1-indexed autogrow slots (`images.image_1` ..
    `images.image_9`) and passes prompts starting with `subject_definitions:` or
    `Edit <Picture N>` verbatim without prepending `Edit <Picture 1>. `.
    """
    prompt = str(spec.get("prompt") or "").strip()
    if not prompt:
        raise ValueError("PH3 workflow requires a non-empty prompt")

    aspect_ratio = str(spec.get("aspect_ratio") or "9:16")
    preset_w, preset_h = PH3_ASPECT_PRESETS_4MP.get(aspect_ratio, PH3_ASPECT_PRESETS_4MP["9:16"])
    width = snap_h3_dim(int(spec["width"])) if spec.get("width") else preset_w
    height = snap_h3_dim(int(spec["height"])) if spec.get("height") else preset_h
    seed = _normalize_seed(spec.get("seed"))
    job_prefix = str(spec.get("job_prefix") or "ph3_job").strip("/")
    ref_image_files = [str(f) for f in (spec.get("ref_image_files") or []) if f]
    sigmas = str(spec.get("sigmas") or PH3_DEFAULT_SIGMAS)
    attention_backend = (
        spec["attention_backend"]
        if "attention_backend" in spec
        else "comfy kitchen attention"
    )

    workflow: dict[str, dict[str, Any]] = {}
    node_phases: dict[str, str] = {}
    seq = 0

    def add_node(class_type: str, inputs: dict[str, Any], *, phase: str) -> str:
        nonlocal seq
        seq += 1
        nid = str(seq)
        workflow[nid] = {"class_type": class_type, "inputs": inputs}
        node_phases[nid] = phase
        return nid

    unet_id = add_node(
        "UNETLoader",
        {
            "unet_name": str(spec.get("unet_filename") or DEFAULT_PH3_UNET_FILENAME),
            "weight_dtype": "default",
        },
        phase="loading_models",
    )
    clip_id = add_node(
        "CLIPLoader",
        {
            "clip_name": str(spec.get("clip_filename") or DEFAULT_PH3_CLIP_FILENAME),
            "type": "minimax",
            "device": "default",
        },
        phase="loading_models",
    )
    vae_id = add_node(
        "VAELoader",
        {"vae_name": str(spec.get("vae_filename") or DEFAULT_PH3_VAE_FILENAME)},
        phase="loading_models",
    )

    # P-H3-Image requires ModelSamplingMiniMaxH3 at shift_video=1.0, shift_audio=1.0
    model_ref: list[Any] = [
        add_node(
            "MiniMaxH3SigmaShift",
            {"model": [unet_id, 0], "shift_video": 1.0, "shift_audio": 1.0},
            phase="loading_models",
        ),
        0,
    ]
    if attention_backend:
        model_ref = [
            add_node(
                "ModelAttentionBackend",
                {"model": model_ref, "attention": str(attention_backend)},
                phase="loading_models",
            ),
            0,
        ]

    cond_inputs: dict[str, Any] = {
        "clip": [clip_id, 0],
        "vae": [vae_id, 0],
        "prompt": prompt,
        "width": width,
        "height": height,
    }
    for idx, filename in enumerate(ref_image_files[:9], start=1):
        img_id = add_node("LoadImage", {"image": filename}, phase="encoding_prompt")
        cond_inputs[f"images.image_{idx}"] = [img_id, 0]

    cond_id = add_node("PH3ImageConditioning", cond_inputs, phase="encoding_prompt")
    sigmas_id = add_node("ManualSigmas", {"sigmas": sigmas}, phase="sampling")
    sampler_id = add_node("KSamplerSelect", {"sampler_name": "euler"}, phase="sampling")
    guider_id = add_node(
        "BasicGuider",
        {"model": model_ref, "conditioning": [cond_id, 0]},
        phase="sampling",
    )
    noise_id = add_node("RandomNoise", {"noise_seed": seed}, phase="sampling")
    sampled_id = add_node(
        "SamplerCustomAdvanced",
        {
            "noise": [noise_id, 0],
            "guider": [guider_id, 0],
            "sampler": [sampler_id, 0],
            "sigmas": [sigmas_id, 0],
            "latent_image": [cond_id, 1],
        },
        phase="sampling",
    )
    decode_id = add_node(
        "VAEDecode",
        {"samples": [sampled_id, 0], "vae": [vae_id, 0]},
        phase="decoding_image",
    )
    save_id = add_node(
        "SaveImage",
        {"images": [decode_id, 0], "filename_prefix": f"{job_prefix}/ph3"},
        phase="saving_image",
    )

    return BuiltPH3Workflow(
        workflow=workflow,
        image_node_id=save_id,
        node_phases=node_phases,
        metadata={
            "model": "p-h3-image",
            "width": width,
            "height": height,
            "seed": seed,
            "refImageCount": min(len(ref_image_files), 9),
        },
    )


def build_refmod_extract_workflow(spec: dict[str, Any]) -> BuiltRefModExtractWorkflow:
    """Build a headless ComfyUI workflow to extract a MiniMax H3 RefMod (.safetensors).

    Uses only the H3 Video VAE + MiniMaxH3RefModExtract (no diffusion model loaded),
    saving the extracted reference latent directly into ComfyUI's registered refmods root.
    """
    name = str(spec.get("name") or "").strip()
    if not name:
        raise ValueError("RefMod extract workflow requires a non-empty 'name'")

    ref_image_files = [str(f) for f in (spec.get("ref_image_files") or []) if f]
    ref_video_files = [str(f) for f in (spec.get("ref_video_files") or []) if f]
    if not ref_image_files and not ref_video_files:
        raise ValueError("RefMod extract workflow requires at least one ref_image_files or ref_video_files entry")

    mode = str(spec.get("mode") or "Full Reference")
    if mode not in ("Full Reference", "Compressed Reference", "encode", "training"):
        raise ValueError(f"Unsupported RefMod extract mode {mode!r}")

    concept_type = str(spec.get("concept_type") or "identity")
    ref_resolution = int(spec.get("ref_resolution", 1024))
    pool_h = int(spec.get("pool_h", 16))
    pool_w = int(spec.get("pool_w", 16))
    latent_frames = int(spec.get("latent_frames", 22))
    identity_steps = int(spec.get("identity", 0 if mode in ("Full Reference", "encode") else 500))
    merge = bool(spec.get("merge", False))
    motion_only = bool(spec.get("motion_only", False))
    multiplier = max(1, min(10, int(spec.get("multiplier", 1))))
    max_tokens = max(0, int(spec.get("max_tokens", 0)))
    image_refs = str(spec.get("image_refs") or "separate")
    if image_refs not in ("separate", "stack"):
        raise ValueError(f"Invalid image_refs {image_refs!r}; expected 'separate' or 'stack'")
    subfolder = str(spec.get("subfolder") or "").strip()
    description = str(spec.get("description") or "").strip()
    save = bool(spec.get("save", True))

    workflow: dict[str, dict[str, Any]] = {}
    node_phases: dict[str, str] = {}
    seq = 0

    def add_node(class_type: str, inputs: dict[str, Any], *, phase: str) -> str:
        nonlocal seq
        seq += 1
        nid = str(seq)
        workflow[nid] = {"class_type": class_type, "inputs": inputs}
        node_phases[nid] = phase
        return nid

    vae_id = add_node(
        "VAELoader",
        {"vae_name": str(spec.get("video_vae_filename") or DEFAULT_VIDEO_VAE_FILENAME)},
        phase="loading_models",
    )

    extract_inputs: dict[str, Any] = {
        "name": name,
        "mode": mode,
        "concept_type": concept_type,
        "background_retention": float(spec.get("background_retention", 0.0)),
        "vae": [vae_id, 0],
        "ref_resolution": ref_resolution,
        "pool_h": pool_h,
        "pool_w": pool_w,
        "latent_frames": latent_frames,
        "identity": identity_steps,
        "merge": merge,
        "motion_only": motion_only,
        "multiplier": multiplier,
        "max_tokens": max_tokens,
        "extraction_preset": str(spec.get("extraction_preset") or "manual"),
        "subfolder": subfolder,
        "description": description,
        "save": save,
        "budget_policy": str(spec.get("budget_policy") or "truncate"),
        "image_refs": image_refs,
    }

    for idx, filename in enumerate(ref_image_files[:16], start=1):
        img_id = add_node("LoadImage", {"image": filename}, phase="encoding_refmod")
        extract_inputs[f"refs_image.ref_image_{idx}"] = [img_id, 0]

    for idx, filename in enumerate(ref_video_files[:8], start=1):
        vid_id = add_node("LoadVideo", {"file": filename}, phase="encoding_refmod")
        comp_id = add_node(
            "GetVideoComponents",
            {"video": [vid_id, 0]},
            phase="encoding_refmod",
        )
        extract_inputs[f"refs_video.ref_video_{idx}"] = [comp_id, 0]

    extract_id = add_node("MiniMaxH3RefModExtract", extract_inputs, phase="encoding_refmod")

    return BuiltRefModExtractWorkflow(
        workflow=workflow,
        extract_node_id=extract_id,
        node_phases=node_phases,
        metadata={
            "name": name,
            "subfolder": subfolder,
            "mode": mode,
            "conceptType": concept_type,
            "refResolution": ref_resolution,
            "latentFrames": latent_frames,
            "imageRefs": image_refs,
            "refImageCount": min(len(ref_image_files), 16),
            "refVideoCount": min(len(ref_video_files), 8),
        },
    )

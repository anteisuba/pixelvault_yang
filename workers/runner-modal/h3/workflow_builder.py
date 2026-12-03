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
    DEFAULT_UPSCALER_3D_FILENAME,
    DEFAULT_VIDEO_VAE_FILENAME,
    H3_CHECKPOINT_RECIPES,
    H3_FPS,
    H3_VALID_CONTEXT_LENGTHS,
    resolve_h3_dimensions,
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


def _normalize_seed(seed: int | None) -> int:
    if seed is None:
        return 42
    val = int(seed)
    return max(0, min(0xFFFFFFFFFFFFFFFF, val))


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

    if use_sparse_attention:
        sparse_id = add_node(
            "BlockSparseAttention",
            {
                "model": base_model,
                "selection": "sol-attn",
                "selection.tau": recipe.sparse_tau,
                "start_percent": 0.2,
                "end_percent": 1.0,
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
    for filename in ref_image_files[:9]:
        img_id = add_node("LoadImage", {"image": filename}, phase="encoding_prompt")
        ref_image_refs.append([img_id, 0])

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
    pass1_positive_for_reuse: list[Any] | None = None
    final_trim_frames: int | list[Any] = 0

    if mode in ("pass1", "two_pass"):
        p1_model = _chain_loras(add_node, base_model, loras, "pass1", phase="pass1_sampling")
        p1_positive, p1_empty_latent = build_conditioning(p1_w, p1_h)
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
            pass1_positive_for_reuse is None
            or first_frame_ref is not None
            or last_frame_ref is not None
        )
        if not needs_p2_reencode:
            p2_positive = pass1_positive_for_reuse
        else:
            p2_positive, _ = build_conditioning(p2_w, p2_h)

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
        },
    )

"""Pinned HuggingFace assets, checkpoint recipes, and geometry helpers for MiniMax H3.

All revisions and LFS SHA-256 digests were verified live against HuggingFace API
on 2026-12-03. See docs/design/minimax-h3-modal-runner.md.
"""

from dataclasses import dataclass

COMFYUI_H3_COMMIT = "cab5f4e13b83c58482cd514afb22ca925e117638"  # v0.46.3
XIMIAO_TOOLBOX_REPO = "https://github.com/AraneaQwQ/ComfyUI-ximiao-H3-Toolbox.git"
XIMIAO_TOOLBOX_COMMIT = "fa0db970dbab529170dc9128012ceaeed0ca38a1"
REFMOD_REPO = "https://github.com/Luisacaotica/ComfyUI-MiniMaxH3Mod.git"
REFMOD_COMMIT = "54f93eb6569fe35c9303e9bceb1c8b66c5722bbf"  # v0.2.6+ main

H3_FPS = 24.0
H3_FRAME_GRID_BASE = 5
H3_FRAME_GRID_STEP = 17
H3_DIM_MULTIPLE = 32
H3_VALID_CONTEXT_LENGTHS = ("5", "22", "39", "56")


@dataclass(frozen=True)
class H3Asset:
    id: str
    target_dir: str
    filename: str
    repo: str
    revision: str
    repo_path: str
    sha256: str
    size_bytes: int

    @property
    def url(self) -> str:
        return f"https://huggingface.co/{self.repo}/resolve/{self.revision}/{self.repo_path}"


# All paths live under /runpod-volume/models/<target_dir>/<filename>
H3_CORE_ASSETS: tuple[H3Asset, ...] = (
    H3Asset(
        id="unet_prism_uncensored",
        target_dir="diffusion_models",
        filename="Minimax-h3_Singularity_x_10Eros-Max_PRISM_int8.safetensors",
        repo="OliviaRossi/Minimax-h3_Singularity-x-10Eros-Max_PRISM",
        revision="f35f94f7a09d48f637649f665a4d468784187468",
        repo_path="Minimax-h3_Singularity_x_10Eros-Max_PRISM_int8.safetensors",
        sha256="a8023aa1770ffaf689e5141f655a0a4cd6688296f67fa01819d6f4b06a77f188",
        size_bytes=20_280_000_000,
    ),
    H3Asset(
        id="unet_official_ref2va",
        target_dir="diffusion_models",
        filename="minimax_h3_ref2va_pruned_int8_convrot.safetensors",
        repo="Comfy-Org/MiniMax-H3",
        revision="4b53a35191437de05370da548e59aeabe2a5a09a",
        repo_path="diffusion_models/minimax_h3_ref2va_pruned_int8_convrot.safetensors",
        sha256="9255f52b6677845ad238f20dfaafa94727053694127ab7f255c048f0f9365779",
        size_bytes=20_970_000_000,
    ),
    H3Asset(
        id="clip_heretic_int8",
        target_dir="text_encoders",
        filename="qwen3vl_32b_h3_ultra_uncensored_heretic_int8_convrot.safetensors",
        repo="ethanfel/Qwen3-VL-32B-Ultra-Heretic-H3-ComfyUI-INT8-ConvRot",
        revision="e8967f6a39ea5b4939a1aff81be3e8706490c0e8",
        repo_path="qwen3vl_32b_h3_ultra_uncensored_heretic_int8_convrot.safetensors",
        sha256="d84547412144b7c50a6ec77437a889b869d3ace88da77ef1775d3d2a4901c192",
        size_bytes=26_360_000_000,
    ),
    H3Asset(
        id="vae_video_fp16",
        target_dir="vae",
        filename="minimax_h3_video_vae_fp16.safetensors",
        repo="Comfy-Org/MiniMax-H3",
        revision="4b53a35191437de05370da548e59aeabe2a5a09a",
        repo_path="vae/minimax_h3_video_vae_fp16.safetensors",
        sha256="7c1f131492e7eddacaac9069a61b81bdd39de5cc96561e677c5eab1cdce5e522",
        size_bytes=5_210_000_000,
    ),
    H3Asset(
        id="vae_audio_fp32",
        target_dir="vae",
        filename="minimax_h3_audio_vae_fp32.safetensors",
        repo="Comfy-Org/MiniMax-H3",
        revision="4b53a35191437de05370da548e59aeabe2a5a09a",
        repo_path="vae/minimax_h3_audio_vae_fp32.safetensors",
        sha256="8e505d95dd1561d47abd43d4238fd40d9bb1ae9e147ed0a4cba778d76ae4db48",
        size_bytes=605_000_000,
    ),
    H3Asset(
        id="lora_turbo_v4",
        target_dir="loras",
        filename="minimax_h3_turbo_v4_step600_ema_pruned_comfyui.safetensors",
        repo="drbaph/MiniMax-H3-Turbo-Lora-ComfyUI",
        revision="bb2bc497cbaca89dadd0bcf1856eed4f8275be20",
        repo_path="minimax_h3_turbo_v4_step600_ema_pruned_comfyui.safetensors",
        sha256="7098acf3ee75028fd9fcd948f50fcc8d995057fabb76f86bd3ca2c0ffc58e409",
        size_bytes=621_000_000,
    ),
    H3Asset(
        id="upscaler_3d_fp16",
        target_dir="latent_upscale_models",
        filename="minimax_h3_latent_upscaler_3d_conv_v1_fp16.safetensors",
        repo="LBH-123-AI/Minimax_h3_latent_Upscaler",
        revision="85a0187096046badc0a71ab6bd6be182ab06c0f4",
        repo_path="minimax_h3_latent_upscaler_3d_conv_v1/minimax_h3_latent_upscaler_3d_conv_v1_fp16.safetensors",
        sha256="043e5a48e161610ef6c3ea974645220354d06fa618abca15f76d084812eb55c2",
        size_bytes=687_000_000,
    ),
    H3Asset(
        id="lora_character_swap_v1_5",
        target_dir="loras",
        filename="h3_character_swap_v1.5.safetensors",
        repo="akatz-ai/MiniMax-H3-Character-Swap-LoRA",
        revision="96ea3407b230b6f7df71c58c70e31df96bd7e533",
        repo_path="h3_character_swap_v1.5.safetensors",
        sha256="8f2c3c3eba161df8d0c6099598b4730f641f5ce01e04cd16d2427cff8a35218f",
        size_bytes=155_110_792,
    ),
    H3Asset(
        id="unet_ph3_image_int8",
        target_dir="diffusion_models",
        filename="p-h3-image_int8_convrot.safetensors",
        repo="PrunaAI/P-Image-OSS-Comfy",
        revision="177745a635feb2f0adf3db3693297cb63fea3dda",
        repo_path="diffusion_models/p-h3-image_int8_convrot.safetensors",
        sha256="b156fd4fe9d169e58cb2b07f9594ec740ff8f0e052d62b009e6dd034de5865e7",
        size_bytes=21_213_068_840,
    ),
    H3Asset(
        id="clip_ph3_image_bf16",
        target_dir="text_encoders",
        filename="p-h3-image_text_encoder_bf16.safetensors",
        repo="PrunaAI/P-Image-OSS-Comfy",
        revision="177745a635feb2f0adf3db3693297cb63fea3dda",
        repo_path="text_encoders/p-h3-image_text_encoder_bf16.safetensors",
        sha256="ae0c83cb35207dcc0a81361768094a5d1e3f92d1a95b8ff75a0328dfefbbc3d8",
        size_bytes=9_138_027_824,
    ),
    H3Asset(
        id="vae_ph3_image_bf16",
        target_dir="vae",
        filename="p-h3-image_vae_bf16.safetensors",
        repo="PrunaAI/P-Image-OSS-Comfy",
        revision="177745a635feb2f0adf3db3693297cb63fea3dda",
        repo_path="vae/p-h3-image_vae_bf16.safetensors",
        sha256="a1f2a7a98d0f2d1e761656fc5701dd43d7cf46d1bbdaa5d866a3e961e97487d7",
        size_bytes=5_559_036_680,
    ),
)

H3_ASSETS_BY_ID: dict[str, H3Asset] = {asset.id: asset for asset in H3_CORE_ASSETS}

DEFAULT_CLIP_FILENAME = H3_ASSETS_BY_ID["clip_heretic_int8"].filename
DEFAULT_VIDEO_VAE_FILENAME = H3_ASSETS_BY_ID["vae_video_fp16"].filename
DEFAULT_AUDIO_VAE_FILENAME = H3_ASSETS_BY_ID["vae_audio_fp32"].filename
DEFAULT_TURBO_LORA_FILENAME = H3_ASSETS_BY_ID["lora_turbo_v4"].filename
DEFAULT_UPSCALER_3D_FILENAME = H3_ASSETS_BY_ID["upscaler_3d_fp16"].filename
DEFAULT_CHARACTER_SWAP_LORA_FILENAME = H3_ASSETS_BY_ID["lora_character_swap_v1_5"].filename
DEFAULT_PH3_UNET_FILENAME = H3_ASSETS_BY_ID["unet_ph3_image_int8"].filename
DEFAULT_PH3_CLIP_FILENAME = H3_ASSETS_BY_ID["clip_ph3_image_bf16"].filename
DEFAULT_PH3_VAE_FILENAME = H3_ASSETS_BY_ID["vae_ph3_image_bf16"].filename

# Official 8-step CFG-free sigma grid from PrunaAI/P-Image-OSS-Comfy workflows/p-image-oss_edit.json
PH3_DEFAULT_SIGMAS = (
    "1.0, 0.984753, 0.967905, 0.951688, 0.925372, 0.881923, 0.810083, 0.528718, 0.0"
)

# Official 4 MP edit presets (all multiples of 32) from PrunaAI/P-Image-OSS-Comfy
PH3_ASPECT_PRESETS_4MP: dict[str, tuple[int, int]] = {
    "1:1": (2048, 2048),
    "4:3": (2368, 1760),
    "3:4": (1760, 2368),
    "3:2": (2496, 1664),
    "2:3": (1664, 2496),
    "16:9": (2720, 1536),
    "9:16": (1536, 2720),
}


@dataclass(frozen=True)
class H3CheckpointRecipe:
    """Self-describing inference recipe per checkpoint.

    Prevents double-stacking Turbo LoRAs onto Turbo-baked merges and keeps
    steps/shifts tuned per checkpoint without exposing footgun knobs to UI.
    """

    id: str
    unet_filename: str
    needs_turbo_lora: bool = True
    turbo_lora_filename: str = DEFAULT_TURBO_LORA_FILENAME
    turbo_strength: float = 1.0
    first_steps: int = 6
    second_steps: int = 4
    extra_steps: int = 1
    start_at_sigma: float = 0.7
    scheduler: str = "simple"
    sampler_name: str = "euler"
    shift_video: float = 12.0
    shift_audio: float = 3.0
    sparse_tau: float = 1.0
    sparse_end_percent: float = 0.9
    attention_backend: str | None = "comfy kitchen attention"


H3_CHECKPOINT_RECIPES: dict[str, H3CheckpointRecipe] = {
    "prism_uncensored": H3CheckpointRecipe(
        id="prism_uncensored",
        unet_filename=H3_ASSETS_BY_ID["unet_prism_uncensored"].filename,
        needs_turbo_lora=True,
        turbo_strength=1.0,
        first_steps=6,
        second_steps=4,
        extra_steps=1,
        shift_video=12.0,
        shift_audio=3.0,
        sparse_tau=1.0,
        sparse_end_percent=0.9,
        attention_backend="comfy kitchen attention",
    ),
    "official_ref2va": H3CheckpointRecipe(
        id="official_ref2va",
        unet_filename=H3_ASSETS_BY_ID["unet_official_ref2va"].filename,
        needs_turbo_lora=True,
        turbo_strength=1.0,
        first_steps=6,
        second_steps=4,
        extra_steps=1,
        shift_video=12.0,
        shift_audio=3.0,
        sparse_tau=1.0,
        sparse_end_percent=0.9,
        attention_backend="comfy kitchen attention",
    ),
}

# Paired Pass 1 (fast/draft) and Pass 2 (refine) resolutions, all multiples of 32.
# "standard" (~1.0 MP Pass 2) matches H3's fast 768p-class tier;
# "1080p" (~2.0 MP Pass 2, true 2.0x 3D latent upscale) matches Amiaomiao's
# full-quality BV1Qs1TzMEPA showcase tier (1088x1920 vertical / 1728x960 landscape).
H3_ASPECT_PRESETS: dict[str, tuple[tuple[int, int], tuple[int, int]]] = {
    "16:9": ((768, 448), (1344, 768)),
    "9:16": ((448, 768), (768, 1344)),
    "1:1": ((576, 576), (1024, 1024)),
    "4:3": ((672, 512), (1152, 864)),
    "3:4": ((512, 672), (864, 1152)),
}

H3_ASPECT_PRESETS_1080P: dict[str, tuple[tuple[int, int], tuple[int, int]]] = {
    "16:9": ((864, 480), (1728, 960)),
    "9:16": ((544, 960), (1088, 1920)),
    "1:1": ((704, 704), (1408, 1408)),
    "4:3": ((800, 608), (1600, 1216)),
    "3:4": ((608, 800), (1216, 1600)),
}


def snap_h3_dim(pixels: int) -> int:
    """Round pixel dimension to H3's required 32px multiple."""
    rounded = int(round(pixels / H3_DIM_MULTIPLE)) * H3_DIM_MULTIPLE
    return max(64, min(2048, rounded))


def snap_h3_frames(seconds: float) -> int:
    """Snap duration (seconds at 24 fps) onto H3's 17k + 5 latent frame grid."""
    target = max(float(H3_FRAME_GRID_BASE), float(seconds) * H3_FPS)
    k = max(0, int(round((target - H3_FRAME_GRID_BASE) / H3_FRAME_GRID_STEP)))
    frames = H3_FRAME_GRID_BASE + k * H3_FRAME_GRID_STEP
    return min(362, frames)


def resolve_h3_dimensions(
    aspect_ratio: str = "16:9",
    *,
    resolution: str = "standard",
    pass1_width: int | None = None,
    pass1_height: int | None = None,
    pass2_width: int | None = None,
    pass2_height: int | None = None,
) -> tuple[tuple[int, int], tuple[int, int]]:
    table = H3_ASPECT_PRESETS_1080P if resolution == "1080p" else H3_ASPECT_PRESETS
    preset_p1, preset_p2 = table.get(aspect_ratio, table["16:9"])
    p1 = (
        snap_h3_dim(pass1_width) if pass1_width else preset_p1[0],
        snap_h3_dim(pass1_height) if pass1_height else preset_p1[1],
    )
    p2 = (
        snap_h3_dim(pass2_width) if pass2_width else preset_p2[0],
        snap_h3_dim(pass2_height) if pass2_height else preset_p2[1],
    )
    return p1, p2

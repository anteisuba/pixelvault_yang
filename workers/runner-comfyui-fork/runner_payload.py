"""Pure validation/normalization helpers for RunPod ComfyUI job payloads."""

UINT64_MAX = 18_446_744_073_709_551_615

ALLOWED_INPUT_IMAGE_SOURCE = "r2"


def safe_basename(name):
    """Reject anything that could escape its target directory."""
    if not name or "/" in name or "\\" in name or ".." in name:
        raise ValueError(f"Invalid filename (path traversal blocked): {name!r}")
    return name


def optional_sha256(value, label):
    """来源公布的 SHA-256（可缺省）：缺省 = 来源没公布，照下不核对；给了就必须是 64 位十六进制。"""
    if value is None:
        return None
    if (
        not isinstance(value, str)
        or len(value) != 64
        or any(char not in "0123456789abcdefABCDEF" for char in value)
    ):
        raise ValueError(f"Refusing {label} with malformed sha256")
    return value.lower()


def build_input_image_specs(images_to_fetch):
    """Validate `input.images_to_fetch` into `(name, url)` pairs ready to download.

    v7：参考图改走 URL，不再由 app 侧 base64 后塞进请求体。旧路径有两堵墙：
    Cloudflare Worker 只有 128MB 内存（整张图转 base64 会把它撑爆），且 base64
    膨胀 4/3 后会顶穿 RunPod /run 的 10MiB 请求体上限——一张 ~8MB 的参考图正好
    卡在两者之间，同一张图连点两次会分别撞上这两堵墙。

    走的是 loras_to_fetch 已经验证过的那条路：app 只传 URL，GPU worker 自己拉。
    安全模型同 ensure_loras——source 白名单 + 纯 basename，URL 由 app 侧保证只会
    是我们自己的 R2 链接；额外要求 https，挡掉 http 明文与内网元数据端点。
    """
    if not images_to_fetch:
        return []
    if not isinstance(images_to_fetch, list):
        raise ValueError("images_to_fetch must be a list")

    specs = []
    for spec in images_to_fetch:
        if not isinstance(spec, dict):
            raise ValueError("images_to_fetch entries must be objects")
        source = spec.get("source")
        if source != ALLOWED_INPUT_IMAGE_SOURCE:
            raise ValueError(
                f"Refusing input image from disallowed source: {source!r}"
            )
        name = safe_basename(spec.get("name", ""))
        url = spec.get("url")
        if not url or not isinstance(url, str):
            raise ValueError(f"Missing download url for input image {name!r}")
        if not url.lower().startswith("https://"):
            raise ValueError(f"Input image url must be https: {name!r}")
        specs.append((name, url))
    return specs


SEED_NODE_CLASSES = frozenset({"KSampler", "PixelVaultFaceDetailer"})


def normalize_workflow_seeds(job):
    """Convert decimal-string KSampler/FaceDetailer seeds to Python ints without precision loss."""
    if not isinstance(job, dict):
        return job
    inp = job.get("input")
    if not isinstance(inp, dict):
        return job
    workflow = inp.get("workflow")
    if not isinstance(workflow, dict):
        return job

    for node in workflow.values():
        if not isinstance(node, dict) or node.get("class_type") not in SEED_NODE_CLASSES:
            continue
        inputs = node.get("inputs")
        if not isinstance(inputs, dict):
            continue
        seed = inputs.get("seed")
        if isinstance(seed, str):
            if not seed.isascii() or not seed.isdigit():
                raise ValueError("Runner seed must be an unsigned decimal string")
            parsed = int(seed, 10)
            if parsed > UINT64_MAX:
                raise ValueError("Runner seed exceeds uint64")
            inputs["seed"] = parsed
        elif isinstance(seed, int):
            if seed < 0 or seed > UINT64_MAX:
                raise ValueError("Runner seed exceeds uint64")
        elif seed is not None:
            raise ValueError("Runner seed must be an integer or decimal string")
    return job


def parse_output_upload_spec(spec):
    """Validate optional `input.output_upload` for direct Modal -> R2 PUT.

    When provided, Modal uploads the rendered PNG straight to R2 via presigned PUT
    and returns lightweight metadata (~1 KB JSON) instead of megabytes of base64
    through the 128 MB Cloudflare Execution Worker.
    """
    if not spec:
        return None
    if not isinstance(spec, dict):
        raise ValueError("output_upload must be an object")
    url = spec.get("url")
    if not url or not isinstance(url, str):
        raise ValueError("Missing upload url in output_upload")
    if not url.lower().startswith("https://"):
        raise ValueError("output_upload url must be https")
    content_type = (
        "image/png"
        if "content_type" not in spec or spec["content_type"] is None
        else spec["content_type"]
    )
    if not isinstance(content_type, str) or not content_type.strip():
        raise ValueError("output_upload content_type must be a non-empty string")
    cache_control = spec.get("cache_control")
    if cache_control is not None and (
        not isinstance(cache_control, str) or not cache_control.strip()
    ):
        raise ValueError("output_upload cache_control must be a non-empty string")
    return {
        "url": url,
        "content_type": content_type.strip(),
        "cache_control": cache_control.strip() if cache_control else None,
    }


def extract_primary_image_payload(output, workflow):
    """Decode the primary output image bytes, dimensions, and verified loader evidence."""
    if not isinstance(output, dict) or output.get("error"):
        return None
    import base64
    import hashlib
    import io
    import json
    from PIL import Image

    images = output.get("images") or []
    if not images:
        raise ValueError("Runner output has no image data")
    first = images[0]
    if not isinstance(first, dict) or not isinstance(first.get("data"), str):
        raise ValueError("Runner output image is missing base64 data")
    raw = base64.b64decode(first["data"], validate=True)
    requires_evidence = any(
        node.get("class_type") == "PixelVaultSaveImage"
        for node in (workflow or {}).values()
        if isinstance(node, dict)
    )
    with Image.open(io.BytesIO(raw)) as image:
        width, height = image.size
        runner_execution = None
        if requires_evidence:
            evidence = json.loads(image.info["pixelvaultExecution"])
            if (
                evidence.get("version") != 1
                or evidence.get("evidence") != "loader-output"
                or not evidence.get("models")
            ):
                raise ValueError("Invalid model load evidence")
            runner_execution = {
                **evidence,
                "imageSha256": hashlib.sha256(raw).hexdigest(),
            }
    return {
        "raw": raw,
        "width": width,
        "height": height,
        "runnerExecution": runner_execution,
    }


def attach_model_evidence(output, workflow):
    """Read evidence produced by loaders from the returned artifact, never the request."""
    if not any(
        node.get("class_type") == "PixelVaultSaveImage"
        for node in (workflow or {}).values()
        if isinstance(node, dict)
    ):
        return output
    if not isinstance(output, dict) or output.get("error"):
        return output
    extracted = extract_primary_image_payload(output, workflow)
    return {**output, "runnerExecution": extracted["runnerExecution"]}

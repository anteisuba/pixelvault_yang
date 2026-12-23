"""Save a reviewed, local JSONL manifest as private, offline tutorial evidence."""
import argparse
import hashlib
import json
import os
import re
import shutil
import struct
import subprocess
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.parse import urlparse, urljoin

import requests
from PIL import Image

SAFE = re.compile(r"[a-zA-Z0-9][a-zA-Z0-9_-]{0,90}")
LIMIT = 350 * 1024**2
DEFAULT_ROOT = Path("D:/ANTEI-Tutorials")
HISTORY = (Path.home() / "ANTEI-Tutorials", Path("E:/ANTEI-Tutorials"))
POLICY = json.loads((Path(__file__).resolve().parents[4] / 'src/features/tutorials/collection.json').read_text('utf8'))
GROUPS = POLICY['focus'] + POLICY['other']
ACTIVE_MODELS = {model: group['models'][0] for group in GROUPS for model in group['models']}
SAMPLED = {group['models'][0] for group in POLICY['other']}


def admission(root):
    """Count secondary examples across local batches, allowing retries."""
    roots = {root}
    if root.resolve() == DEFAULT_ROOT.resolve():
        roots.update(HISTORY)
    elif root.resolve() == HISTORY[1].resolve():
        roots.add(HISTORY[0])
    used = {key: set() for key in SAMPLED}
    for model, key in ACTIVE_MODELS.items():
        if key in used:
            for folder in roots:
                used[key].update((model, p.parent.name) for p in (folder/'models'/model).glob('*/case.json'))

    def accept(model, case_id):
        key = ACTIVE_MODELS.get(model)
        # Older GPT Image sheets can illustrate methods from the existing archive only.
        if not key or model == 'gpt-image-2':
            return False
        if key in used:
            if (model, case_id) not in used[key] and len(used[key]) >= POLICY['sampleSize']:
                return False
            used[key].add((model, case_id))
        return True
    return accept


def reserve(root):
    return (50 if root.absolute().drive.lower() in {"d:", "e:"} else 10) * 1024**3 + LIMIT * 8


def request(url, hosts):
    for _ in range(5):
        target = urlparse(url)
        if target.scheme != "https" or target.hostname not in hosts or target.username is not None or target.port not in (None, 443):
            raise ValueError("unapproved redirect")
        response = requests.get(url, stream=True, timeout=(10, 40), allow_redirects=False)
        if not response.is_redirect:
            return response
        url = urljoin(url, response.headers["location"])
        response.close()
    raise ValueError("too many redirects")


def write(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    data = json.dumps(value, indent=2, ensure_ascii=False) if not isinstance(value, str) else value
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False, mode='w', encoding='utf-8') as tmp:
        tmp.write(data)
    os.replace(tmp.name, path)


def verify(path, kind):
    if kind == "mesh":
        with path.open("rb") as stream:
            magic, version, size, length, chunk = struct.unpack("<4sIII4s",stream.read(20))
            if (magic != b'glTF' or version != 2 or size != path.stat().st_size
                    or chunk != b'JSON' or length > min(size - 20, 16 * 1024**2)):
                raise ValueError("invalid GLB header")
            doc = json.loads(stream.read(length))
            if not doc.get('meshes') or any('uri' in a for k in ('buffers','images') for a in doc.get(k,[])):
                raise ValueError("expected self-contained mesh")
        return ".glb", {"meshCount": len(doc["meshes"])}
    if kind == "audio":
        with path.open('rb') as stream:
            header = stream.read(12)
        wav = header.startswith(b'RIFF') and header[8:] == b'WAVE'
        container = 'wav' if wav else 'mp3'
        proc = subprocess.run(
            ["ffprobe", "-protocol_whitelist", "file", "-v", "error", "-f", container,
             "-select_streams", "a:0", "-show_entries", "stream=codec_name:format=duration",
             "-of", "json", str(path)], capture_output=True, check=True, timeout=25)
        probe = json.loads(proc.stdout)
        duration = float(probe["format"]["duration"])
        codec = probe["streams"][0]["codec_name"]
        if not (codec.startswith('pcm_') if wav else codec == 'mp3') or not duration > 0:
            raise ValueError("invalid audio")
        return "." + container, {"duration": duration}
    if kind == "video":
        with path.open("rb") as stream:
            webm = stream.read(4) == bytes.fromhex("1a45dfa3")
        proc = subprocess.run(
            ["ffprobe", "-protocol_whitelist", "file", "-v", "error", "-f", "matroska" if webm else "mov",
             "-select_streams", "v:0", "-show_entries", "stream=width,height:format=duration",
             "-of", "json", str(path)], capture_output=True, check=True, timeout=25)
        probe = json.loads(proc.stdout)
        v = dict(probe["streams"][0], duration=probe["format"]["duration"])
        if min(v["width"], v["height"], float(v["duration"])) <= 0:
            raise ValueError("empty video")
        return ".webm" if webm else ".mp4", v
    with Image.open(path) as im:
        ext = {"JPEG": ".jpg", "PNG": ".png", "WEBP": ".webp", "GIF": ".gif", "AVIF": ".avif"}[im.format]
        if im.width * im.height > 64_000_000:
            raise ValueError("oversize image")
        im.load()
        return ext, {"width": im.width, "height": im.height}


def store(root, url, kind, allowed):
    addr = urlparse(url)
    if (addr.scheme != "https" or addr.hostname not in allowed or addr.username is not None
            or addr.port not in (443, None)):
        raise ValueError("unapproved source")
    key = hashlib.sha256((kind + url).encode()).hexdigest()
    cache = root / "index" / (key + ".json")
    if cache.exists():
        saved = json.loads(cache.read_text("utf-8"))
        f = root / saved["file"]
        if f.is_file() and f.stat().st_size == saved["bytes"]:
            return saved
    tmp = None
    try:
        if shutil.disk_usage(root).free < reserve(root):
            raise RuntimeError("disk reserve reached; rerun manifest to resume")
        with request(url, allowed) as r:
            if r.status_code != 200:
                raise ValueError(f"HTTP {r.status_code}")
            if int(r.headers.get("Content-Length", 0)) > LIMIT:
                raise ValueError("size limit")
            with tempfile.NamedTemporaryFile(dir=root, delete=False) as dst:
                tmp = Path(dst.name)
                sha = hashlib.sha256()
                for block in r.iter_content(256 * 1024):
                    if shutil.disk_usage(root).free < reserve(root) - LIMIT:
                        raise RuntimeError("disk reserve reached; rerun manifest to resume")
                    if dst.tell() + len(block) > LIMIT:
                        raise ValueError("size limit")
                    dst.write(block)
                    sha.update(block)
        suffix, metadata = verify(tmp, kind)
        hexdigest = sha.hexdigest()
        dest = root / "media" / hexdigest[:2] / (hexdigest + suffix)
        dest.parent.mkdir(parents=True, exist_ok=True)
        if not dest.is_file() or dest.stat().st_size != tmp.stat().st_size:
            os.replace(tmp, dest)
        item = dict(url=url, file=dest.relative_to(root).as_posix(), sha256=hexdigest,
                    bytes=dest.stat().st_size, **metadata)
        write(cache, item)
        return item
    finally:
        if tmp:
            tmp.unlink(missing_ok=True)


def ingest(row, root, hosts):
    for key in ("model", "id"):
        if not SAFE.fullmatch(row[key]):
            raise ValueError("invalid id")
    folder = root / "models" / row["model"] / row["id"]
    result = {**row, "files": {}, "errors": {}}
    for field in ("post", "prompt", "excerpt", "reconstruction"):
        if row.get(field):
            write(folder / (field + ".txt"), row[field])
    for role, url in row.get("assets", {}).items():
        try:
            kind = next((k for k in ("video", "audio", "mesh") if role.startswith(k)), "image")
            result["files"][role] = store(root, url, kind, hosts)
        except (ValueError, KeyError, IndexError, OSError, struct.error, subprocess.SubprocessError,
                Image.DecompressionBombError, SyntaxError) as ex:
            result["errors"][role] = str(ex)[:180]
    write(folder / "case.json", result)
    return (row["id"], len(result["files"]), result["errors"])


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("manifest", type=Path)
    p.add_argument("--root", type=Path, default=DEFAULT_ROOT)
    p.add_argument("--hosts", required=True, help="Comma-separated reviewed public media hosts")
    p.add_argument("--workers", type=int, choices=range(1, 9), default=5)
    args = p.parse_args()
    with args.manifest.open(encoding="utf-8-sig") as stream:
        rows = [json.loads(line) for line in stream if line.strip()]
    total = len(rows)
    accept = admission(args.root)
    rows = [r for r in rows if accept(r['model'], r['id'])]
    if total != len(rows):
        print(total - len(rows), "records skipped by collection policy", flush=True)
    if not rows:
        return 0
    if len({(r['model'], r['id']) for r in rows}) != len(rows):
        raise ValueError("duplicate identifiers")
    hosts = set(args.hosts.split(","))
    args.root.mkdir(parents=True, exist_ok=True)
    count = errors = 0
    with ThreadPoolExecutor(args.workers) as pool:
        for i, (name, number, failures) in enumerate(pool.map(lambda r: ingest(r, args.root, hosts), rows), 1):
            count += number
            errors += len(failures)
            if failures:
                print(name, failures, flush=True)
            if i % 25 == 0 or i == len(rows):
                print(i, "records", count, "assets", errors, "errors", flush=True)
    return 1 if errors else 0


if __name__ == "__main__":
    raise SystemExit(main())

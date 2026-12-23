"""Import public ai-boost/awesome-image-video-prompts examples. Never unpack an archive tree."""
import argparse
import collections
import hashlib
import re
import shutil
import zipfile
from pathlib import Path

import yaml

from archive import DEFAULT_ROOT, SAFE, admission, reserve, verify, write


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("zip", type=Path)
    ap.add_argument("--root", type=Path, default=DEFAULT_ROOT)
    args = ap.parse_args()
    args.root.mkdir(parents=True, exist_ok=True)
    counts = collections.Counter()
    accept = admission(args.root)
    skipped = 0
    missing = []
    with zipfile.ZipFile(args.zip) as z:
        photos = {Path(s).stem: s for s in z.namelist() if "/previews/" in s and s.lower().endswith((".jpg", ".png", ".webp"))}
        for item in z.infolist():
            if "/prompts/" not in item.filename or not item.filename.endswith(".yaml") or item.file_size > 500000:
                continue
            x = yaml.safe_load(z.read(item))
            if not isinstance(x, dict) or not x.get('prompt') or not x.get('model'):
                continue
            key = x["id"]
            model = re.sub(r"[^a-z0-9]+", "-", x["model"].lower()).strip("-")
            if not accept(model, 'boost-' + key):
                skipped += 1
                continue
            if not SAFE.fullmatch(model) or not SAFE.fullmatch(key):
                missing.append(key)
                continue
            folder = args.root / "models" / model / ("boost-" + key)
            if shutil.disk_usage(args.root).free < reserve(args.root):
                raise RuntimeError("disk reserve reached; rerun import to resume")
            record = dict(model=model, id=folder.name, title=x["title"].get("zh") or x["title"]["en"],
                          author=x["source"].get("name"), source=x["source"]["url"],
                          prompt=x["prompt"], status="ai-boost 整理，待核对原文", mode=x.get("mode"),
                          files={}, errors={}, notes=x.get("notes"), videoPage=x.get("video"))
            write(folder / "prompt.txt", x["prompt"])
            name = photos.get(key)
            if name and z.getinfo(name).file_size < 16*1024**2:
                data = z.read(name)
                digest = hashlib.sha256(data).hexdigest()
                f = args.root / "media" / digest[:2] / (digest + Path(name).suffix)
                f.parent.mkdir(parents=True, exist_ok=True)
                if not f.is_file():
                    f.write_bytes(data)
                try:
                    _, meta = verify(f, "image")
                    record["files"]["preview"] = dict(file=f.relative_to(args.root).as_posix(),
                                                       sha256=digest, bytes=len(data), **meta)
                except (KeyError, ValueError, OSError) as ex:
                    record["errors"]["preview"] = str(ex)
                    missing.append(key)
            else:
                missing.append(key)
            write(folder / "case.json", record)
            counts[model] += 1
    print(dict(counts), "missing previews", len(missing), missing[:5], "skipped by policy", skipped)


if __name__ == "__main__":
    main()

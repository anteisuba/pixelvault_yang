"""Build a private, browser-readable collection from verified per-case records."""
import argparse
from collections import Counter
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile

from archive import ACTIVE_MODELS, DEFAULT_ROOT, GROUPS, POLICY, SAMPLED, reserve, write
from catalog import load

VIDEO = re.compile(r'video\d*$')
IMAGE = re.compile(r'image\d*$')
ASSET = re.compile(r'media/([a-f0-9]{2})/([a-f0-9]{64})\.(mp4|webm|jpg|png|gif|webp|avif)$')
FIGHT = re.compile(r'打斗|打戏|对决|格斗|剑斗|武打|对打|交手|拳击|刀战|battle|sword|duel|fight|punch|combat|boxing|martial arts|戦闘|殺陣', re.I)


TOPICS = {
    'toon': r'三渲二|3渲2|3d.to.2d|toon.shad|セルルック|3d\s*(?:トゥーン|toon|卡通渲染)|cell?.shad(?:ed|ing).{0,16}3d|3d.{0,18}cell?[ .-](?:shad|look)',
    '2d': r'(?<![a-z0-9])2[Ｄd](?![a-z0-9])|二次元|二维动画|手绘|日漫|国漫|赛璐璐|赛璐珞|作画|アニメ|手描き|sakuga|\banime\b|cell?[- ]shad|hand.drawn',
    '3d': r'(?<![a-z0-9])3[Ｄd](?![a-z0-9])|三维动画|三维渲染|\bcgi\b|octane render|blender render|unreal engine|pixar.style',
    'views': r'三视图|三面图|三視図|正[、，/ ]?侧[、，/ ]?背|\bturnaround\b|three[ -]views?\b|\bfront(?: view)?[\s,/&+–-]+(?:profile|side)(?: view)?[\s,/&+–-]+(?:and )?(?:rear|back)\b',
    'style': r'画风|画法|绘本|插画|水彩|像素|笔触|剪纸|版画|线稿|厚涂|风格|水墨|art style|watercolou?r|line art|pixel art|illustration|paper.cut|woodcut|risograph|gouache|ink wash|printmaking',
}
NEGATIVE = re.compile(r'(?:禁止|不要|避免|无|拒绝|排除|不得|不使用|负面提示词|negative prompt|\b(?:no|never|avoid|without|not|zero|exclude)\b)[^，。；;,\n.!]{0,60}', re.I)


def topics(title, text):
    positive = title + '\n' + NEGATIVE.sub(' ', text.split('\nUndesired Content')[0])
    tags = [tag for tag, pattern in TOPICS.items() if re.search(pattern, positive, re.I)]
    # A hand-drawn prop in a 3D scene says little about the overall animation.
    if '3d' in tags and '2d' in tags and not re.search(
        r'2d|二次元|二维|日漫|赛璐|sakuga|\banime\b|アニメ|cel.shad|hand.drawn (?:animation|film)', positive, re.I
    ):
        tags.remove('2d')
    return tags


def select(row):
    """Never join one record's still or poster to another record's prompt."""
    if row['model'] not in ACTIVE_MODELS:
        return
    text = (row.get('prompt') or row.get('reconstruction') or row.get('excerpt') or '').strip()
    if not text or not isinstance(row.get('files'), dict):
        return
    tags = topics(row.get('title') or '', text)
    if row['model'] == 'gpt-image-2' and 'views' not in tags:
        return
    status = row.get('status') or ''
    if not row.get('prompt') and not row.get('reconstruction'):
        if not row['model'].startswith('nai-'):
            return
        evidence = 'tags'
    elif (row.get('reconstruction') and not row.get('prompt')) or re.search('reconstruct|重写|反推', status, re.I):
        evidence = 'rewrite'
    else:
        evidence = 'prompt'
    for role, item in row['files'].items():
        if VIDEO.fullmatch(role):
            if role == 'video' and row.get('expectedVideoHash', item['sha256']) != item['sha256']:
                continue
            kind = 'video'
        elif IMAGE.fullmatch(role):
            kind = 'image'
        elif role == 'preview' and 'image' in (row.get('mode') or '') and 'video' not in row['mode'] and not row.get('videoPage'):
            kind = 'preview'
        else:
            continue
        if kind != 'video' and (row['model'].startswith(('seedance-', 'kling-', 'magi-', 'wan-', 'minimax-h3', 'happywan', 'gemini-omni-')) or 'mesh' in row['files']):
            continue
        file = item.get('file', '')
        if file.endswith(('.mp4', '.webm')) != (kind == 'video'):
            continue
        src = row.get('source') or ''
        if not src.startswith('https://') or len(src) > 1500:
            continue
        parts = {'nai': row['nai']} if row['model'].startswith('nai-') and row.get('nai') else {}
        yield dict(**parts, model=row['model'], title=(row.get('title') or row['id'])[:200], author=(row.get('author') or '')[:100],
                   source=src, prompt=text, evidence=evidence, kind=kind, file=file, topics=tags,
                   action=bool(row.get('fight') or FIGHT.search((row.get('title') or '') + ' ' + text)),
                   id=hashlib.sha256((row['model'] + ':' + item['sha256']).encode()).hexdigest()[:20]), item


def mirror(src, dst, root):
    if dst.exists() and src.stat().st_size == dst.stat().st_size:
        return
    dst.parent.mkdir(parents=True, exist_ok=True)
    if shutil.disk_usage(root).free < reserve(root):
        raise RuntimeError('disk reserve reached')
    # The private D: volume uses exFAT. Only use hard links on the NTFS archives.
    if src.drive.lower() == dst.drive.lower() and src.absolute().drive.lower() != 'd:':
        os.link(src, dst)
    else:
        if shutil.disk_usage(root).free - src.stat().st_size < reserve(root):
            raise RuntimeError('disk reserve reached')
        with tempfile.NamedTemporaryFile(dir=dst.parent, delete=False) as tmp:
            name = Path(tmp.name)
        try:
            shutil.copyfile(src, name)
            os.replace(name, dst)
        finally:
            name.unlink(missing_ok=True)


def style_library(dest, src):
    folder = dest.parent / 'sources'
    catalog = folder / 'anime-style-media.json'
    if not catalog.is_file():
        return None
    photos = load(catalog)
    images = {card['id']: photos[card['id']]['file'] for card in load(src/'features/tutorials/anime-styles.json')}
    if len(set(images.values())) != len(images):
        raise ValueError('Duplicate style image')
    community = folder / 'anime-community.json'
    works = load(community) if community.is_file() else []
    def check(path, video=False):
        match = ASSET.fullmatch(path)
        if (not match or match[1] != match[2][:2] or (match[3] in ('mp4','webm')) != video
                or not (dest / path).is_file()):
            raise ValueError('Invalid local style asset: ' + path)
    for path in images.values():
        check(path)
    for work in works:
        check(work['file'], work['kind'] == 'video')
        if work.get('poster'):
            check(work['poster'])
        if (work['style'] not in images or not re.fullmatch(r'https://x\.com/\w+/status/\d+', work['source'])
                or not work['text'].strip()):
            raise ValueError('Invalid community example')
    return dict(images=images, works=works)


def render(dest, cases):
    src = Path(__file__).resolve().parents[4] / 'src'
    strings = load(src/'messages/common/zh.json')['Tutorials']
    lessons = strings['lessons']
    sample_file = dest.parent/'sources/nai-exercises.json'
    index = dict(version=1, cases=cases)
    if sample_file.is_file():
        samples = load(sample_file)
        if all(ASSET.fullmatch(samples[k]) and (dest / samples[k]).is_file() for k in ('trio','paint')):
            index['samples'] = samples
    bundle = json.loads(subprocess.check_output(['node', str(Path(__file__).resolve().with_name('bundle-nai.mjs'))],
                                                cwd=src.parent, timeout=100))
    prompts = load(src/'features/tutorials/prompts.json')
    methods = load(src/'features/tutorials/methods.json')
    practices = {model: [dict(**lessons[k], key=k, prompt=prompts[k]) for k in keys] for model, keys in methods.items()}
    def data(value):
        return json.dumps(value, ensure_ascii=False, separators=(',', ':')).replace('<', r'\u003c')
    styles = style_library(dest, src)
    link = ''
    if styles:
        index['styles'] = styles
        link = f'<a href="styles.html">画风卡 · {len(styles["images"])}</a>'
        if styles['works']:
            link += f'<a href="styles.html#popular">热门作品 · {len(styles["works"])}</a>'
            write(dest/'popular.html', '<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=styles.html#popular"><a href="styles.html#popular">热门作品</a>')
        book = Path(__file__).with_name('styles.html').read_text('utf8')
        write(dest/'styles.html', book.replace('<!--STYLE_CSS-->', bundle['css'])
              .replace('<!--STYLE_CODE-->', bundle['js'].replace('</script', r'<\/script'))
              .replace('<!--STYLE_LABELS-->', data(strings['styleBook']))
              .replace('<!--STYLE_DATA-->', data(styles)))
    template = Path(__file__).with_name('pairs.html').read_text('utf8').replace('<!--STYLE_LINK-->', link)
    page = (template.replace('<!--LATEST-->', data(GROUPS))
            .replace('<!--NAI_STYLE-->', bundle['css'])
            .replace('<!--NAI_CODE-->', bundle['js'].replace('</script', r'<\/script'))
            .replace('<!--NAI_LABELS-->', data(strings['nai']))
            .replace('<!--NAI_SAMPLES-->', data(index.get('samples')))
            .replace('<!--PRACTICE-->', data(practices)).replace('<!--PAIRS-->', data(cases)))
    write(dest/'cases.json', index)
    write(dest/'index.html', page)
    if 'samples' in index:
        for slug in ('trio', 'paint'):
            url = f'index.html#model=nai-diffusion-v5-full&amp;mode={slug}'
            write(dest / f'nai-{slug}.html', f'<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="0;url={url}"><a href="{url}">NAI · {slug}</a>')


def build(roots, dest):
    dest.mkdir(parents=True, exist_ok=True)
    chosen = {}
    conflicts = {}
    # Curated per-post corrections supersede dataset labels. A null version
    # means the post contains a comparison or lacks reliable attribution.
    review_file = dest.parent / 'sources/model-review.json'
    reviewed = load(review_file) if review_file.is_file() else {}
    by_file = {}
    for root in roots:
        paths = (p for model in ACTIVE_MODELS for p in (root / 'models' / model).glob('*/case.json'))
        for path in sorted(paths):
            row = load(path)
            if row['model'] != path.parent.parent.name:
                raise ValueError(f'model directory mismatch: {path}')
            src = row.get('source')
            if src in reviewed:
                row['model'] = reviewed[src]
            for entry, item in select(row):
                name = entry['file']
                match = ASSET.fullmatch(name)
                if not match or match[2] != item['sha256'] or match[1] != match[2][:2]:
                    raise ValueError(path)
                file = root / name
                if not file.is_file() or file.stat().st_size != item['bytes']:
                    continue
                by_file.setdefault(name, {})[entry['id']] = entry['source']
                if entry['kind'] == 'video':
                    poster = row['files'].get('poster', {})
                    photo = poster.get('file', '')
                    if (ASSET.fullmatch(photo) and not photo.endswith(('.webm', '.mp4'))
                            and (root/photo).is_file() and (root/photo).stat().st_size == poster.get('bytes')):
                        entry['poster'] = photo
                priority = (entry['evidence'] == 'prompt', bool(entry['source']), entry['kind'] != 'preview')
                old = chosen.get(entry['id'])
                if old and old[2]['prompt'] != entry['prompt'] and old[2]['source'] != entry['source']:
                    conflict = conflicts.setdefault(entry['id'], {old[2]['source']})
                    conflict.add(entry['source'])
                if not old or old[0] < priority:
                    chosen[entry['id']] = (priority, root, entry)
    for versions in by_file.values():
        if len(versions) > 1:
            for entry_id in versions:
                conflicts.setdefault(entry_id, set()).update(versions.values())
    cases = []
    used = Counter()
    # Prefer complete prompts and a range of authors when sampling secondary families.
    sampled = set()
    def order(item):
        _, _, row = item
        return (row['evidence'] != 'prompt', row['kind'] == 'preview', -len(row['prompt']))

    candidates = [item for key, item in chosen.items() if key not in conflicts]
    primary, repeated = [], []
    for item in sorted(candidates, key=order):
        row = item[2]
        key = (ACTIVE_MODELS[row['model']], row['author'] or row['source'])
        (repeated if key in sampled else primary).append(item)
        sampled.add(key)
    for _, root, entry in primary + repeated:
        group = ACTIVE_MODELS[entry['model']]
        if group in SAMPLED and used[group] >= POLICY['sampleSize']:
            continue
        used[group] += 1
        mirror(root / entry['file'], dest / entry['file'], dest)
        if 'poster' in entry:
            mirror(root / entry['poster'], dest / entry['poster'], dest)
        cases.append(entry)
        if len(cases) % 1000 == 0:
            print(len(cases), 'paired', flush=True)
    priority = {group['models'][0]: i for i, group in enumerate(GROUPS)}
    cases.sort(key=lambda r: (priority[ACTIVE_MODELS[r['model']]],
                              'novitckii.com/' not in r['source'],
                              not any(t in r['topics'] for t in ('2d', '3d', 'views')),
                              r['evidence'] != 'prompt', not r['action'], r['model']))
    counts = {m: dict(Counter(x['kind'] for x in cases if x['model'] == m)) for m in sorted({r['model'] for r in cases})}
    if not cases:
        raise ValueError('no pairs')
    write(dest/'counts.json', counts)
    write(dest.parent/'pair-conflicts.json', {key: sorted(urls) for key, urls in conflicts.items()})
    render(dest, cases)
    print(len(cases), Counter(r['kind'] for r in cases), Counter(r['evidence'] for r in cases))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    # Keep each offline batch self-contained. Rebuilding must not copy the old drives.
    parser.add_argument('--roots', nargs='+', type=Path, default=[DEFAULT_ROOT])
    parser.add_argument('--dest', type=Path, default=DEFAULT_ROOT/'paired')
    args = parser.parse_args()
    build(args.roots, args.dest)

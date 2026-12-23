"""Build the private offline gallery. Run at the project root after ingesting records."""
import argparse
import collections
import json
import re
from pathlib import Path

from archive import DEFAULT_ROOT


def load(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def build(root):
    models = collections.Counter()
    assets = {}
    records = {}
    missing = []
    for path in sorted((root / "models").glob("*/*/case.json")):
        row = load(path)
        model = row['model']
        src = row.get('source') or ''
        # A guide or gallery often gives several different works the same URL.
        post = re.match(r'^https://(?:twitter|x)\.com/[^/]+/status/(\d+)', src)
        key = (model, 'x:'+post[1] if post else row['id'])
        where = path.parent.relative_to(root).as_posix()
        entry = records.setdefault(key, dict(model=model, source=src, title=row.get('title') or row['id'],
                                             author=row.get('author') or '', texts=[], files=[], tags=[], refs=[]))
        entry['refs'].append(where+'/case.json')
        for fn, label in [('prompt','提示文本'),('excerpt','节选或标签'),('reconstruction','按片重写'),('post','原始记录')]:
            if row.get(fn):
                entry['texts'].append([label, row[fn], where+'/'+fn+'.txt', row.get('status','')])
        if row.get("fight") or re.search(r'打斗|格斗|剑斗|武打|battle|sword|duel|fight|punch|戦闘|殺陣',str(row.get("title")),re.I):
            entry['tags']=['动作候选']
        for role, error in row.get('errors',{}).items():
            missing.append([model,row['id'],role,error,src])
        for role, item in row.get("files",{}).items():
            file = item['file']
            if not re.fullmatch(r'media/[a-f0-9]{2}/[a-f0-9]{64}\.(mp4|webm|png|webp|jpg|gif|avif|glb|mp3|wav)',file):
                raise ValueError(file)
            if not (root/file).exists() or (root/file).stat().st_size != item['bytes']:
                missing.append([model,row['id'],role,'missing or changed',src])
                continue
            if role == 'video' and row.get('expectedVideoHash',item['sha256']) != item['sha256']:
                missing.append([model,row['id'],role,'hash mismatch',src])
                continue
            assets[file] = item['bytes']
            if file not in [f[1] for f in entry['files']]:
                entry['files'].append([role,file])
    entries=list(records.values())
    def order(e):
        e['movie']=any(r.startswith('video') and not r.startswith('videoInput') for r,_ in e['files'])
        e['prompt']=any(label=='提示文本' for label,*_ in e['texts'])
        e['texts'].sort(key=lambda a:a[0]=='原始记录')
        models[e['model']]+=1
        return (e['model']!='kling-4-5-preview',not (e['movie'] and e['prompt']),not bool(e['tags']),not e['movie'],not e['prompt'])
    entries.sort(key=order)
    videos=sum(f.endswith(('.mp4','.webm')) for f in assets)
    audio=sum(f.endswith(('.mp3','.wav')) for f in assets)
    meshes=sum(f.endswith('.glb') for f in assets)
    stats=dict(works=len(entries),videos=videos,images=len(assets)-videos-audio-meshes,audio=audio,meshes=meshes,bytes=sum(assets.values()),failed=len(missing),
               models={m:dict(works=n, video=sum(e['movie'] for e in entries if e['model']==m),
                              withPrompt=sum(e['prompt'] for e in entries if e['model']==m),
                              fightVideo=sum(e['movie'] and bool(e['tags']) for e in entries if e['model']==m))
                       for m,n in models.items()})
    for filename,obj in [('stats.json',stats),('missing.json',missing)]:
        (root/filename).write_text(json.dumps(obj,ensure_ascii=False,indent=2),'utf8')
    lessons = load(Path('src/messages/common/zh.json'))['Tutorials']['lessons']
    prompts = load(Path('src/features/tutorials/prompts.json'))
    raw = json.dumps(dict(rows=entries,stats=stats,lessons=lessons,prompts=prompts),ensure_ascii=False,separators=(',',':')).replace('<',r'\u003c')
    template = Path(__file__).with_name('catalog.html').read_text('utf8')
    temporary = root / 'index.html.tmp'
    temporary.write_text(template.replace('<!--DATA-->',raw),'utf8')
    temporary.replace(root/'index.html')
    print({k:v for k,v in stats.items() if k!='models'},stats['models'].get('kling-4-5-preview'))


if __name__ == '__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root',type=Path,default=DEFAULT_ROOT)
    build(parser.parse_args().root)

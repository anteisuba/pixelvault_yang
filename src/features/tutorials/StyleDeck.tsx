import { useRef, useState, type ReactNode } from 'react'
import type zh from '@/messages/common/zh.json'
import type { StyleLibrary } from './paired'
import cards from './anime-styles.json'
import { stylePrompts } from './style-prompts.mjs'
import './style-deck.css'

type Labels = typeof zh.Tutorials.styleBook
type Work = StyleLibrary['works'][number]
type Card = (typeof cards)[number]
const categories = [
  'all',
  'anime',
  'action',
  'graphic',
  'print',
  'craft',
  'volume',
] as const
const models = {
  nai: 'NAI',
  gpt: 'GPT Image',
  kling: 'Kling',
  seedance: 'Seedance',
}
type Model = keyof typeof models
type Props = {
  library: StyleLibrary
  labels: Labels
  locale: string
  initial?: string
  renderMedia: (
    row: Pick<Work, 'file' | 'kind' | 'poster'> & { title: string },
  ) => ReactNode
  report?: (path: string, model: string) => ReactNode
}
const source = 'https://higgsfield.ai/zh/anime-studio'
const study = 'https://www.youtube.com/watch?v=q8aNJMBPh_I&t=691s'

function PromptField({
  labels,
  name,
  value,
  edit,
}: {
  labels: Labels
  name: string
  value: string
  edit?: (text: string) => void
}) {
  const box = useRef<HTMLTextAreaElement>(null)
  const [status, setStatus] = useState<'copy' | 'copied' | 'manual'>('copy')
  async function copy() {
    try {
      await navigator.clipboard.writeText(value)
      setStatus('copied')
    } catch {
      box.current?.select()
      setStatus('manual')
    }
  }
  return (
    <div className="sd-field">
      <div className="sd-row">
        <strong>{name}</strong>
        <button
          type="button"
          className="touch-target-y sd-copy"
          disabled={!value}
          onClick={copy}
        >
          {labels[status]}
        </button>
      </div>
      <textarea
        ref={box}
        aria-label={name}
        spellCheck={false}
        value={value}
        readOnly={!edit}
        rows={Math.min(
          15,
          Math.max(
            2,
            Math.ceil(
              value.length / (/[\u4e00-\u9fff]/.test(value) ? 24 : 47),
            ) +
              value.split('\n').length -
              1,
          ),
        )}
        onChange={(e) => {
          edit?.(e.target.value)
          setStatus('copy')
        }}
      />
    </div>
  )
}

export function StyleDeck({
  library,
  labels: t,
  locale,
  initial,
  renderMedia,
  report,
}: Props) {
  const lang = locale === 'zh' || locale === 'ja' ? locale : 'en'
  const available = cards.filter((c) => library.images[c.id])
  const [selected, select] = useState(
    () => available.find((c) => c.id === initial)?.id ?? '',
  )
  const [popular, setPopular] = useState(
    initial === 'popular' && library.works.length > 0,
  )
  const [query, search] = useState('')
  const [group, filter] = useState<string>('all')
  const [model, choose] = useState<Model>('nai')
  const [drafts, change] = useState<Record<string, string>>({})
  const [rev, reset] = useState(0)
  const list = useRef<HTMLDivElement>(null)
  const position = useRef(0)
  const current = available.find((c) => c.id === selected)
  const work = library.works.find((w) => w.key === selected)
  const matched = available.filter(
    (c) =>
      (group === 'all' || c.group === group) &&
      [c.zh, c.en, c.ja, c.tags, c.art, c.motion]
        .join(' ')
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  )
  const ids = popular
    ? library.works.map((w) => w.key)
    : matched.map((c) => c.id)
  const index = ids.indexOf(selected)
  const count = (n: number) => n.toLocaleString(lang)
  const workTitle = (w: Work) =>
    (t as Record<string, string>)[w.key] ?? w.author
  const related = available.find((c) => c.id === work?.style)
  const name = (s: Card) => s[lang]
  const draftKey = selected + '-' + model + '-'
  const prompt = current ? stylePrompts(current)[model] : []
  function go(id: string) {
    const host = list.current
    if (host && !selected) position.current = host.scrollTop
    select(id)
    if (host) {
      host.scrollTop = 0
      host.focus({ preventScroll: true })
      if (!id)
        requestAnimationFrame(() => {
          host.scrollTop = position.current
          host
            .querySelector<HTMLButtonElement>('[data-card="' + selected + '"]')
            ?.focus({ preventScroll: true })
        })
    }
  }
  function showStyles(id: string) {
    setPopular(false)
    filter('all')
    search('')
    position.current = 0
    go(id)
  }
  const header = (
    <div className="sd-row sd-nav">
      <button type="button" className="touch-target-y" onClick={() => go('')}>
        ← {t.back}
      </button>
      <div className="sd-row">
        <span>
          {index + 1} / {ids.length}
        </span>
        <button
          type="button"
          className="touch-target-y"
          aria-label={t.prev}
          disabled={index <= 0}
          onClick={() => go(ids[index - 1])}
        >
          ←
        </button>
        <button
          type="button"
          className="touch-target-y"
          aria-label={t.next}
          disabled={index >= ids.length - 1}
          onClick={() => go(ids[index + 1])}
        >
          →
        </button>
      </div>
    </div>
  )
  return (
    <div
      ref={list}
      className="sd-book"
      tabIndex={-1}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && selected) {
          e.stopPropagation()
          go('')
        }
      }}
    >
      {report?.(current?.id ?? '', current ? models[model] : '')}
      <div className="sd-content">
        {!selected ? (
          <>
            <div className="sd-row sd-top">
              <div className="sd-row">
                <button
                  className="touch-target-y"
                  type="button"
                  aria-pressed={!popular}
                  onClick={() => setPopular(false)}
                >
                  {t.styles} · {available.length}
                </button>
                {library.works.length > 0 && (
                  <button
                    className="touch-target-y"
                    type="button"
                    aria-pressed={popular}
                    onClick={() => setPopular(true)}
                  >
                    {t.works} · {library.works.length}
                  </button>
                )}
              </div>
              <a href={study} target="_blank" rel="noreferrer">
                {t.study} ↗
              </a>
            </div>
            <p className="sd-note">{popular ? t.sample : t.intro}</p>
            {!popular && (
              <div className="sd-row sd-filter">
                <div className="sd-row">
                  {categories.map((g) => (
                    <button
                      type="button"
                      className="touch-target-y"
                      key={g}
                      aria-pressed={group === g}
                      onClick={() => filter(g)}
                    >
                      {t[g]}
                    </button>
                  ))}
                </div>
                <input
                  type="search"
                  value={query}
                  aria-label={t.filter}
                  placeholder={t.filter}
                  onChange={(e) => search(e.target.value)}
                />
              </div>
            )}
            <div className="sd-grid">
              {popular
                ? library.works.map((w) => (
                    <button
                      type="button"
                      className="touch-target-y sd-card"
                      key={w.key}
                      data-card={w.key}
                      onClick={() => go(w.key)}
                    >
                      <div className="sd-art">
                        {renderMedia({
                          file: w.poster ?? w.file,
                          kind: w.poster ? 'image' : w.kind,
                          title: workTitle(w),
                        })}
                      </div>
                      <strong>{workTitle(w)}</strong>
                      <span>{w.model}</span>
                      <span>
                        {t.views} · {count(w.views)}
                      </span>
                    </button>
                  ))
                : matched.map((c) => (
                    <button
                      type="button"
                      className="touch-target-y sd-card"
                      key={c.id}
                      data-card={c.id}
                      onClick={() => go(c.id)}
                    >
                      <div className="sd-art">
                        {renderMedia({
                          file: library.images[c.id],
                          kind: 'image',
                          title: name(c),
                        })}
                      </div>
                      <strong>{name(c)}</strong>
                      <span>{lang === 'en' ? c.zh : c.en}</span>
                    </button>
                  ))}
            </div>
            {!ids.length && <p role="status">{t.empty}</p>}
            {!popular && (
              <a href={source} target="_blank" rel="noreferrer">
                {t.source} ↗
              </a>
            )}
          </>
        ) : (
          header
        )}
        {current && (
          <div className="sd-detail">
            <div>
              <span className="sd-meta">
                {lang === 'en' ? current.zh : current.en}
              </span>
              <h2>{name(current)}</h2>
              <div className="sd-full">
                {renderMedia({
                  file: library.images[current.id],
                  kind: 'image',
                  title: name(current),
                })}
              </div>
              <a href={source} target="_blank" rel="noreferrer">
                {t.source} ↗
              </a>
              <p className="sd-art-note">
                {lang === 'zh' ? current.art + '。' : current.tags}
              </p>
              <p className="sd-note">{t.notice}</p>
              {library.works
                .filter((w) => w.style === current.id)
                .map((w) => (
                  <button
                    type="button"
                    className="touch-target-y sd-cross"
                    key={w.key}
                    onClick={() => {
                      setPopular(true)
                      position.current = 0
                      go(w.key)
                    }}
                  >
                    {t.works} · {workTitle(w)} ↗
                  </button>
                ))}
            </div>
            <div className="sd-editor">
              <div className="sd-row" role="group" aria-label={t.model}>
                {(Object.keys(models) as Model[]).map((m) => (
                  <button
                    type="button"
                    key={m}
                    className="touch-target-y"
                    aria-pressed={model === m}
                    onClick={() => choose(m)}
                  >
                    {m === 'kling' && lang === 'zh' ? '可灵' : models[m]}
                  </button>
                ))}
              </div>
              <p className="sd-note">{t[model]}</p>
              {prompt.map((value: string, i: number) => (
                <PromptField
                  key={draftKey + i + ':' + rev}
                  labels={t}
                  name={
                    model === 'nai'
                      ? [t.global, t.character, t.negative][i]
                      : t.write
                  }
                  value={drafts[draftKey + i] ?? value}
                  edit={(text) =>
                    change((prev) => ({ ...prev, [draftKey + i]: text }))
                  }
                />
              ))}
              <button
                type="button"
                className="touch-target-y"
                disabled={
                  !prompt.some(
                    (v: string, i: number) => v !== (drafts[draftKey + i] ?? v),
                  )
                }
                onClick={() => {
                  change((prev) =>
                    Object.fromEntries(
                      Object.entries(prev).filter(
                        ([k]) => !k.startsWith(draftKey),
                      ),
                    ),
                  )
                  reset((v) => v + 1)
                }}
              >
                {t.reset}
              </button>
            </div>
          </div>
        )}
        {work && (
          <div className="sd-detail">
            <div>
              <span className="sd-meta">
                {work.model}
                {work.kind === 'preview' ? ' · ' + t.preview : ''}
              </span>
              <h2>{workTitle(work)}</h2>
              <div className="sd-full">
                {renderMedia({ ...work, title: workTitle(work) })}
              </div>
              <div className="sd-row">
                <strong>{work.author}</strong>
                <a href={work.source} target="_blank" rel="noreferrer">
                  {t.post} ↗
                </a>
              </div>
              <div className="sd-metrics">
                {(['views', 'reposts', 'likes'] as const).map((key) => (
                  <div key={key}>
                    {t[key]}
                    <strong>{count(work[key])}</strong>
                  </div>
                ))}
              </div>
              <p className="sd-note">
                {work.date} · {t.sample}
              </p>
              {related && (
                <button
                  type="button"
                  className="touch-target-y sd-cross"
                  onClick={() => showStyles(related.id)}
                >
                  {t.related} · {name(related)} →
                </button>
              )}
            </div>
            <div className="sd-editor">
              <PromptField
                key={work.key}
                name={t[work.evidence]}
                value={work.text}
                labels={t}
              />
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

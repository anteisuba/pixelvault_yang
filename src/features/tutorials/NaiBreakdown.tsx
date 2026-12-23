import { useState, type ReactNode } from 'react'
import type { Pair } from './paired'
import type zh from '@/messages/common/zh.json'
import './nai.css'

type Text = typeof zh.Tutorials.nai
type Field = NonNullable<Pair['nai']>[number]
type Mode = 'actual' | 'trio' | 'paint'
const examples: Record<Exclude<Mode, 'actual'>, Field[]> = {
  trio: [
    {
      role: 'global',
      text: '3girls, rooftop, blue sky, sitting, popsicle, summer',
    },
    {
      role: 'character',
      number: 1,
      text: 'girl, short red hair, red tracksuit, hairclip',
      x: 29,
      y: 54,
    },
    {
      role: 'character',
      number: 2,
      text: 'girl, long silver hair, glasses, orange cardigan',
      x: 53,
      y: 52,
    },
    {
      role: 'character',
      number: 3,
      text: 'girl, black hair, ponytail, white hoodie',
      x: 80,
      y: 54,
    },
  ],
  paint: [
    {
      role: 'subject',
      text: '1girl, long hair, sitting, open book, window, potted plant',
      x: 34,
      y: 63,
    },
    {
      role: 'medium',
      text: 'watercolor (medium), traditional media, paper texture',
      x: 28,
      y: 23,
    },
    {
      role: 'light',
      text: 'sunlight, warm colors, pastel colors',
      x: 76,
      y: 31,
    },
  ],
}
const changes = [
  ['rooftop', 'seaside'],
  ['short red hair', 'short blue hair'],
  ['orange cardigan', 'green cardigan'],
  ['ponytail', 'braid'],
  ['open book', 'sketchbook'],
  ['watercolor (medium)', 'colored pencil (medium)'],
  ['warm colors', 'cool colors'],
  ['yellow_scarf', 'blue_scarf'],
  ['holding_cup', 'holding_mug'],
  ['anime coloring', 'flat color'],
  ['cafe', 'library'],
  ['blue sky', 'sunset'],
  ['long hair', 'short hair'],
  ['black hair', 'brown hair'],
  ['blue eyes', 'green eyes'],
  ['day', 'evening'],
]
function change(field: Field, value: string) {
  const choice = changes.find(([word]) =>
    value.split(',').some((token) => token.trim() === word),
  )
  if (choice) {
    const [word, replacement] = choice
    const tokens = value.split(',')
    const i = tokens.findIndex((x) => x.trim() === word)
    tokens[i] = tokens[i].replace(word, replacement)
    return tokens.join(',')
  }
  const add =
    field.role === 'negative'
      ? 'blurry'
      : field.role === 'character'
        ? 'silver hairpin'
        : 'soft light'
  return value.split(',').some((s) => s.trim() === add)
    ? value
        .split(',')
        .filter((x) => x.trim() !== add)
        .join(',')
    : [value, add].filter(Boolean).join(', ')
}

export function NaiBreakdown({
  row,
  samples,
  labels: t,
  renderImage,
  drafts,
  initial = 'actual',
  onPractice,
}: {
  row: Pair
  samples?: { trio: string; paint: string }
  labels: Text
  renderImage: (path: string, alt: string) => ReactNode
  drafts: Map<string, string[]>
  initial?: Mode
  onPractice?: (practice: boolean) => void
}) {
  const [mode, setMode] = useState<Mode>(samples ? initial : 'actual')
  const [active, setActive] = useState(0)
  const [preview, setPreview] = useState(false)
  const [feedback, setFeedback] = useState('')
  const key = (m: Mode) => (m === 'actual' ? row.id : m)
  const fieldsFor = (m: Mode): Field[] =>
    m === 'actual'
      ? (row.nai ?? [{ role: 'global', text: row.prompt }])
      : examples[m]
  const fields = fieldsFor(mode)
  const valuesFor = (m: Mode) =>
    drafts.get(key(m)) ?? fieldsFor(m).map((f) => f.text)
  const [values, setValues] = useState(() => valuesFor(mode))
  const field = fields[active]
  const label = (f: Field) => t[f.role] + (f.number ? ' ' + f.number : '')
  const multi = fields.some((f) => f.role === 'character')
  const manual = fields[0].role === 'scene'
  const title =
    mode === 'trio' ? t.trioTitle : mode === 'paint' ? t.paintTitle : row.title
  const heading =
    mode === 'trio' ? [t.t0, t.t1, t.t2, t.t3][active] : label(field)
  const help =
    mode === 'trio'
      ? [t.globalTip, t.h1, t.h2, t.h3][active]
      : field.role === 'global'
        ? multi
          ? t.globalTip
          : t.singleTip
        : t[`${field.role}Tip`]
  const [question, fix] =
    mode === 'trio'
      ? [t.trioProblem, t.trioFix]
      : mode === 'paint'
        ? [t.paintProblem, t.paintFix]
        : multi
          ? [t.problem, t.fix]
          : [t.singleProblem, t.singleFix]
  const draft = fields.map((f, i) => label(f) + '\n' + values[i]).join('\n\n')
  function edit(i: number, value: string) {
    const next = values.map((v, j) => (j === i ? value : v))
    setValues(next)
    drafts.set(key(mode), next)
    setFeedback('')
  }
  function choose(i: number) {
    setActive(i)
    setPreview(false)
    setFeedback('')
  }
  function save() {
    const a = document.createElement('a')
    a.download = 'nai-' + key(mode) + '.txt'
    a.href = URL.createObjectURL(
      new Blob([draft], { type: 'text/plain;charset=utf-8' }),
    )
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 1000)
  }
  return (
    <section className="nai-board">
      {samples && (
        <div className="nai-tabs">
          {(['actual', 'trio', 'paint'] as const).map((m) => (
            <button
              className="touch-target-y"
              type="button"
              key={m}
              aria-pressed={mode === m}
              onClick={() => {
                setMode(m)
                choose(0)
                setValues(valuesFor(m))
                onPractice?.(m !== 'actual')
              }}
            >
              {t[m]}
            </button>
          ))}
        </div>
      )}
      <div className="nai-layout">
        <div className="nai-sheet">
          <div className="nai-line">
            <strong>{preview ? t.preview : t.version}</strong>
            <small>{t.station}</small>
          </div>
          {preview ? (
            <>
              <pre>{draft}</pre>
              <div className="nai-line">
                <button
                  className="touch-target-y"
                  type="button"
                  onClick={() => setPreview(false)}
                >
                  {t.close}
                </button>
                <button className="touch-target-y" type="button" onClick={save}>
                  {t.save}
                </button>
                <button
                  type="button"
                  className="nai-primary touch-target-y"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(draft)
                      setFeedback(t.copied)
                    } catch {
                      setFeedback(t.select)
                    }
                  }}
                >
                  {t.copy}
                </button>
              </div>
              <small role="status">{feedback}</small>
            </>
          ) : (
            <>
              {fields.map((f, i) => (
                <label key={key(mode) + i}>
                  {label(f)}
                  <textarea
                    spellCheck={false}
                    rows={f.text.length > 200 ? 4 : 2}
                    value={values[i]}
                    onFocus={() => choose(i)}
                    onChange={(e) => edit(i, e.target.value)}
                    data-active={i === active}
                  />
                </label>
              ))}
              <div className="nai-line">
                <button
                  className="touch-target-y"
                  type="button"
                  onClick={() => edit(active, change(field, values[active]))}
                >
                  {t.change}
                </button>
                {values[active] !== field.text && (
                  <button
                    className="touch-target-y"
                    type="button"
                    onClick={() => edit(active, field.text)}
                  >
                    {t.reset}
                  </button>
                )}
                <button
                  type="button"
                  className="nai-primary touch-target-y"
                  onClick={() => setPreview(true)}
                >
                  {t.preview} →
                </button>
              </div>
              <small>{t.note}</small>
            </>
          )}
          {mode === 'actual' && (
            <details>
              <summary>{t.source}</summary>
              <pre>{row.prompt}</pre>
            </details>
          )}
        </div>
        <div className="nai-study">
          <small>
            {mode === 'actual' ? (
              <>
                {row.model} · {row.author}{' '}
                {row.source && (
                  <a href={row.source} target="_blank" rel="noreferrer">
                    {t.origin} ↗
                  </a>
                )}
              </>
            ) : (
              t.practice
            )}
          </small>
          <h2>{title}</h2>
          <div className="nai-art">
            {renderImage(mode === 'actual' ? row.file : samples![mode], title)}
            {fields.map((f, i) =>
              f.x != null && f.y != null ? (
                <button
                  className="touch-target"
                  type="button"
                  key={i}
                  style={{ left: f.x + '%', top: f.y + '%' }}
                  aria-label={label(f)}
                  aria-pressed={active === i}
                  onClick={() => choose(i)}
                >
                  {f.number ?? (fields[0].x == null ? i : i + 1)}
                </button>
              ) : null,
            )}
          </div>
          <div className="nai-tabs">
            {fields.map((f, i) => (
              <button
                className="touch-target-y"
                type="button"
                key={i}
                aria-pressed={active === i}
                onClick={() => choose(i)}
              >
                {label(f)}
              </button>
            ))}
          </div>
          <div className="nai-sheet">
            <div className="nai-line">
              <strong>{heading}</strong>
              <small>
                {t.station.split(' · ')[0]} · {label(field)}
              </small>
            </div>
            <p>{help}</p>
            <div className="nai-code">
              <small>{t.sample}</small>
              <code>{field.text}</code>
            </div>
          </div>
          <details key={mode}>
            <summary>{question}</summary>
            <p>{fix}</p>
          </details>
          {mode === 'actual' && (manual || fields.some((f) => f.x != null)) && (
            <small>{manual ? t.manual : t.anchor}</small>
          )}
        </div>
      </div>
    </section>
  )
}

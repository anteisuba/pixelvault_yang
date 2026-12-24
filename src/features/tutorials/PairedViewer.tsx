'use client'

import { useDeferredValue, useEffect, useMemo, useState } from 'react'
import { useTranslations } from 'next-intl'

import VideoPlayer from '@/components/business/VideoPlayer'
import { NaiBreakdown } from './NaiBreakdown'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { useReportLibraryScreen } from '@/hooks/use-library-view'
import { readLocalMedia, type LocalLibrary } from './hooks'
import {
  families,
  familyId,
  modelGroup,
  rankPairs,
  topicKeys,
  type Pair,
} from './paired'

export function Artwork({
  row,
  directory,
}: {
  row: Pick<Pair, 'file' | 'kind' | 'title'>
  directory: FileSystemDirectoryHandle
}) {
  const t = useTranslations('Tutorials')
  const [url, setUrl] = useState<string | null>(null)
  useEffect(() => {
    let closed = false
    let objectUrl: string | undefined
    void readLocalMedia(directory, row.file)
      .then((file) => {
        if (closed) return
        objectUrl = URL.createObjectURL(file)
        setUrl(objectUrl)
      })
      .catch(() => {
        if (!closed) setUrl('')
      })
    return () => {
      closed = true
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [directory, row.file])
  if (!url)
    return (
      <p role="status" className="p-4 text-2sm text-muted-foreground">
        {t(url === null ? 'loadingFile' : 'missingFile')}
      </p>
    )
  if (row.kind === 'video') return <VideoPlayer src={url} fit="box" />
  // eslint-disable-next-line @next/next/no-img-element -- ephemeral file handle, never sent to an image optimizer
  return <img className="size-full object-contain" alt={row.title} src={url} />
}

export function PairedViewer({
  library,
  model,
  caseId,
  onView,
}: {
  library: LocalLibrary
  model: string
  caseId: string
  onView: (model: string) => void
}) {
  const t = useTranslations('Tutorials')
  const models = useMemo(() => {
    const counts = new Map<string, number>()
    for (const row of library.cases) {
      const id = familyId(row.model)
      if (id) counts.set(id, (counts.get(id) ?? 0) + 1)
    }
    return families.flatMap(({ models: [id], label }) =>
      counts.has(id) ? [{ id, label, count: counts.get(id) }] : [],
    )
  }, [library])
  const linked = library.cases.find((row) => row.id === caseId)
  const preferred = familyId(linked?.model ?? modelGroup(model))
  const [group, setGroup] = useState(
    models.find((m) => m.id === preferred)?.id ?? '',
  )
  const [query, setQuery] = useState('')
  const [kind, setKind] = useState('')
  const [topic, setTopic] = useState('')
  const [selected, setSelected] = useState(caseId)
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [tagDrafts] = useState(() => new Map<string, string[]>())
  const [sampleFor, setSampleFor] = useState('')
  const [copied, setCopied] = useState('')
  const deferred = useDeferredValue(query)
  const results = useMemo(
    () =>
      rankPairs(
        library.cases.filter(
          (r) =>
            (!group || familyId(r.model) === group) &&
            (!topic || r.topics?.some((tag) => tag === topic)) &&
            (!kind ||
              (kind === 'fight'
                ? r.kind === 'video' && r.action
                : kind === 'image'
                  ? r.kind !== 'video'
                  : r.kind === 'video')),
        ),
        deferred,
      ),
    [library, kind, deferred, group, topic],
  )
  const index = Math.max(
    0,
    results.findIndex((r) => r.id === selected),
  )
  const row = results[index]
  const viewed = row?.model
  useEffect(() => {
    if (viewed) onView(viewed)
  }, [viewed, onView])
  const text = row ? (drafts[row.id] ?? row.prompt) : ''
  useReportLibraryScreen({
    kind: 'prompt',
    scope:
      row && row.id === sampleFor
        ? 'NovelAI tag practice. Use the creative tutorial skill, not a community case.'
        : row
          ? 'Tutorial for ' +
            row.model +
            ', case ' +
            row.id +
            '. Read 技能·创作教程.'
          : 'Tutorial collection.',
    visible: [],
  })
  function select(id: string) {
    setSampleFor('')
    setSelected(id)
    setCopied('')
  }
  function edit(value: string) {
    setDrafts((prev) => ({ ...prev, [row.id]: value }))
    setCopied('')
  }
  const input = 'h-11 min-w-0 rounded-xl border bg-background px-3 text-2sm'
  return (
    <div className="h-full overflow-y-auto overscroll-contain">
      <div className="mx-auto max-w-5xl space-y-5 px-4 py-4 md:px-8">
        <div className="flex flex-wrap gap-2">
          <select
            className={input + ' max-w-full'}
            aria-label={t('model')}
            value={group}
            onChange={(e) => {
              setGroup(e.target.value)
              select('')
            }}
          >
            <option value="">{t('allModels')}</option>
            {models.map(({ id, label, count }) => (
              <option key={id} value={id}>
                {label} · {count}
              </option>
            ))}
          </select>
          <select
            className={input}
            aria-label={t('allTopics')}
            value={topic}
            onChange={(e) => {
              setTopic(e.target.value)
              select('')
            }}
          >
            <option value="">{t('allTopics')}</option>
            {topicKeys.map((key) => (
              <option key={key} value={key}>
                {t(`topics.${key}`)}
              </option>
            ))}
          </select>
          <select
            className={input}
            aria-label={t('kind')}
            value={kind}
            onChange={(e) => {
              setKind(e.target.value)
              select('')
            }}
          >
            <option value="">{t('both')}</option>
            <option value="video">{t('video')}</option>
            <option value="image">{t('image')}</option>
            <option value="fight">{t('action')}</option>
          </select>
          <input
            className={input + ' grow'}
            type="search"
            placeholder={t('search')}
            aria-label={t('search')}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value)
              select('')
            }}
          />
        </div>
        {caseId && !linked && selected === caseId && (
          <p role="status">{t('notFound')}</p>
        )}
        {!row ? (
          <p role="status">{t('noPairs')}</p>
        ) : (
          <>
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <h1
                  title={row.title}
                  className="line-clamp-2 text-md font-semibold"
                >
                  {row.title}
                </h1>
                <p className="text-2sm text-muted-foreground">
                  {row.model} · {t(row.kind)} · {t(row.evidence)}
                </p>
              </div>
              <span className="shrink-0 text-2sm tabular-nums">
                {index + 1} / {results.length}
              </span>
            </div>
            {row.model.startsWith('nai-diffusion-') ? (
              <>
                <NaiBreakdown
                  key={row.id}
                  row={row}
                  samples={library.samples}
                  labels={t.raw('nai')}
                  drafts={tagDrafts}
                  onPractice={(isSample) =>
                    setSampleFor(isSample ? row.id : '')
                  }
                  renderImage={(file, title) => (
                    <Artwork
                      key={file}
                      directory={library.directory}
                      row={{ ...row, file, title }}
                    />
                  )}
                />
                <div className="flex items-center justify-between">
                  <Button
                    disabled={!index}
                    variant="secondary"
                    onClick={() => select(results[index - 1].id)}
                  >
                    {t('previous')}
                  </Button>
                  <Button
                    disabled={index + 1 >= results.length}
                    variant="secondary"
                    onClick={() => select(results[index + 1].id)}
                  >
                    {t('next')}
                  </Button>
                </div>
              </>
            ) : (
              <div className="grid items-start gap-5 md:grid-cols-2">
                <div className="min-w-0 space-y-3">
                  <div className="grid aspect-square w-full place-items-center overflow-hidden rounded-2xl bg-muted">
                    <Artwork
                      key={row.id}
                      directory={library.directory}
                      row={row}
                    />
                  </div>
                  <div className="flex items-center justify-between gap-3">
                    <Button
                      variant="secondary"
                      disabled={!index}
                      onClick={() => select(results[index - 1].id)}
                    >
                      {t('previous')}
                    </Button>
                    <div className="truncate text-2sm">
                      {row.author}{' '}
                      {row.source && (
                        <a
                          className="underline underline-offset-4"
                          href={row.source}
                          target="_blank"
                          rel="noreferrer"
                        >
                          {t('origin')} ↗
                        </a>
                      )}
                    </div>
                    <Button
                      variant="secondary"
                      disabled={index + 1 >= results.length}
                      onClick={() => select(results[index + 1].id)}
                    >
                      {t('next')}
                    </Button>
                  </div>
                </div>
                <div className="min-w-0 rounded-2xl bg-muted/50 p-4 md:p-5">
                  <label htmlFor="case-prompt" className="font-semibold">
                    {t('edit')}
                  </label>
                  <Textarea
                    id="case-prompt"
                    className="mt-3 min-h-72 border-border bg-background hover:bg-background focus-visible:bg-background"
                    value={text}
                    onChange={(e) => edit(e.target.value)}
                  />
                  <div className="mt-2 flex flex-wrap gap-2">
                    <Button
                      disabled={!text.trim()}
                      onClick={async () => {
                        try {
                          await navigator.clipboard.writeText(text)
                          setCopied(row.id)
                        } catch {
                          document
                            .querySelector<HTMLTextAreaElement>('#case-prompt')
                            ?.select()
                        }
                      }}
                    >
                      {t(copied === row.id ? 'copied' : 'copy')}
                    </Button>
                    <Button variant="ghost" onClick={() => edit(row.prompt)}>
                      {t('reset')}
                    </Button>
                  </div>
                  <p className="mt-3 text-2xs leading-5 text-muted-foreground">
                    {t('caseNote')}
                  </p>
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  )
}

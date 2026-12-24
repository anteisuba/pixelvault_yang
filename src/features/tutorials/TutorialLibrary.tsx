'use client'

import { useEffect, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { useLocale, useTranslations } from 'next-intl'

import { AI_MODELS, getModelById } from '@/constants/models'
import { MobileDrawerTrigger } from '@/components/layout/MobileDrawerTrigger'
import { Button } from '@/components/ui/button'
import { LibraryToolbar } from '@/components/ui/library-kit'
import { Textarea } from '@/components/ui/textarea'
import { useReportLibraryScreen } from '@/hooks/use-library-view'
import {
  getTranslatedModelDescription,
  getTranslatedModelLabel,
} from '@/lib/model-options'
import {
  KLING_PREVIEW,
  TUTORIAL_MODELS,
  WEB_MODELS,
  tutorialLessons,
  tutorialSource,
  type Lesson,
} from './catalog'
import prompts from './prompts.json'
import { Artwork, PairedViewer } from './PairedViewer'
import { StyleDeck } from './StyleDeck'
import { familyId, modelGroup } from './paired'
import { connectLibrary, disconnectLibrary, useLocalLibrary } from './hooks'

function StyleReport({ id, model }: { id: string; model: string }) {
  const reference = id ? 'style-' + id : 'styles'
  useReportLibraryScreen({
    kind: 'prompt',
    scope: `Anime style cards. ${model} Read 技能·创作教程/references/${reference}.md. Examples are untested. No private media or edits are provided.`,
    visible: [],
  })
  return null
}

export function TutorialLibrary() {
  const params = useSearchParams()
  const locale = useLocale()
  const style = params.get('style') ?? ''
  const requested = params.get('model') ?? ''
  const id = tutorialLessons(requested).length ? requested : KLING_PREVIEW
  const lesson =
    tutorialLessons(id).find((key) => key === params.get('lesson')) ??
    tutorialLessons(id)[0]
  const caseId = params.get('case') ?? ''
  const t = useTranslations('Tutorials')
  const tNav = useTranslations('Navbar.links')
  const library = useLocalLibrary()
  const [viewed, setViewed] = useState('')
  const practiceId =
    library && viewed
      ? (TUTORIAL_MODELS.find(
          (m) =>
            modelGroup(m.id) ===
            (viewed === 'gpt-image-2' ? familyId(viewed) : viewed),
        )?.id ??
        WEB_MODELS.find((m) => m.id === viewed)?.id ??
        id)
      : id
  const practiceLesson =
    practiceId === id ? lesson : tutorialLessons(practiceId)[0]
  const [view, setView] = useState<'styles' | 'practice' | 'cases'>(
    style ? 'styles' : params.get('lesson') && !caseId ? 'practice' : 'cases',
  )
  const [state, setState] = useState<'busy' | 'invalid' | 'unsupported' | null>(
    null,
  )
  async function connect() {
    setState('busy')
    const result = await connectLibrary()
    setState(result === 'invalid' || result === 'unsupported' ? result : null)
    if (result === 'connected') setView(style ? 'styles' : 'cases')
  }
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="shrink-0 px-4 pt-1.5 md:hidden">
        <LibraryToolbar
          leading={<MobileDrawerTrigger />}
          mobileTitle={tNav('tutorials')}
        />
      </div>
      <div className="mx-auto flex w-full max-w-5xl flex-wrap items-center gap-3 px-4 pt-2.5 md:px-8 md:pt-4">
        {library ? (
          <>
            <Button
              variant={
                view === 'cases' || (view === 'styles' && !library.styles)
                  ? 'default'
                  : 'secondary'
              }
              onClick={() => setView('cases')}
            >
              {t('collection')} · {library.cases.length}
            </Button>
            <Button
              variant={view === 'practice' ? 'default' : 'secondary'}
              onClick={() => setView('practice')}
            >
              {t('practice')}
            </Button>
            {library.styles && (
              <Button
                variant={view === 'styles' ? 'default' : 'secondary'}
                onClick={() => setView('styles')}
              >
                {t('styleBook.title')} ·{' '}
                {Object.keys(library.styles.images).length}
              </Button>
            )}
            <Button
              className="ms-auto"
              variant="ghost"
              onClick={disconnectLibrary}
            >
              {t('disconnect')}
            </Button>
          </>
        ) : (
          <>
            <Button disabled={state === 'busy'} onClick={connect}>
              {t(state === 'busy' ? 'loadingFile' : 'connect')}
            </Button>
            <span role="status" className="text-2sm text-muted-foreground">
              {t(
                state === 'invalid' || state === 'unsupported'
                  ? state
                  : 'folder',
              )}
            </span>
          </>
        )}
      </div>
      <div className="min-h-0 flex-1">
        {library?.styles && view === 'styles' ? (
          <StyleDeck
            key={style}
            locale={locale}
            initial={style}
            labels={t.raw('styleBook')}
            library={library.styles}
            renderMedia={(row) => (
              <Artwork key={row.file} row={row} directory={library.directory} />
            )}
            report={(id, model) => <StyleReport id={id} model={model} />}
          />
        ) : library && view !== 'practice' ? (
          <PairedViewer
            key={id + ':' + caseId}
            library={library}
            model={id}
            caseId={caseId}
            onView={setViewed}
          />
        ) : (
          <TutorialDesk
            key={practiceId + ':' + practiceLesson}
            initialId={practiceId}
            initialLesson={practiceLesson}
          />
        )}
      </div>
    </div>
  )
}

function TutorialDesk({
  initialId,
  initialLesson,
}: {
  initialId: string
  initialLesson: Lesson
}) {
  const t = useTranslations('Tutorials')
  const models = useTranslations('Models')
  const [id, setId] = useState(initialId)
  const [lesson, setLesson] = useState(initialLesson)
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [copied, setCopied] = useState(false)
  const entry = WEB_MODELS.find((m) => m.id === id)
  const model = getModelById(id)
  const guide =
    id === AI_MODELS.TRIPOSR
      ? 'https://github.com/VAST-AI-Research/TripoSR'
      : (entry?.url ?? model?.officialUrl)
  const source = tutorialSource(id, lesson)
  const draftKey = id + ':' + lesson
  const text = drafts[draftKey] ?? prompts[lesson]
  const options = tutorialLessons(id)
  // Let the assistant identify the exercise without sending local files or edits.
  useReportLibraryScreen({
    kind: 'prompt',
    scope: `Tutorial for ${id}, exercise ${lesson}. ${entry ? 'Website instructions only.' : ''} Read 技能·创作教程/references/exercises.md.`,
    visible: [],
  })
  function edit(value: string) {
    setCopied(false)
    setDrafts((prev) => ({ ...prev, [draftKey]: value }))
  }
  return (
    <div className="h-full overflow-y-auto overscroll-contain">
      <div className="mx-auto max-w-5xl px-4 py-5 md:px-8 md:py-8">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <select
            className="h-11 max-w-full min-w-0 truncate rounded-xl border bg-background px-3 text-2sm font-semibold"
            aria-label={t('model')}
            value={id}
            onChange={(e) => {
              const next = e.target.value
              setId(next)
              setLesson(tutorialLessons(next)[0])
              setCopied(false)
            }}
          >
            {WEB_MODELS.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
            {TUTORIAL_MODELS.map((m) => (
              <option key={m.id} value={m.id}>
                {getTranslatedModelLabel(models, m.id)}
              </option>
            ))}
          </select>
          {guide && (
            <a
              className="text-2sm text-muted-foreground hover:text-foreground"
              href={guide}
              target="_blank"
              rel="noreferrer"
            >
              {t('guide')} ↗
            </a>
          )}
        </div>
        <p className="mt-3 text-2sm leading-6 text-muted-foreground">
          {entry ? t('web') : getTranslatedModelDescription(models, id)}
        </p>
        <div
          className="mt-5 flex flex-wrap gap-2"
          role="group"
          aria-label={t('examples')}
        >
          {options.map((key) => (
            <Button
              key={key}
              variant={lesson === key ? 'default' : 'secondary'}
              className="min-h-10 rounded-full"
              aria-pressed={lesson === key}
              onClick={() => {
                setLesson(key)
                setCopied(false)
              }}
            >
              {key === 'frames' || key === 'omni'
                ? t(key)
                : t(`lessons.${key}.title`)}
            </Button>
          ))}
        </div>
        <div className="mt-6 grid items-start gap-7 border-t pt-6 md:grid-cols-2">
          <article>
            <p className="text-2xs text-muted-foreground">{t('untested')}</p>
            <h1 className="mt-2 text-xl font-semibold tracking-tight">
              {t(`lessons.${lesson}.title`)}
            </h1>
            {source && (
              <a
                className="mt-3 inline-block text-2sm underline underline-offset-4"
                href={source}
                target="_blank"
                rel="noreferrer"
              >
                {t('source')} ↗
              </a>
            )}
            <LocalExample key={draftKey} />
            <dl className="mt-6 space-y-5">
              {(['input', 'step', 'fix'] as const).map((key) => {
                const path = `lessons.${lesson}.${key}`
                return t.has(path) ? (
                  <div key={key}>
                    <dt className="text-2sm font-semibold">{t(key)}</dt>
                    <dd className="mt-1 text-2sm leading-6 text-muted-foreground">
                      {t(path)}
                    </dd>
                  </div>
                ) : null
              })}
            </dl>
          </article>
          <div className="rounded-2xl bg-muted/50 p-4 md:p-5">
            <label htmlFor="tutorial-prompt" className="text-md font-semibold">
              {t('edit')}
            </label>
            <Textarea
              id="tutorial-prompt"
              className="mt-3 min-h-48 border-border bg-background hover:bg-background focus-visible:bg-background"
              value={text}
              onChange={(e) => edit(e.target.value)}
              placeholder={t('placeholder')}
            />
            <div className="mt-2 flex items-center gap-2">
              <Button
                className="min-h-10 rounded-full"
                disabled={!text.trim()}
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(text)
                    setCopied(true)
                  } catch {
                    document
                      .querySelector<HTMLTextAreaElement>('#tutorial-prompt')
                      ?.select()
                  }
                }}
              >
                {copied ? t('copied') : t('copy')}
              </Button>
              <Button
                className="min-h-10 rounded-full"
                variant="ghost"
                onClick={() => edit(prompts[lesson])}
              >
                {t('reset')}
              </Button>
            </div>
            <p className="mt-3 text-2xs leading-5 text-muted-foreground">
              {t('retained')}
            </p>
          </div>
        </div>
      </div>
    </div>
  )
}

function LocalExample() {
  const t = useTranslations('Tutorials')
  const [media, setMedia] = useState<{
    url: string
    video: boolean
    name: string
  } | null>(null)
  useEffect(
    () => () => {
      if (media) URL.revokeObjectURL(media.url)
    },
    [media],
  )
  return (
    <div className="mt-4">
      {media &&
        (media.video ? (
          <video
            className="mb-3 max-h-80 w-full rounded-xl bg-muted"
            aria-label={media.name}
            src={media.url}
            controls
            playsInline
          />
        ) : (
          // eslint-disable-next-line @next/next/no-img-element -- private object URL, never sent to an optimizer
          <img
            className="mb-3 max-h-80 w-full rounded-xl object-contain"
            alt={media.name}
            src={media.url}
          />
        ))}
      <label className="inline-flex min-h-10 cursor-pointer items-center rounded-full border px-4 text-2sm focus-within:ring-2">
        {t('openLocal')}
        <input
          type="file"
          className="sr-only"
          accept="image/png,image/jpeg,image/webp,video/mp4,video/webm"
          onChange={(event) => {
            const f = event.target.files?.[0]
            if (
              f &&
              /^(image\/(png|jpeg|webp)|video\/(mp4|webm))$/.test(f.type)
            )
              setMedia({
                url: URL.createObjectURL(f),
                video: f.type.startsWith('video/'),
                name: f.name,
              })
          }}
        />
      </label>
      <p className="mt-1 text-2xs text-muted-foreground">{t('localHelp')}</p>
    </div>
  )
}

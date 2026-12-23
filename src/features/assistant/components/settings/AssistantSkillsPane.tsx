'use client'

import { useState } from 'react'
import { useTranslations } from 'next-intl'
import { ChevronRight, Download, Plus } from '@/components/icons'

import { ASSISTANT_SKILL_LIMITS } from '@/constants/assistant-skills'
import type { UseAssistantSkillsValue } from '@/features/assistant/hooks/use-assistant-skills'
import { getApiErrorMessage } from '@/lib/api-error-message'
import { downloadSkillZip } from '@/lib/skill-export'
import { cn } from '@/lib/utils'
import type { AssistantSkillView } from '@/types/assistant-skill'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { Input } from '@/components/ui/input'
import { SettingsRows, SettingsSection } from '@/components/ui/settings-section'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'

/**
 * 技能页（助手第 7b 步，owner 10-23）：内置 / 我的两组；每行开关；点开看全文和参考文件。
 *
 * ⭐ 内置的只能看，或「改成我的版本」（抄一份来改；删掉你那份 = 回到内置原样）。
 * ⭐ 我的能改、能删；助手不会自己读，只在你打「/名字」时用。
 * ⭐ 每份都能导出成标准 SKILL.md 包（zip），拿到别的 AI 里直接用。
 * ⚠ 先做功能，样子用现有组件拼（同 LoRA 收藏那一步），统一库组件时再整理。
 */

type Editing =
  | { mode: 'new' }
  | { mode: 'edit'; skill: AssistantSkillView }
  | { mode: 'override'; skill: AssistantSkillView }

export function AssistantSkillsPane({
  skills: store,
}: {
  skills: UseAssistantSkillsValue
}) {
  const t = useTranslations('AssistantSettings')
  const tErrors = useTranslations('Errors')
  const [openSlug, setOpenSlug] = useState<string | null>(null)
  const [editing, setEditing] = useState<Editing | null>(null)

  const builtins = store.skills.filter((skill) => skill.origin !== 'mine')
  const mine = store.skills.filter((skill) => skill.origin === 'mine')
  const errorText = store.error
    ? getApiErrorMessage(
        tErrors,
        store.error.i18nKey ? { i18nKey: store.error.i18nKey } : {},
        t('skills.failed'),
      )
    : null

  const toggle = (skill: AssistantSkillView, enabled: boolean) =>
    skill.origin === 'mine' || (skill.origin === 'override' && skill.id)
      ? store.update(skill.id!, { enabled })
      : store.setBuiltinEnabled(skill.slug, enabled)

  const row = (skill: AssistantSkillView) => (
    <SkillRow
      key={`${skill.origin}:${skill.slug}`}
      skill={skill}
      open={openSlug === `${skill.origin}:${skill.slug}`}
      onOpenChange={(open) =>
        setOpenSlug(open ? `${skill.origin}:${skill.slug}` : null)
      }
      onToggle={(enabled) => void toggle(skill, enabled)}
      onEdit={() =>
        setEditing(
          skill.origin === 'builtin'
            ? { mode: 'override', skill }
            : { mode: 'edit', skill },
        )
      }
      onRemove={skill.id ? () => void store.remove(skill.id!) : undefined}
    />
  )

  if (editing)
    return (
      <SkillEditor
        editing={editing}
        error={errorText}
        onCancel={() => setEditing(null)}
        onSave={async (input) => {
          const ok =
            editing.mode === 'new'
              ? await store.create(input)
              : editing.mode === 'override'
                ? await store.overrideBuiltin(editing.skill.slug, input)
                : await store.update(editing.skill.id!, {
                    ...(editing.skill.origin === 'mine'
                      ? { name: input.name }
                      : {}),
                    description: input.description,
                    body: input.body,
                  })
          if (ok) setEditing(null)
        }}
      />
    )

  return (
    <section
      aria-label={t('tabs.skills')}
      className="flex flex-col gap-5 lg:gap-7"
    >
      {errorText ? (
        <p role="alert" className="text-2sm text-status-risk">
          {errorText}
        </p>
      ) : null}

      {store.isLoading && store.skills.length === 0 ? (
        <p className="text-2sm text-muted-foreground">{t('skills.loading')}</p>
      ) : (
        <>
          <SettingsSection
            title={t('skills.mine')}
            action={
              <Button
                size="sm"
                variant="secondary"
                data-testid="assistant-skill-new"
                disabled={
                  store.skills.length >= ASSISTANT_SKILL_LIMITS.maxSkills
                }
                onClick={() => setEditing({ mode: 'new' })}
                className="touch-target-y h-8 rounded-full"
              >
                <Plus aria-hidden />
                {t('skills.new')}
              </Button>
            }
          >
            {mine.length ? (
              <SettingsRows className="max-lg:rounded-2xl max-lg:bg-card max-lg:px-3.5 max-lg:py-1 max-lg:shadow-ring">
                {mine.map(row)}
              </SettingsRows>
            ) : (
              <p className="py-2 text-2sm text-muted-foreground max-lg:rounded-2xl max-lg:bg-card max-lg:px-4 max-lg:py-4 max-lg:shadow-ring">
                {t('skills.empty')}
              </p>
            )}
          </SettingsSection>
          <SettingsSection title={t('skills.builtin')}>
            <SettingsRows className="max-lg:rounded-2xl max-lg:bg-card max-lg:px-3.5 max-lg:py-1 max-lg:shadow-ring">
              {builtins.map(row)}
            </SettingsRows>
          </SettingsSection>
        </>
      )}
    </section>
  )
}

function SkillRow({
  skill,
  open,
  onOpenChange,
  onToggle,
  onEdit,
  onRemove,
}: {
  skill: AssistantSkillView
  open: boolean
  onOpenChange(open: boolean): void
  onToggle(enabled: boolean): void
  onEdit(): void
  onRemove?: () => void
}) {
  const t = useTranslations('AssistantSettings')
  const tFeedback = useTranslations('Feedback')
  const tSkillSummary = useTranslations('Settings.assistantSkills')
  const [refPath, setRefPath] = useState<string | null>(null)
  const refs = Object.keys(skill.references)
  // 内置技能的 `description` 是写给模型读的英文（SKILL.md frontmatter），⛔ 改它；
  // 给人看的是按 slug 取的三语短说明，没有就回退原文。改过 / 我的照旧显示你写的那句。
  const summary =
    skill.origin === 'builtin' && tSkillSummary.has(skill.slug)
      ? tSkillSummary(skill.slug)
      : skill.description

  return (
    // 行与行之间那道线归外面的 `SettingsRows`；头一行与设置行同高（最矮 44）。
    <div data-testid="assistant-skill-row">
      <div className="flex min-h-11 items-center gap-2 py-2">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => onOpenChange(!open)}
          className="touch-target-y -my-1 -ml-2 flex min-w-0 flex-1 items-center gap-2 rounded-lg py-1 pl-2 text-left transition-colors duration-fast ease-standard hover:tint-hover focus-visible:outline-none focus-visible:shadow-focus coarse:min-h-11"
        >
          <ChevronRight
            aria-hidden
            className={cn(
              'size-3.5 shrink-0 text-muted-foreground transition-transform duration-fast',
              open && 'rotate-90',
            )}
          />
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-1.5 text-2sm font-semibold">
              <span className="truncate">{skill.name}</span>
              {skill.origin === 'override' ? (
                <span className="shrink-0 rounded-full bg-muted px-1.5 text-2xs font-normal text-muted-foreground">
                  {t('skills.overridden')}
                </span>
              ) : null}
            </span>
            <span className="block truncate text-2sm text-muted-foreground">
              {summary}
            </span>
          </span>
        </button>
        <Switch
          aria-label={t('skills.toggle', { name: skill.name })}
          checked={skill.enabled}
          onCheckedChange={onToggle}
        />
      </div>

      {open ? (
        <div className="flex flex-col gap-2.5 pb-3 pl-5.5">
          {skill.origin === 'mine' ? (
            <p className="text-2sm text-muted-foreground">
              {t('skills.slashHint', { name: skill.name })}
            </p>
          ) : null}
          <pre className="max-h-80 overflow-y-auto rounded-12 bg-muted p-3 text-2sm leading-5 whitespace-pre-wrap">
            {skill.body}
          </pre>
          {refs.length ? (
            <div className="flex flex-wrap gap-1.5">
              {refs.map((path) => (
                <Button
                  key={path}
                  size="xs"
                  variant={refPath === path ? 'secondary' : 'ghost'}
                  aria-pressed={refPath === path}
                  onClick={() => setRefPath(refPath === path ? null : path)}
                  className="coarse:h-9"
                >
                  {path}
                </Button>
              ))}
            </div>
          ) : null}
          {refPath && skill.references[refPath] !== undefined ? (
            <pre className="max-h-80 overflow-y-auto rounded-12 bg-muted p-3 text-2sm leading-5 whitespace-pre-wrap">
              {skill.references[refPath]}
            </pre>
          ) : null}
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              size="sm"
              variant="secondary"
              onClick={onEdit}
              className="coarse:h-11"
            >
              {skill.origin === 'builtin'
                ? t('skills.override')
                : t('skills.edit')}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => void downloadSkillZip(skill)}
              className="coarse:h-11"
            >
              <Download aria-hidden />
              {t('skills.export')}
            </Button>
            <span className="flex-1" />
            {onRemove && skill.origin !== 'builtin' ? (
              <ConfirmDialog
                title={
                  skill.origin === 'override'
                    ? t('skills.restoreTitle')
                    : t('skills.deleteTitle')
                }
                description={
                  skill.origin === 'override'
                    ? t('skills.restoreDescription')
                    : tFeedback('deleteDialog.irreversible')
                }
                cancelLabel={tFeedback('deleteDialog.cancel')}
                confirmLabel={
                  skill.origin === 'override'
                    ? t('skills.restore')
                    : tFeedback('deleteDialog.confirm')
                }
                onConfirm={onRemove}
                trigger={
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    data-testid="assistant-skill-delete"
                    className="px-2.5 text-status-risk hover:text-status-risk coarse:h-11"
                  >
                    {skill.origin === 'override'
                      ? t('skills.restore')
                      : t('skills.delete')}
                  </Button>
                }
              />
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  )
}

function SkillEditor({
  editing,
  error,
  onCancel,
  onSave,
}: {
  editing: Editing
  error: string | null
  onCancel(): void
  onSave(input: {
    name: string
    description: string
    body: string
  }): Promise<void>
}) {
  const t = useTranslations('AssistantSettings')
  const source = editing.mode === 'new' ? null : editing.skill
  const [name, setName] = useState(source?.name ?? '')
  const [description, setDescription] = useState(source?.description ?? '')
  const [body, setBody] = useState(source?.body ?? '')
  const [saving, setSaving] = useState(false)
  const nameEditable = editing.mode === 'new' || editing.skill.origin === 'mine'
  const ready =
    name.trim().length > 0 &&
    !/[/\n·・]/.test(name) &&
    description.trim().length > 0 &&
    body.trim().length > 0

  return (
    <section
      aria-label={
        editing.mode === 'new'
          ? t('skills.new')
          : editing.mode === 'override'
            ? t('skills.override')
            : t('skills.edit')
      }
      className="flex flex-col gap-3"
    >
      <label className="flex flex-col gap-1">
        <span className="text-2sm text-muted-foreground">
          {t('skills.nameLabel')}
        </span>
        <Input
          data-testid="assistant-skill-name"
          value={name}
          disabled={!nameEditable}
          maxLength={ASSISTANT_SKILL_LIMITS.maxNameChars}
          placeholder={t('skills.namePlaceholder')}
          onChange={(event) => setName(event.target.value)}
        />
      </label>
      <label className="flex flex-col gap-1">
        <span className="text-2sm text-muted-foreground">
          {t('skills.descriptionLabel')}
        </span>
        <Textarea
          data-testid="assistant-skill-description"
          value={description}
          maxLength={ASSISTANT_SKILL_LIMITS.maxDescriptionChars}
          placeholder={t('skills.descriptionPlaceholder')}
          onChange={(event) => setDescription(event.target.value)}
        />
      </label>
      <label className="flex flex-col gap-1">
        <span className="flex items-baseline gap-2 text-2sm text-muted-foreground">
          <span className="flex-1">{t('skills.bodyLabel')}</span>
          <span className="font-mono text-2xs tabular-nums">
            {body.length} / {ASSISTANT_SKILL_LIMITS.maxBodyChars}
          </span>
        </span>
        <Textarea
          data-testid="assistant-skill-body"
          value={body}
          maxLength={ASSISTANT_SKILL_LIMITS.maxBodyChars}
          placeholder={t('skills.bodyPlaceholder')}
          onChange={(event) => setBody(event.target.value)}
          className="min-h-48 font-mono"
        />
      </label>
      {error ? (
        <p role="alert" className="text-2sm text-status-risk">
          {error}
        </p>
      ) : null}
      <div className="flex items-center justify-end gap-2">
        <Button variant="ghost" onClick={onCancel} className="coarse:h-11">
          {t('skills.cancel')}
        </Button>
        <Button
          data-testid="assistant-skill-save"
          disabled={!ready || saving}
          onClick={async () => {
            setSaving(true)
            await onSave({
              name: name.trim(),
              description: description.trim(),
              body: body.trim(),
            })
            setSaving(false)
          }}
          className="coarse:h-11"
        >
          {t('skills.save')}
        </Button>
      </div>
    </section>
  )
}

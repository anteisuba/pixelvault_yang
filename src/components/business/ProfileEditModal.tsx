'use client'

import {
  useId,
  useRef,
  useState,
  type ChangeEvent,
  type RefObject,
} from 'react'
import Image from 'next/image'
import { useTranslations } from 'next-intl'
import { Camera, Sparkles } from '@/components/icons'
import { toast } from 'sonner'

import { AssistantSettingsDialog } from '@/features/assistant'
import { ProfileAvatar } from '@/components/layout/ProfileAvatar'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
import { PROFILE } from '@/constants/config'
import { getApiErrorMessage } from '@/lib/api-error-message'
import {
  updateProfileAPI,
  uploadAvatarAPI,
  uploadBannerAPI,
} from '@/lib/api-client'
import { Input } from '@/components/ui/input'
import {
  ResponsiveDialog,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogFooter,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from '@/components/ui/responsive-dialog'
import { Textarea } from '@/components/ui/textarea'

interface ProfileEditModalProps {
  currentProfile: {
    username: string
    displayName: string | null
    avatarUrl: string | null
    bannerUrl?: string | null
    bio: string | null
    isPublic: boolean
  }
  open: boolean
  onClose: () => void
  onSaved: () => void
}

/**
 * 编辑资料。⚠ 弹窗一直挂着、只切 `open`（⛔ 调用方条件渲染：一关就拆，收起那一拍没得画）；
 * 表单在内容里，收起放完才卸载，所以再打开仍是页面上那一份。
 */
export function ProfileEditModal({
  open,
  onClose,
  ...form
}: ProfileEditModalProps) {
  const t = useTranslations('CreatorProfile')
  const usernameInputRef = useRef<HTMLInputElement>(null)
  return (
    <ResponsiveDialog open={open} onOpenChange={(next) => !next && onClose()}>
      <ResponsiveDialogContent
        className="p-0 max-md:w-full max-md:rounded-b-none"
        mobileBodyClassName="px-0 pt-0"
        flushMobileBottom
        closeLabel={t('close')}
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          usernameInputRef.current?.focus()
        }}
      >
        <ProfileEditForm
          {...form}
          onClose={onClose}
          usernameInputRef={usernameInputRef}
        />
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  )
}

function ProfileEditForm({
  currentProfile,
  onClose,
  onSaved,
  usernameInputRef,
}: Omit<ProfileEditModalProps, 'open'> & {
  usernameInputRef: RefObject<HTMLInputElement | null>
}) {
  const t = useTranslations('CreatorProfile')
  const tErrors = useTranslations('Errors')
  const tAssistant = useTranslations('AssistantSettings')
  /** 助手设置（§8.1 第二入口）—— ⚠ 与账户表单各存各的，两者互不影响保存。 */
  const [assistantSettingsOpen, setAssistantSettingsOpen] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const bannerInputRef = useRef<HTMLInputElement>(null)
  const [username, setUsername] = useState(currentProfile.username)
  const [displayName, setDisplayName] = useState(
    currentProfile.displayName ?? '',
  )
  const [bio, setBio] = useState(currentProfile.bio ?? '')
  const [isPublic, setIsPublic] = useState(currentProfile.isPublic)
  const [avatarPreview, setAvatarPreview] = useState<string | null>(null)
  const [avatarFile, setAvatarFile] = useState<string | null>(null)
  const [bannerPreview, setBannerPreview] = useState<string | null>(null)
  const [bannerFile, setBannerFile] = useState<string | null>(null)
  const [isSaving, setIsSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const usernameId = useId()
  const displayNameId = useId()
  const bioId = useId()
  const profileVisibilityId = useId()

  const displayedBanner = bannerPreview ?? currentProfile.bannerUrl ?? null

  const handleAvatarPick = () => {
    fileInputRef.current?.click()
  }

  const handleBannerPick = () => {
    bannerInputRef.current?.click()
  }

  const handleBannerChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return

    if (!PROFILE.SUPPORTED_IMAGE_TYPES.includes(file.type)) {
      setError(t('unsupportedImageType'))
      return
    }
    if (file.size > PROFILE.BANNER_MAX_SIZE_BYTES) {
      setError(t('bannerTooLarge'))
      return
    }

    setError(null)
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result !== 'string') {
        setError(t('updateFailed'))
        return
      }
      setBannerPreview(reader.result)
      setBannerFile(reader.result)
    }
    reader.readAsDataURL(file)
    e.target.value = ''
  }

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return

    if (!PROFILE.SUPPORTED_IMAGE_TYPES.includes(file.type)) {
      setError(t('unsupportedImageType'))
      return
    }
    if (file.size > PROFILE.AVATAR_MAX_SIZE_BYTES) {
      setError(t('avatarTooLarge'))
      return
    }

    setError(null)
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result !== 'string') {
        setError(t('updateFailed'))
        return
      }

      const dataUrl = reader.result
      setAvatarPreview(dataUrl)
      setAvatarFile(dataUrl)
    }
    reader.readAsDataURL(file)
    e.target.value = ''
  }

  const handleSave = async () => {
    setError(null)
    setIsSaving(true)

    try {
      if (avatarFile) {
        const avatarRes = await uploadAvatarAPI(avatarFile)
        if (!avatarRes.success) {
          setError(getApiErrorMessage(tErrors, avatarRes, t('updateFailed')))
          return
        }
      }

      if (bannerFile) {
        const bannerRes = await uploadBannerAPI(bannerFile)
        if (!bannerRes.success) {
          setError(getApiErrorMessage(tErrors, bannerRes, t('updateFailed')))
          return
        }
      }

      const response = await updateProfileAPI({
        username: username !== currentProfile.username ? username : undefined,
        displayName: displayName || null,
        bio: bio || null,
        isPublic,
      })

      if (response.success) {
        toast.success(t('profileUpdated'))
        onSaved()
        return
      }

      setError(getApiErrorMessage(tErrors, response, t('updateFailed')))
    } finally {
      setIsSaving(false)
    }
  }

  return (
    <>
      <ResponsiveDialogHeader className="space-y-2 border-b border-border/70 px-6 py-5 text-left">
        <ResponsiveDialogTitle>{t('editProfile')}</ResponsiveDialogTitle>
        <ResponsiveDialogDescription className="sr-only">
          {t('editProfileDescription')}
        </ResponsiveDialogDescription>
      </ResponsiveDialogHeader>

      <div className="space-y-6 px-6 py-5">
        <div className="flex items-center gap-4">
          <button
            type="button"
            onClick={handleAvatarPick}
            className="group relative size-20 shrink-0 overflow-hidden rounded-full bg-muted focus-visible:outline-none focus-visible:shadow-focus"
            aria-label={t('changeAvatar')}
          >
            {avatarPreview ? (
              <Image
                src={avatarPreview}
                alt=""
                width={80}
                height={80}
                className="size-full object-cover"
                unoptimized
              />
            ) : (
              <ProfileAvatar
                avatarUrl={currentProfile.avatarUrl}
                name={currentProfile.displayName ?? currentProfile.username}
                size={80}
                className="size-full"
              />
            )}
            <div className="absolute inset-0 flex items-center justify-center bg-black/45 opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
              <Camera className="size-5 text-white" />
            </div>
          </button>

          <div className="space-y-1">
            <p className="text-2sm font-semibold text-foreground">
              {t('changeAvatar')}
            </p>
            <p className="text-2sm text-muted-foreground">
              {t('unsupportedImageType')} {t('avatarTooLarge')}
            </p>
          </div>

          <input
            ref={fileInputRef}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            className="hidden"
            onChange={handleFileChange}
          />
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-3 rounded-2xl bg-muted p-3">
            <div className="flex min-w-0 items-center gap-3">
              {displayedBanner ? (
                <div className="relative h-11 w-18 shrink-0 overflow-hidden rounded-lg bg-muted">
                  <Image
                    src={displayedBanner}
                    alt=""
                    fill
                    className="object-cover"
                    unoptimized={!!bannerPreview}
                  />
                </div>
              ) : null}
              <div className="min-w-0">
                <p className="text-2sm font-semibold text-foreground">
                  {t('changeBanner')}
                </p>
                <p className="truncate text-2xs text-muted-foreground">
                  {t('bannerTooLarge')}
                </p>
              </div>
            </div>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={handleBannerPick}
              className="shrink-0"
            >
              <Camera className="size-4" />
              {t('changeBanner')}
            </Button>
            <input
              ref={bannerInputRef}
              type="file"
              accept="image/jpeg,image/png,image/webp"
              className="hidden"
              onChange={handleBannerChange}
            />
          </div>
        </div>

        <div className="space-y-4">
          <div className="space-y-1.5">
            <label
              htmlFor={usernameId}
              className="text-2sm font-semibold text-foreground"
            >
              {t('username')}
            </label>
            <div className="flex items-center gap-1 rounded-full bg-muted px-3.5 transition-[background-color,box-shadow] duration-fast hover:bg-fill-strong focus-within:bg-muted focus-within:shadow-focus">
              <span className="text-2sm text-muted-foreground">@</span>
              <Input
                id={usernameId}
                ref={usernameInputRef}
                type="text"
                value={username}
                onChange={(event) =>
                  setUsername(event.target.value.toLowerCase())
                }
                maxLength={PROFILE.USERNAME_MAX_LENGTH}
                bare
                placeholder={t('usernamePlaceholder')}
                autoComplete="username"
              />
            </div>
            <p className="text-2xs text-muted-foreground">
              {t('usernameHint')}
            </p>
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor={displayNameId}
              className="text-2sm font-semibold text-foreground"
            >
              {t('displayName')}
            </label>
            <Input
              id={displayNameId}
              type="text"
              value={displayName}
              onChange={(event) => setDisplayName(event.target.value)}
              maxLength={PROFILE.DISPLAY_NAME_MAX_LENGTH}
              placeholder={t('displayNamePlaceholder')}
              autoComplete="name"
            />
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor={bioId}
              className="flex items-center justify-between gap-3 text-2sm font-semibold text-foreground"
            >
              <span>{t('bio')}</span>
              <span className="text-2xs font-normal text-muted-foreground tabular-nums">
                {bio.length}/{PROFILE.BIO_MAX_LENGTH}
              </span>
            </label>
            <Textarea
              id={bioId}
              value={bio}
              onChange={(event) => setBio(event.target.value)}
              maxLength={PROFILE.BIO_MAX_LENGTH}
              rows={4}
              className="resize-none"
              placeholder={t('bioPlaceholder')}
            />
          </div>

          <div className="flex items-start justify-between gap-4 rounded-2xl bg-muted px-4 py-3">
            <div className="space-y-1">
              <label
                htmlFor={profileVisibilityId}
                className="text-2sm font-semibold text-foreground"
              >
                {t('publicProfile')}
              </label>
              <p className="text-2xs text-muted-foreground">
                {t('publicProfileHint')}
              </p>
            </div>
            <Switch
              id={profileVisibilityId}
              checked={isPublic}
              onCheckedChange={setIsPublic}
            />
          </div>
        </div>

        {/* ── 助手设置的**第二入口**（`pages/assistant-shell.md` §8.1）──────
              ⭐ 打开的是**同一个** `AssistantSettingsDialog`，⛔ 不把 persona 的
                七个字段抄进这张表单：抄一份就有两处要同步，而它们迟早说两句不
                一样的话。§8.1 逐字写着这一条。
              ⚠ 仓库没有 `/settings` 路由，账户编辑就是这张弹层 —— 所以它是助手
                设置在工作台之外唯一够得着的地方。 */}
        <button
          type="button"
          data-testid="profile-assistant-settings"
          onClick={() => setAssistantSettingsOpen(true)}
          className="flex w-full items-center justify-between gap-3 touch-target-y rounded-2xl bg-muted px-4 py-3 text-left transition-colors duration-fast ease-standard hover:tint-hover focus-visible:outline-none focus-visible:shadow-focus"
        >
          <span className="min-w-0">
            <span className="block text-2sm font-semibold text-foreground">
              {tAssistant('title')}
            </span>
            <span className="block text-2xs text-muted-foreground">
              {tAssistant('description')}
            </span>
          </span>
          <Sparkles className="size-4 shrink-0 text-muted-foreground" />
        </button>

        {error ? (
          <p className="rounded-2xl bg-status-risk-surface px-4 py-3 text-2sm text-status-risk">
            {error}
          </p>
        ) : null}
      </div>

      <ResponsiveDialogFooter
        className="sticky bottom-0 z-10 border-t border-border/70 bg-card px-6 pt-4 pb-4 sm:static sm:justify-end"
        style={{
          paddingBottom: 'max(var(--keyboard-safe-area-bottom, 0px), 1.25rem)',
        }}
      >
        <Button variant="secondary" onClick={onClose} disabled={isSaving}>
          {t('cancel')}
        </Button>
        <Button onClick={() => void handleSave()} disabled={isSaving}>
          {isSaving ? <Spinner size="md" /> : null}
          {t('save')}
        </Button>
      </ResponsiveDialogFooter>

      <AssistantSettingsDialog
        open={assistantSettingsOpen}
        onOpenChange={setAssistantSettingsOpen}
      />
    </>
  )
}

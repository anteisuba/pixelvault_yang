'use client'

import { useRef, useState } from 'react'
import Image from 'next/image'
import { useLocale, useTranslations } from 'next-intl'
import {
  UserPlus,
  UserCheck,
  Settings,
  ImageIcon,
  Bookmark,
  Users,
  Camera,
  Link2,
  MoreHorizontal,
} from '@/components/icons'
import { toast } from 'sonner'

import { Button, buttonVariants } from '@/components/ui/button'
import {
  FeedbackButton,
  useButtonFeedback,
} from '@/components/ui/feedback-button'
import { Spinner } from '@/components/ui/spinner'
import { PROFILE } from '@/constants/config'
import { creatorProfilePath } from '@/constants/routes'
import { uploadBannerAPI } from '@/lib/api-client'
import { getApiErrorMessage } from '@/lib/api-error-message'
import type { CreatorProfilePageData } from '@/types'
import { ProfileEditModal } from '@/components/business/ProfileEditModal'
import { AccountMenu } from '@/components/layout/AccountMenu'
import { ProfileAvatar } from '@/components/layout/ProfileAvatar'

interface ProfileHeaderProps {
  profile: CreatorProfilePageData
  onFollow: () => void
  isFollowPending: boolean
  onProfileUpdate?: () => void
}

export function ProfileHeader({
  profile,
  onFollow,
  isFollowPending,
  onProfileUpdate,
}: ProfileHeaderProps) {
  const t = useTranslations('CreatorProfile')
  const tNav = useTranslations('Navbar')
  const [showEditModal, setShowEditModal] = useState(false)
  const [isUploadingBanner, setIsUploadingBanner] = useState(false)
  const linkFeedback = useButtonFeedback()
  const locale = useLocale()
  const bannerInputRef = useRef<HTMLInputElement>(null)

  const { isOwnProfile, isFollowing } = profile.viewerRelation

  const handleBannerPick = () => {
    bannerInputRef.current?.click()
  }

  const handleBannerChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return

    if (!PROFILE.SUPPORTED_IMAGE_TYPES.includes(file.type)) {
      toast.error(t('unsupportedImageType'))
      return
    }
    if (file.size > PROFILE.BANNER_MAX_SIZE_BYTES) {
      toast.error(t('bannerTooLarge'))
      return
    }

    setIsUploadingBanner(true)
    const reader = new FileReader()
    reader.onload = async () => {
      if (typeof reader.result !== 'string') {
        setIsUploadingBanner(false)
        toast.error(t('updateFailed'))
        return
      }

      const dataUrl = reader.result
      const res = await uploadBannerAPI(dataUrl)
      setIsUploadingBanner(false)
      if (res.success) {
        toast.success(t('bannerUpdated'))
        onProfileUpdate?.()
      } else {
        toast.error(getApiErrorMessage(t, res, t('updateFailed')))
      }
    }
    reader.readAsDataURL(file)
    e.target.value = ''
  }

  const displayName = profile.displayName ?? profile.username

  // ⛔ 复制地址栏：自己看到的是 `/u/me`，发给别人就成了对方自己的主页。
  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(
        `${window.location.origin}/${locale}${creatorProfilePath(profile.username)}`,
      )
      linkFeedback.show({ label: t('linkCopied') })
    } catch {
      toast.error(t('copyLinkFailed'))
    }
  }

  return (
    <>
      {/* 封面：只有用户自己传过才画（ui-spec §1：⛔ 渐变横幅）；自己的封面右下角可就地换。 */}
      {profile.bannerUrl ? (
        <div className="relative mx-3 mt-3 h-36 overflow-hidden rounded-2xl sm:mx-6 sm:mt-4 md:h-44">
          <Image
            src={profile.bannerUrl}
            alt=""
            fill
            className="object-cover"
            priority
          />
          {isOwnProfile ? (
            <Button
              type="button"
              variant="secondary"
              size="icon-sm"
              onClick={handleBannerPick}
              disabled={isUploadingBanner}
              aria-label={t('changeBanner')}
              className="touch-target absolute right-2.5 bottom-2.5 size-8 rounded-full border-0 bg-black/45 text-white backdrop-blur-md lg:hidden"
            >
              {isUploadingBanner ? (
                <Spinner size="sm" />
              ) : (
                <Camera className="size-4" />
              )}
            </Button>
          ) : null}
        </div>
      ) : null}

      <div className="relative mx-auto max-w-content px-4 pt-5 pb-5 sm:px-6 sm:pt-6 sm:pb-6">
        <div className="flex flex-col items-center gap-3.5 sm:flex-row sm:items-center sm:gap-5">
          {/* ui-spec §9 Avatar：平圆、没边没影，没图写第一个字（64 档）。 */}
          <ProfileAvatar
            avatarUrl={profile.avatarUrl}
            name={displayName}
            size={64}
            className="size-16"
          />

          <div className="min-w-0 flex-1 text-center sm:text-left">
            <div className="flex flex-col items-center gap-0.5 sm:flex-row sm:items-baseline sm:gap-3">
              <h1 className="truncate text-xl font-semibold text-foreground">
                {displayName}
              </h1>
              <span className="text-2sm text-muted-foreground">
                @{profile.username}
              </span>
            </div>

            {profile.bio && (
              <p className="mt-1.5 max-w-md text-2sm leading-relaxed text-muted-foreground">
                {profile.bio}
              </p>
            )}
          </div>

          <div className="flex shrink-0 flex-wrap items-center justify-center gap-2">
            {isOwnProfile ? (
              <>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => setShowEditModal(true)}
                >
                  <Settings className="size-4" />
                  {t('editProfile')}
                </Button>
                <Button
                  variant="secondary"
                  size="icon-sm"
                  onClick={handleBannerPick}
                  disabled={isUploadingBanner}
                  aria-label={t('changeBanner')}
                  className="max-lg:hidden"
                >
                  {isUploadingBanner ? (
                    <Spinner size="md" />
                  ) : (
                    <Camera className="size-4" />
                  )}
                </Button>
                <input
                  ref={bannerInputRef}
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  className="hidden"
                  onChange={handleBannerChange}
                />
                {/* 手机（<1024）没有左栏底行那颗账号菜单：头部只留「编辑资料 + ⋯」两颗清晰入口，
                    更换封面收进编辑资料抽屉，提示词统一由「我的」列表进入。 */}
                <AccountMenu side="bottom" align="end">
                  <Button
                    variant="secondary"
                    size="icon-sm"
                    aria-label={tNav('settings')}
                    className="lg:hidden"
                  >
                    <MoreHorizontal className="size-4" />
                  </Button>
                </AccountMenu>
              </>
            ) : (
              <Button
                variant={isFollowing ? 'secondary' : 'default'}
                size="sm"
                onClick={onFollow}
                disabled={isFollowPending}
              >
                {isFollowing ? (
                  <>
                    <UserCheck className="size-4" />
                    {t('following')}
                  </>
                ) : (
                  <>
                    <UserPlus className="size-4" />
                    {t('follow')}
                  </>
                )}
              </Button>
            )}
            {profile.isPublic ? (
              <FeedbackButton
                feedback={linkFeedback.feedback}
                onClick={() => void copyLink()}
                className={buttonVariants({ variant: 'secondary', size: 'sm' })}
              >
                <Link2 className="size-4" aria-hidden />
                {t('copyLink')}
              </FeedbackButton>
            ) : null}
          </div>
        </div>

        <div className="mt-4 flex items-center justify-center gap-5 sm:justify-start">
          <div className="flex items-center gap-1.5 text-2sm text-muted-foreground">
            <ImageIcon className="size-3.5" />
            <span className="font-semibold text-foreground tabular-nums">
              {profile.publicImageCount}
            </span>
            <span>{t('works')}</span>
          </div>
          <div className="flex items-center gap-1.5 text-2sm text-muted-foreground">
            <Bookmark className="size-3.5" />
            <span className="font-semibold text-foreground tabular-nums">
              {profile.likeCount}
            </span>
            <span>{t('likes')}</span>
          </div>
          <div className="flex items-center gap-1.5 text-2sm text-muted-foreground">
            <Users className="size-3.5" />
            <span className="font-semibold text-foreground tabular-nums">
              {profile.followerCount}
            </span>
            <span>{t('followers')}</span>
          </div>
        </div>
      </div>

      {/* Edit modal */}
      {isOwnProfile ? (
        <ProfileEditModal
          open={showEditModal}
          currentProfile={{
            username: profile.username,
            displayName: profile.displayName,
            avatarUrl: profile.avatarUrl,
            bannerUrl: profile.bannerUrl,
            bio: profile.bio,
            isPublic: profile.isPublic,
          }}
          onClose={() => setShowEditModal(false)}
          onSaved={() => {
            setShowEditModal(false)
            onProfileUpdate?.()
          }}
        />
      ) : null}
    </>
  )
}

'use client'

import { useTranslations } from 'next-intl'

import {
  CHARACTER_PAGE_TABS,
  type CharacterPageTab,
} from '@/constants/cards/chub-library'
import { Plus, Upload } from '@/components/icons'
import { MobileDrawerTrigger } from '@/components/layout/MobileDrawerTrigger'
import { Button } from '@/components/ui/button'
import { LibraryScopeSelect, LibraryToolbar } from '@/components/ui/library-kit'
import {
  ResponsiveMenu,
  ResponsiveMenuContent,
  ResponsiveMenuItem,
  ResponsiveMenuTrigger,
} from '@/components/ui/responsive-menu'
import { Spinner } from '@/components/ui/spinner'
import {
  CharacterWorksSegmented,
  type CharacterWorkGroup,
} from '@/features/cards/components/CharacterOverview'

/**
 * 手机角色页的顶栏：库骨架那两行（`LibraryToolbar`，和素材 / 画廊同一副）——
 * 抽屉键 · 我的角色 / 卡库 ▾ ……… 搜索 · ＋（新角色 / 导入酒馆卡）；第二行作品切换条（不止一部作品时）。
 */
export function CharacterPhoneBar({
  tab,
  onTabChange,
  works,
  workKey,
  onWorkKeyChange,
  query,
  onQueryChange,
  searchPlaceholder,
  importing,
  onNew,
  onImport,
}: {
  tab: CharacterPageTab
  onTabChange(tab: CharacterPageTab): void
  works: readonly CharacterWorkGroup[]
  workKey: string | null
  onWorkKeyChange(key: string | null): void
  query: string
  onQueryChange(query: string): void
  searchPlaceholder: string
  importing: boolean
  onNew(): void
  onImport(): void
}) {
  const t = useTranslations('CharacterRoster')
  return (
    <>
      <h1 className="sr-only">{t('title')}</h1>
      <LibraryToolbar
        className="shrink-0"
        leading={<MobileDrawerTrigger />}
        scope={
          <LibraryScopeSelect
            label={t('title')}
            value={tab}
            items={[
              { value: CHARACTER_PAGE_TABS.roster, label: t('tabRoster') },
              { value: CHARACTER_PAGE_TABS.library, label: t('tabLibrary') },
            ]}
            onChange={onTabChange}
          />
        }
        segments={
          tab === CHARACTER_PAGE_TABS.roster &&
          (works.length > 1 || workKey) ? (
            <CharacterWorksSegmented
              groups={works}
              workKey={workKey}
              onChange={onWorkKeyChange}
            />
          ) : undefined
        }
        search={{
          value: query,
          onChange: onQueryChange,
          placeholder: searchPlaceholder,
          label: t('phone.search'),
        }}
        mobileAction={
          <ResponsiveMenu>
            <ResponsiveMenuTrigger asChild>
              <Button
                type="button"
                size="icon"
                aria-label={t('phone.add')}
                data-testid="roster-phone-add"
                disabled={importing}
              >
                {importing ? <Spinner size="sm" /> : <Plus aria-hidden />}
              </Button>
            </ResponsiveMenuTrigger>
            <ResponsiveMenuContent label={t('phone.add')} align="end">
              <ResponsiveMenuItem onSelect={onNew}>
                <Plus aria-hidden />
                {t('newCharacter')}
              </ResponsiveMenuItem>
              <ResponsiveMenuItem onSelect={onImport}>
                <Upload aria-hidden />
                {t('importCard')}
              </ResponsiveMenuItem>
            </ResponsiveMenuContent>
          </ResponsiveMenu>
        }
      />
    </>
  )
}

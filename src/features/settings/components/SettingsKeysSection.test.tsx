/**
 * L2b：key 页连真 `ApiKeysProvider`（真 useApiKeys，体检结果读真 localStorage 缓存）、
 * 真 `useMonthlyUsage`、真 `QuickSetupDialog`，只假网络与路由跳转。
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { AI_PROVIDER_ENDPOINTS } from '@/constants/config'
import { AI_MODELS } from '@/constants/models'
import {
  AI_ADAPTER_TYPES,
  getDefaultProviderConfig,
  getProviderLabel,
} from '@/constants/providers'
import { ApiKeysProvider } from '@/contexts/api-keys-context'
import { fakeServer, message, renderWithApp } from '@/test/app-harness'
import {
  apiKeyRecord,
  fakeApiKeyRoutes,
  runIdleCallbacksNow,
} from '@/test/fake-routes'
import type { ApiKeyHealthStatus, UserApiKeyRecord } from '@/types'
import type { MonthlyUsageRow } from '@/types/usage'

import { SettingsKeysSection } from './SettingsKeysSection'

// 每例换一个登录用户：真 useApiKeys 的名单按用户缓存在模块里。
const auth = vi.hoisted(() => ({ userId: 'user_0' }))
vi.mock('@clerk/nextjs', () => ({
  useAuth: () => ({ userId: auth.userId, isSignedIn: true, isLoaded: true }),
}))

const navigation = vi.hoisted(() => ({
  replace: vi.fn(),
  search: new URLSearchParams(),
}))
vi.mock('next/navigation', () => ({
  useSearchParams: () => navigation.search,
}))
vi.mock('@/i18n/navigation', () => ({
  useRouter: () => ({ replace: navigation.replace, push: vi.fn() }),
  usePathname: () => '/settings/keys',
  Link: ({ children, href }: { children: React.ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
}))

const t = (key: string, values: Record<string, string> = {}) =>
  message(`Settings.keys.${key}`).replace(
    /\{(\w+)\}/g,
    (_, name: string) => values[name] ?? `{${name}}`,
  )
const providerName = (adapter: AI_ADAPTER_TYPES) =>
  getProviderLabel(getDefaultProviderConfig(adapter))

let userSeq = 0
beforeEach(() => {
  userSeq += 1
  auth.userId = `user_${userSeq}`
  navigation.replace.mockReset()
  navigation.search = new URLSearchParams()
  localStorage.clear()
  runIdleCallbacksNow()
})

async function mountWith(
  keys: UserApiKeyRecord[],
  health: Record<string, ApiKeyHealthStatus> = {},
  usage: MonthlyUsageRow[] = [],
) {
  const server = fakeApiKeyRoutes(fakeServer(), keys, { health, usage })
  const view = renderWithApp(<SettingsKeysSection />, {
    inner: ApiKeysProvider,
  })
  await waitFor(() =>
    expect(server.requests.map((r) => r.path)).toContain('/api/api-keys'),
  )
  return { ...view, server }
}

/** 行的可读快照：provider 名 + 状态一句。 */
function rowSummaries(): string[] {
  return screen
    .getAllByRole('listitem')
    .map((item) => item.textContent ?? '')
    .filter(Boolean)
}

describe('SettingsKeysSection', () => {
  it('失效的排最前，再是配好的，最后未配置', async () => {
    await mountWith(
      [
        apiKeyRecord('fal-1', AI_ADAPTER_TYPES.FAL, 'fal.ai'),
        apiKeyRecord('openai-1', AI_ADAPTER_TYPES.OPENAI, 'OpenAI'),
      ],
      { 'fal-1': 'available', 'openai-1': 'failed' },
    )

    await waitFor(() =>
      expect(rowSummaries().some((text) => text.includes('OpenAI'))).toBe(true),
    )
    const summaries = rowSummaries()
    const openAiIndex = summaries.findIndex((text) => text.includes('OpenAI'))
    const falIndex = summaries.findIndex((text) => text.includes('fal.ai'))
    const unconfiguredIndex = summaries.findIndex((text) =>
      text.includes(t('status.unconfigured')),
    )

    expect(openAiIndex).toBeLessThan(falIndex)
    expect(falIndex).toBeLessThan(unconfiguredIndex)
    // OpenAI 那把没记下原因、也没校验时间戳 —— 状态句退到最笼统、不带时间的那一条。
    expect(summaries[openAiIndex]).toContain(t('failed.other'))
  })

  it('失效行给「换一把」，未配置行给「配置」', async () => {
    await mountWith(
      [apiKeyRecord('openai-1', AI_ADAPTER_TYPES.OPENAI, 'OpenAI')],
      {
        'openai-1': 'failed',
      },
    )

    expect(await screen.findByText(t('replaceKey'))).toBeInTheDocument()
    expect(screen.getAllByText(t('configure')).length).toBeGreaterThan(0)
  })

  describe('失效的一把不是死胡同', () => {
    async function openFailing(id: string) {
      const view = await mountWith(
        [apiKeyRecord(id, AI_ADAPTER_TYPES.OPENAI, 'OpenAI')],
        { [id]: 'failed' },
      )
      fireEvent.click(
        await screen.findByRole('button', {
          name: t('toggleKeys', { provider: 'OpenAI' }),
        }),
      )
      return view
    }
    const recheck = () =>
      fireEvent.click(screen.getByRole('button', { name: t('reverify') }))
    const rowState = () =>
      screen.getAllByTestId('provider-state-dot')[0]?.dataset.state
    const checked = (id: string, error?: string) => () =>
      Response.json({
        success: true,
        data: { id, status: error ? 'failed' : 'available', error },
      })

    it('重新校验：没过就写出为什么，过了就回到可用', async () => {
      const { server } = await openFailing('openai-recheck')
      expect(screen.getByText(t('replaceKey'))).toBeInTheDocument()

      server.on(
        'POST',
        '/api/api-keys/:id/verify',
        checked('openai-recheck', 'HTTP 402'),
      )
      recheck()
      // 行上一句、展开的那一把一句。
      expect(
        await screen.findAllByText(new RegExp(t('failed.noCredit'))),
      ).toHaveLength(2)
      expect(rowState()).toBe('invalid')

      server.on('POST', '/api/api-keys/:id/verify', checked('openai-recheck'))
      recheck()
      await waitFor(() =>
        expect(screen.queryByText(new RegExp(t('failed.noCredit')))).toBeNull(),
      )
      expect(
        screen
          .getAllByTestId('provider-state-dot')
          .filter((dot) => dot.dataset.state === 'healthy'),
      ).toHaveLength(1)
    })

    it('没连上不算失效：不催换 key，写明过会儿再校验', async () => {
      const { server } = await openFailing('openai-offline')
      server.on(
        'POST',
        '/api/api-keys/:id/verify',
        checked('openai-offline', 'The operation was aborted due to timeout'),
      )
      recheck()
      await waitFor(() => expect(rowState()).toBe('unverified'))
      expect(
        screen.getAllByText(new RegExp(t('failed.unreachable'))),
      ).toHaveLength(2)
      expect(screen.queryByText(t('replaceKey'))).toBeNull()
    })

    it('能删：过正中弹窗，删完这一行塌回未配置', async () => {
      const { server } = await openFailing('openai-delete')
      server.on(
        'DELETE',
        '/api/api-keys/:id',
        () => new Response(null, { status: 204 }),
      )
      fireEvent.click(
        screen.getByRole('button', {
          name: t('deleteKey', { label: 'OpenAI' }),
        }),
      )
      fireEvent.click(
        within(await screen.findByRole('alertdialog')).getByRole('button', {
          name: t('deleteDialog.confirm'),
        }),
      )
      await waitFor(() =>
        expect(screen.queryByText(t('replaceKey'))).toBeNull(),
      )
      expect(server.requests).toContainEqual({
        method: 'DELETE',
        path: '/api/api-keys/openai-delete',
      })
    })
  })

  it('配好的一家能展开看每一把，展开后才有「再加一把」', async () => {
    await mountWith(
      [
        apiKeyRecord('fal-1', AI_ADAPTER_TYPES.FAL, 'personal', 'fal.ai'),
        apiKeyRecord('fal-2', AI_ADAPTER_TYPES.FAL, 'work', 'fal.ai'),
      ],
      { 'fal-1': 'available', 'fal-2': 'available' },
    )

    const toggle = await screen.findByRole('button', {
      name: t('toggleKeys', { provider: 'fal.ai' }),
    })
    expect(screen.queryByText(t('addAnother'))).toBeNull()

    fireEvent.click(toggle)

    expect(screen.getByText('personal')).toBeInTheDocument()
    expect(screen.getByText('work')).toBeInTheDocument()
    expect(screen.getByText(t('addAnother'))).toBeInTheDocument()
  })

  it('Sand AI：按 key 的 baseUrl 标国内站 / 海外站', async () => {
    const cnKey: UserApiKeyRecord = {
      ...apiKeyRecord('sand-cn', AI_ADAPTER_TYPES.SAND_AI, 'Sand CN'),
      providerConfig: {
        label: 'Sand AI',
        baseUrl: AI_PROVIDER_ENDPOINTS.SAND_AI_CN,
      },
    }
    const globalKey: UserApiKeyRecord = {
      ...apiKeyRecord('sand-global', AI_ADAPTER_TYPES.SAND_AI, 'Sand Global'),
      providerConfig: {
        label: 'Sand AI',
        baseUrl: AI_PROVIDER_ENDPOINTS.SAND_AI,
      },
    }
    await mountWith([cnKey, globalKey], {
      'sand-cn': 'available',
      'sand-global': 'available',
    })

    fireEvent.click(
      await screen.findByRole('button', {
        name: t('toggleKeys', { provider: 'Sand AI' }),
      }),
    )

    const cnLine = screen.getByText('Sand CN').parentElement as HTMLElement
    const globalLine = screen.getByText('Sand Global')
      .parentElement as HTMLElement
    expect(
      within(cnLine).getByText(t('station.sand_ai_cn')),
    ).toBeInTheDocument()
    expect(
      within(globalLine).getByText(t('station.sand_ai_global')),
    ).toBeInTheDocument()
  })

  describe('字节：两站合成一行（owner 2026-11-11）', () => {
    const cn = {
      ...apiKeyRecord('ark-cn', AI_ADAPTER_TYPES.VOLCENGINE, 'cn key'),
      createdAt: new Date('2026-11-01T00:00:00Z'),
    }
    const intl = {
      ...apiKeyRecord('ark-intl', AI_ADAPTER_TYPES.BYTEPLUS, 'intl key'),
      createdAt: new Date('2026-11-05T00:00:00Z'),
    }
    const health = { 'ark-cn': 'available', 'ark-intl': 'available' } as const

    async function openBytedance(
      keys: UserApiKeyRecord[],
      onPut: () => Response = () =>
        Response.json({ success: false }, { status: 500 }),
    ) {
      const view = await mountWith(keys, health)
      view.server.on('PUT', '/api/api-keys/:id', onPut)
      fireEvent.click(
        await screen.findByRole('button', {
          name: t('toggleKeys', { provider: 'ByteDance' }),
        }),
      )
      return view
    }

    const lineOf = (label: string) =>
      screen.getByText(label).parentElement as HTMLElement

    it('只有一行 ByteDance，两把 key 各标站点；没人标过时最新那把是默认', async () => {
      await openBytedance([cn, intl])

      expect(
        screen.queryByRole('button', {
          name: t('toggleKeys', {
            provider: providerName(AI_ADAPTER_TYPES.BYTEPLUS),
          }),
        }),
      ).toBeNull()
      expect(
        within(lineOf('cn key')).getByText(t('station.volcengine')),
      ).toBeInTheDocument()
      expect(
        within(lineOf('intl key')).getByText(t('defaultBadge')),
      ).toBeInTheDocument()
      expect(
        within(lineOf('cn key')).getByRole('button', { name: t('setDefault') }),
      ).toBeInTheDocument()
    })

    it('只有一把时只标站点，不出默认', async () => {
      await openBytedance([intl])

      expect(
        within(lineOf('intl key')).getByText(t('station.byteplus')),
      ).toBeInTheDocument()
      expect(screen.queryByText(t('defaultBadge'))).toBeNull()
      expect(screen.queryByRole('button', { name: t('setDefault') })).toBeNull()
    })

    it('设为默认：小标换到那一把，不弹提示', async () => {
      const view = await openBytedance([cn, intl], () =>
        Response.json({ success: true, data: { ...cn, isDefault: true } }),
      )

      fireEvent.click(
        within(lineOf('cn key')).getByRole('button', { name: t('setDefault') }),
      )

      await waitFor(() =>
        expect(
          within(lineOf('cn key')).getByText(t('defaultBadge')),
        ).toBeInTheDocument(),
      )
      expect(
        within(lineOf('intl key')).getByRole('button', {
          name: t('setDefault'),
        }),
      ).toBeInTheDocument()
      expect(screen.queryByRole('alert')).toBeNull()
      expect(view.server.requests).toContainEqual({
        method: 'PUT',
        path: '/api/api-keys/ark-cn',
      })
    })

    it('没设成：小标留在原处，那一行出红字', async () => {
      const view = await openBytedance([cn, intl], () =>
        Response.json({ success: false, error: 'boom' }, { status: 500 }),
      )

      fireEvent.click(
        within(lineOf('cn key')).getByRole('button', { name: t('setDefault') }),
      )

      expect(await screen.findByRole('alert')).toHaveTextContent(
        t('setDefaultFailed'),
      )
      expect(
        within(lineOf('intl key')).getByText(t('defaultBadge')),
      ).toBeInTheDocument()
      expect(view.server.requests).toContainEqual({
        method: 'PUT',
        path: '/api/api-keys/ark-cn',
      })
    })
  })

  it('没有 key 时每家都是「未配置」，没有任何一行写着可用', async () => {
    await mountWith([])

    await waitFor(() =>
      expect(
        screen.getAllByText(t('status.unconfigured')).length,
      ).toBeGreaterThan(1),
    )
    expect(rowSummaries().join('')).not.toContain(t('status.healthy'))
  })

  it('本月花费只出现在有花费的那一家', async () => {
    await mountWith(
      [apiKeyRecord('fal-1', AI_ADAPTER_TYPES.FAL, 'fal.ai')],
      { 'fal-1': 'available' },
      [
        {
          adapterType: 'fal',
          modelId: AI_MODELS.KLING_V3_PRO,
          requests: 12,
          successfulRequests: 12,
        },
      ],
    )

    const spendSuffix = t('monthlySpend', { amount: '' }).trim()
    await waitFor(() =>
      expect(
        screen.getAllByText((text) => text.endsWith(spendSuffix)),
      ).toHaveLength(1),
    )
  })

  it('本浏览器没校验过、但本月有成功调用的 key = 绿点「可用」；只有失败调用的仍是「未校验」', async () => {
    await mountWith(
      [
        apiKeyRecord('fal-1', AI_ADAPTER_TYPES.FAL, 'fal.ai'),
        apiKeyRecord('openai-1', AI_ADAPTER_TYPES.OPENAI, 'OpenAI'),
      ],
      {},
      [
        {
          adapterType: 'fal',
          modelId: AI_MODELS.KLING_V3_PRO,
          requests: 120,
          successfulRequests: 117,
        },
        {
          adapterType: 'openai',
          modelId: AI_MODELS.KLING_V3_PRO,
          requests: 3,
          successfulRequests: 0,
        },
      ],
    )

    await waitFor(() =>
      expect(rowSummaries().find((text) => text.includes('fal.ai'))).toContain(
        t('status.healthyByUsage'),
      ),
    )
    const dots = screen.getAllByTestId('provider-state-dot')
    const states = dots.map((dot) => dot.getAttribute('data-state'))
    expect(states.filter((state) => state === 'healthy')).toHaveLength(1)
    expect(rowSummaries().find((text) => text.includes('OpenAI'))).toContain(
      t('status.unverified'),
    )
  })

  it('校验失败的 key 即使本月有成功调用也仍是「失效」', async () => {
    await mountWith(
      [apiKeyRecord('fal-1', AI_ADAPTER_TYPES.FAL, 'fal.ai')],
      { 'fal-1': 'failed' },
      [
        {
          adapterType: 'fal',
          modelId: AI_MODELS.KLING_V3_PRO,
          requests: 5,
          successfulRequests: 5,
        },
      ],
    )

    await waitFor(() =>
      expect(rowSummaries().find((text) => text.includes('fal.ai'))).toContain(
        t('failed.other'),
      ),
    )
  })

  it('?setup= 带着 provider 进来就打开它的配置弹窗；关掉时去掉这个参数、留下 from', async () => {
    navigation.search = new URLSearchParams(
      `from=${encodeURIComponent('/studio/image')}&setup=${AI_ADAPTER_TYPES.OPENAI}`,
    )
    await mountWith([])

    const dialog = await screen.findByRole('dialog')
    expect(
      within(dialog).getAllByText(
        new RegExp(providerName(AI_ADAPTER_TYPES.OPENAI)),
      ).length,
    ).toBeGreaterThan(0)
    fireEvent.keyDown(dialog, { key: 'Escape' })

    await waitFor(() =>
      expect(navigation.replace).toHaveBeenCalledWith(
        '/settings/keys?from=%2Fstudio%2Fimage',
      ),
    )
  })

  it('?setup= 写了不认识的 provider 时什么都不弹', async () => {
    navigation.search = new URLSearchParams('setup=not-a-provider')
    await mountWith([])
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('没有 ?setup= 时不自己弹', async () => {
    await mountWith([])
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

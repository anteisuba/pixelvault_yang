import { fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { API_ENDPOINTS } from '@/constants/config'
import { AI_MODELS } from '@/constants/models'
import { AI_ADAPTER_TYPES, API_KEY_PAGE_URLS } from '@/constants/providers'
import { ROUTES } from '@/constants/routes'
import { message as M } from '@/test/app-harness'
import { text } from '@/test/i18n-text'
import { fakeStudioServer, renderWithStudio } from '@/test/studio-harness'

import { QuickSetupDialog } from './QuickSetupDialog'

vi.mock('@clerk/nextjs', () => ({
  useAuth: () => ({ isLoaded: true, isSignedIn: true, userId: 'user-a' }),
}))
vi.mock('@/i18n/navigation', () => ({
  usePathname: () => '/studio/image',
  useRouter: () => ({ push: vi.fn() }),
}))

const ok = (data: unknown) => Response.json({ success: true, data })

let server: ReturnType<typeof fakeStudioServer>
beforeEach(() => {
  // 只假网络：存 key → 回新 id；验证 → 可用。
  server = fakeStudioServer()
    .on('POST', API_ENDPOINTS.API_KEYS, () =>
      ok({
        id: 'edit-key',
        adapterType: AI_ADAPTER_TYPES.IDEOGRAM,
        label: 'Ideogram 4.5',
        maskedKey: '••••',
        isActive: true,
        createdAt: new Date().toISOString(),
      }),
    )
    .on(
      'POST',
      `${API_ENDPOINTS.API_KEYS}/:id/verify`,
      (_request, { params }) =>
        params.then(({ id }) => ok({ id, status: 'available' })),
    )
})
afterEach(() => vi.unstubAllGlobals())

function renderDialog(onOpenChange = vi.fn()) {
  renderWithStudio(
    <QuickSetupDialog
      open
      onOpenChange={onOpenChange}
      modelId="fal-ai/flux-2-pro"
      modelLabel="fal.ai"
      adapterType={AI_ADAPTER_TYPES.FAL}
      optionId="workspace:fal-ai/flux-2-pro"
    />,
  )
  return onOpenChange
}

describe('QuickSetupDialog', () => {
  it('configures an edit key without replacing the generation model selection', async () => {
    const onVerified = vi.fn()
    const { studio } = renderWithStudio(
      <QuickSetupDialog
        open
        onOpenChange={vi.fn()}
        modelId="ideogram-4.5"
        modelLabel="Ideogram 4.5"
        adapterType={AI_ADAPTER_TYPES.IDEOGRAM}
        optionId="edit:ideogram-4.5"
        selectStudioModel={false}
        onVerified={onVerified}
      />,
    )
    const selectedBefore = studio.current.state.selectedOptionId

    fireEvent.change(screen.getByLabelText(M('QuickSetup.step2')), {
      target: { value: 'test-edit-key-value' },
    })
    fireEvent.click(
      screen.getByRole('button', { name: M('QuickSetup.verify') }),
    )

    await waitFor(() =>
      expect(onVerified).toHaveBeenCalledWith('ideogram-4.5', 'edit-key'),
    )
    // key 真存过、真验过；工作台里选中的生成模型没被换成这把 key。
    expect(server.requests).toContainEqual({
      method: 'POST',
      path: `${API_ENDPOINTS.API_KEYS}/edit-key/verify`,
    })
    expect(studio.current.state.selectedOptionId).toBe(selectedBefore)
    expect(studio.current.state.selectedOptionId).not.toBe('key:edit-key')
  })

  it('「管理全部 key」开新标签页，⛔ 把这一页跳走', () => {
    renderDialog()
    const link = screen.getByText(M('QuickSetup.manageAllKeys'))
    expect(link).toHaveAttribute('href', ROUTES.SETTINGS_KEYS)
    expect(link).toHaveAttribute('target', '_blank')
  })

  describe('是一张真表单', () => {
    const keyInput = () => screen.getByLabelText(M('QuickSetup.step2'))
    const type = (value: string) =>
      fireEvent.change(keyInput(), { target: { value } })
    const submit = () =>
      fireEvent.submit(keyInput().closest('form') as HTMLFormElement)

    it('回车就验证；没粘贴完整时说一句，⛔ 去存', async () => {
      renderDialog()
      submit()
      expect(screen.getByRole('alert')).toHaveTextContent(
        M('QuickSetup.keyTooShort'),
      )
      expect(server.requests.some((r) => r.method === 'POST')).toBe(false)

      type('test-key-value-123')
      expect(screen.queryByRole('alert')).toBeNull()
      submit()
      expect(
        await screen.findAllByText(M('QuickSetup.saved')),
      ).not.toHaveLength(0)
    })

    it('在别的表单里打开：⛔ 把外面那张也提交了', () => {
      const onSubmit = vi.fn((event: React.FormEvent) => event.preventDefault())
      renderWithStudio(
        <form onSubmit={onSubmit}>
          <QuickSetupDialog
            open
            onOpenChange={vi.fn()}
            modelId="fal-ai/flux-2-pro"
            modelLabel="fal.ai"
            adapterType={AI_ADAPTER_TYPES.FAL}
            optionId="workspace:fal-ai/flux-2-pro"
          />
        </form>,
      )
      submit()
      expect(onSubmit).not.toHaveBeenCalled()
    })

    it('验到一半按取消：key 照存照验，⛔ 接着做原来那件事', async () => {
      const verifyPath = `${API_ENDPOINTS.API_KEYS}/:id/verify`
      let answer = () => {}
      server.on(
        'POST',
        verifyPath,
        (_request, { params }) =>
          new Promise<Response>((resolve) => {
            answer = () =>
              void params.then(({ id }) =>
                resolve(ok({ id, status: 'available' })),
              )
          }),
      )
      const onVerified = vi.fn()
      renderWithStudio(
        <QuickSetupDialog
          open
          onOpenChange={vi.fn()}
          modelId="fal-ai/flux-2-pro"
          modelLabel="fal.ai"
          adapterType={AI_ADAPTER_TYPES.FAL}
          optionId="workspace:fal-ai/flux-2-pro"
          onVerified={onVerified}
        />,
      )
      const verifyCalls = () =>
        server.requests.filter((r) => r.path.endsWith('/verify')).length
      const listCalls = () =>
        server.requests.filter(
          (r) => r.method === 'GET' && r.path === API_ENDPOINTS.API_KEYS,
        ).length

      type('test-key-value-123')
      submit()
      await waitFor(() => expect(verifyCalls()).toBe(1))
      fireEvent.click(screen.getByRole('button', { name: M('Common.cancel') }))
      const listedBefore = listCalls()
      answer()
      // 取消的那一次验完，照样刷新 key 名单。
      await waitFor(() => expect(listCalls()).toBeGreaterThan(listedBefore))

      // 再验一次、这次等到底：接着做的只有这一次。
      server.on('POST', verifyPath, (_request, { params }) =>
        params.then(({ id }) => ok({ id, status: 'available' })),
      )
      type('test-key-value-123')
      submit()
      await waitFor(() => expect(verifyCalls()).toBe(2))
      await waitFor(() => expect(onVerified).toHaveBeenCalled())
      expect(onVerified).toHaveBeenCalledTimes(1)
    })

    it.each([
      ['HTTP 401', 'rejected', true],
      ['HTTP 403', 'rejected', true],
      ['HTTP 402', 'noCredit', false],
      ['HTTP 429', 'limited', false],
      ['The operation was aborted due to timeout', 'unreachable', false],
      ['Region not supported', 'region', false],
    ])(
      '验不过说真话：%s → %s（删 key：%s）',
      async (error, reason, deleted) => {
        server
          .on(
            'POST',
            `${API_ENDPOINTS.API_KEYS}/:id/verify`,
            (_request, { params }) =>
              params.then(({ id }) => ok({ id, status: 'failed', error })),
          )
          .on('DELETE', `${API_ENDPOINTS.API_KEYS}/:id`, () => ok(null))
        renderDialog()
        type('test-key-value-123')
        submit()
        expect(await screen.findByRole('alert')).toHaveTextContent(
          text(`QuickSetup.failed.${reason}`, { provider: 'fal.ai' }),
        )
        expect(server.requests.some((r) => r.method === 'DELETE')).toBe(deleted)
      },
    )
  })

  it('Gemini：给出申请步骤，并说清免费的 key 出不了图', () => {
    renderWithStudio(
      <QuickSetupDialog
        open
        onOpenChange={vi.fn()}
        modelId="gemini-any"
        modelLabel="Gemini"
        adapterType={AI_ADAPTER_TYPES.GEMINI}
        optionId="workspace:gemini-any"
      />,
    )
    expect(screen.getByRole('link', { name: 'Gemini' })).toHaveAttribute(
      'href',
      API_KEY_PAGE_URLS[AI_ADAPTER_TYPES.GEMINI],
    )
    expect(screen.getByText(M('QuickSetup.steps.gemini'))).toBeInTheDocument()
    expect(screen.getByText(M('QuickSetup.geminiFree'))).toBeInTheDocument()
  })

  describe('字节 key', () => {
    const renderArk = (modelId: string) =>
      renderWithStudio(
        <QuickSetupDialog
          open
          onOpenChange={vi.fn()}
          modelId={modelId}
          modelLabel="ByteDance"
          adapterType={AI_ADAPTER_TYPES.VOLCENGINE}
          optionId={`workspace:${modelId}`}
        />,
      )
    const stationOnly = M('QuickSetup.bytedanceStationOnly.volcengine')

    it('只在国内站的型号：说清要一把国内站的 key', () => {
      renderArk(AI_MODELS.SEEDREAM_50_VOLCENGINE)
      expect(screen.getByText(stationOnly)).toBeInTheDocument()
    })

    it('两站都有的型号：不提站点（哪站的 key 都行）', () => {
      renderArk(AI_MODELS.SEEDREAM_50_PRO_VOLCENGINE)
      expect(screen.queryByText(stationOnly)).toBeNull()
    })
  })
})

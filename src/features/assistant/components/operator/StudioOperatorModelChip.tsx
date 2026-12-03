'use client'

/**
 * 输入区**文本模型 chip**（v2 §4.5 · 画板 BCards「文本模型选择器展开」）。
 *
 * ⭐ **「自动」是真选项**：排第一、默认值，选中时打勾。
 * ⛔ 不是「没选时的占位文案」—— 旧的 `CanvasAssistantRouteSelector` 就是那样，
 * 于是「我明确要自动」这件事根本没有表达手段。
 *
 * ⭐ **「自动」挑的是哪一家就写在 chip 上**（owner 2026-10-15「全跟助手」）：
 * 「自动 · DeepSeek V4.1 Flash」。挑法与服务端是**同一个函数**
 * （`pickAutoAssistantRouteModel`：`ASSISTANT_PROVIDER_ORDER` 里第一家配了 key 的默认档），
 * 所以 chip 上写的就是这一轮、以及标签台翻译 / 试读 / 「满意」评估那几样小功能真的会打的那个。
 * 一把 key 都没有时点「自动」就地开 `QuickSetupDialog`（顺序里的第一家，Gemini 有免费档），
 * 配好才选上。
 *
 * ⭐ **选择持久化在 `AssistantPersona.routeModel`**（用户级一份）：模型偏好是
 * 「我喜欢用哪个脑子」，属于人设而不是某一次对话 —— 存会话意味着每开一个新会话
 * 都要重选一次，而新会话恰恰是最不想做设置的时刻。⛔ 面板不再有任何内存态。
 *
 * ⭐ **助手自己的一颗**：⛔ 不复用 `features/canvas/components/` 的画布选择器 ——
 * 那是画布的，两边的「自动」语义本来就不是一回事（画布有 gateway 分支，studio
 * 没有）。共用一颗组件的下场是「界面显示 GPT、实际打 Gemini」（2026-08-19 生产
 * 事故）。
 *
 * ⚠ 缺 key 的模型**照列不禁用**（Hard Rule 8）：点它进 `QuickSetupDialog` 就地
 * 配，配完即选中。⛔ 不做灰掉的死选项。
 */

import { useCallback, useMemo, useState, type ReactNode } from 'react'
import { Check, ChevronDown, ChevronUp, Search } from '@/components/icons'
import { useTranslations } from 'next-intl'

import {
  ASSISTANT_REASONING_EFFORTS,
  ASSISTANT_ROUTE_MODEL_AUTO,
  getAssistantRouteModelEntry,
  pickAutoAssistantRouteModel,
  type AssistantReasoningEffort,
  type AssistantRouteModel,
} from '@/constants/assistant-persona'
import { ASSISTANT_PROVIDER_ORDER } from '@/constants/assistant'
import { NODE_STUDIO_ASSISTANT_ROUTE_MODELS } from '@/constants/node-studio'
import {
  getDefaultProviderConfig,
  getProviderLabel,
  type AI_ADAPTER_TYPES,
} from '@/constants/providers'
import { QuickSetupDialog } from '@/components/business/studio-shared/setup/QuickSetupDialog'
import {
  ResponsivePopover,
  ResponsivePopoverContent,
  ResponsivePopoverTrigger,
} from '@/components/ui/responsive-popover'
import { useLLMRoutePicker } from '@/hooks/use-llm-route-picker'
import { cn } from '@/lib/utils'

type RouteModel = (typeof NODE_STUDIO_ASSISTANT_ROUTE_MODELS)[number]

interface RouteModelGroup {
  adapterType: AI_ADAPTER_TYPES
  providerLabel: string
  models: RouteModel[]
}

/**
 * 路由表 → 按厂商分组，**保持表里的出场顺序**（第一条就是那个厂商的默认档，
 * 与服务端 `resolveAssistantModelId` 认的是同一条）。⛔ 不排序、⛔ 不筛选：
 * 「列全部模型」是 §4.5 写死的规则。
 */
function groupRouteModels(): RouteModelGroup[] {
  const groups: RouteModelGroup[] = []
  for (const model of NODE_STUDIO_ASSISTANT_ROUTE_MODELS) {
    const existing = groups.find((g) => g.adapterType === model.adapterType)
    if (existing) {
      existing.models.push(model)
      continue
    }
    groups.push({
      adapterType: model.adapterType,
      providerLabel: getProviderLabel(
        getDefaultProviderConfig(model.adapterType),
      ),
      models: [model],
    })
  }
  return groups
}

/** 路由表是编译期常量 —— 分组只算一次，⛔ 不进 `useMemo`（那是给 props 用的）。 */
const ROUTE_MODEL_GROUPS = groupRouteModels()

interface QuickSetupState {
  open: boolean
  modelId: string
  modelLabel: string
  adapterType: AI_ADAPTER_TYPES
  /** 配好之后选上的是「自动」（一把 key 都没有时点了「自动」），而不是这一档。 */
  commitAuto?: boolean
}

/** 一把 key 都没有时点「自动」要配的那一档：顺序里第一家的默认档（Gemini 有免费档）。 */
const AUTO_SETUP_MODEL = NODE_STUDIO_ASSISTANT_ROUTE_MODELS.find(
  (model) => model.adapterType === ASSISTANT_PROVIDER_ORDER[0],
)

export interface StudioOperatorModelChipProps {
  /** `auto` 或路由表里的一个 modelId —— 真值来自 `persona.routeModel`。 */
  value: AssistantRouteModel
  /**
   * 选中即写 persona。返回 `false` 表示没存上 —— chip 会把乐观显示的那一档撤回，
   * ⛔ 不留一个「看起来选上了、实际没存」的假状态。
   */
  onChange(next: AssistantRouteModel): void | boolean | Promise<boolean>
  /**
   * 受控开合（可选）—— 错误条那颗「换个模型」要从外面把这张选单打开
   * （2026-10-14 设计方案 §9.1）。缺席 = 自己管。
   */
  open?: boolean
  onOpenChange?(next: boolean): void
  /**
   * 卡顶加一格搜索（手机，iOS 稿 v19：模型多时搜索 + 按厂商分组可滑动）。
   * 按模型名或厂商名筛，搜的时候「自动」那一行让位。
   */
  searchable?: boolean
  /**
   * 放在弹框里（角色出门调查）：选单自己挡滚动、自己能滚（⛔ 被外层弹框的滚动锁吃掉滚轮），
   * 按钮换成一颗看得清的药丸（owner 10-30「按钮太小、点开滑不动」）。
   */
  inDialog?: boolean
  /** 手机悬浮白卡输入框（Claude / Gemini 样式）：紧凑圆角胶囊带下拉箭头。 */
  mobileComposer?: boolean
  /** 手机居中极简顶栏副标（组件 #1 A）：极轻灰字 `模型 · Low ▾`，点击仍走全宽底部抽屉。 */
  mobileHeader?: boolean
  /** 手机模型抽屉内嵌的思考强度切换条（Claude / Gemini 模型抽屉同框切换思考档位）。 */
  effortControl?: {
    value: AssistantReasoningEffort
    onChange(next: AssistantReasoningEffort): void | boolean | Promise<boolean>
  }
  /** 抽屉底部附加控件（如自动审图开关）。 */
  footer?: ReactNode
}

/**
 * 卡一打开，列表滚到选中那一行（放中间）：模型多，选中的常在第三、四组，⛔ 打开先看见一串不相干的。
 * 只改列表自己的 scrollTop（⛔ `scrollIntoView`：会连带滚页面）；模块级函数 = ref 只在挂上时跑一次。
 */
function centerCheckedRow(list: HTMLDivElement | null) {
  const row = list?.querySelector<HTMLElement>('[aria-checked="true"]')
  if (!list || !row) return
  const top =
    row.getBoundingClientRect().top -
    list.getBoundingClientRect().top +
    list.scrollTop
  list.scrollTop = top - (list.clientHeight - row.offsetHeight) / 2
}

export function StudioOperatorModelChip({
  value,
  onChange,
  open: openProp,
  onOpenChange,
  searchable = false,
  inDialog = false,
  mobileComposer = false,
  mobileHeader = false,
  effortControl,
  footer,
}: StudioOperatorModelChipProps) {
  const t = useTranslations('StudioOperator.modelChip')
  const tEffort = useTranslations('StudioOperator.effortChip')
  const [localOpen, setLocalOpen] = useState(false)
  const open = openProp ?? localOpen
  const [query, setQuery] = useState('')
  const setOpen = useCallback(
    (next: boolean) => {
      // 每次打开都从完整列表开始，⛔ 不留上一次的搜索词。
      if (!next) setQuery('')
      if (openProp === undefined) setLocalOpen(next)
      onOpenChange?.(next)
    },
    [onOpenChange, openProp],
  )
  /**
   * 乐观显示：写库那一跳回来之前 chip 上就是用户刚点的那一档。
   *
   * ⚠ 连**点下去时的真值**（`base`）一起记：`value` 一旦离开 base，说明 persona
   * 已经回填，乐观值当场失效。⛔ 不用 effect 去清它 —— 那是一次同步 setState，
   * 会多跑一轮渲染（`react-hooks` 的闸也拦）。
   */
  const [pending, setPending] = useState<{
    next: AssistantRouteModel
    base: AssistantRouteModel
  } | null>(null)
  const [quickSetup, setQuickSetup] = useState<QuickSetupState>({
    open: false,
    modelId: '',
    modelLabel: '',
    adapterType: NODE_STUDIO_ASSISTANT_ROUTE_MODELS[0].adapterType,
  })
  /** 哪些模型已经有 key —— 没有的那些点下去走 `QuickSetupDialog`。 */
  const { savedRoutes, hasLoaded: keysLoaded } = useLLMRoutePicker('assistant')
  const boundModelIds = useMemo(
    () => new Set(savedRoutes.map((route) => route.modelId)),
    [savedRoutes],
  )
  /**
   * **确定**缺 key。⚠ key 名单回来之前 `savedRoutes` 是空的 —— 那是「不知道」，
   * ⛔ 不标「需要 key」、不弹配置，点了照常写 persona。
   */
  const needsKey = useCallback(
    (modelId: string) => keysLoaded && !boundModelIds.has(modelId),
    [boundModelIds, keysLoaded],
  )
  const selected = pending && pending.base === value ? pending.next : value
  /**
   * 「自动」此刻挑的那一档（与服务端 `resolveAssistantRoute` 同一个函数）。
   * ⚠ key 名单回来之前是 `null` —— 那是「不知道」，chip 上只写「自动」。
   */
  const autoPick = useMemo(
    () =>
      keysLoaded
        ? pickAutoAssistantRouteModel(
            savedRoutes.map((route) => route.adapterType),
          )
        : null,
    [keysLoaded, savedRoutes],
  )

  const commit = useCallback(
    async (next: AssistantRouteModel) => {
      setOpen(false)
      setPending({ next, base: value })
      const ok = await onChange(next)
      // 没存上就撤回，⛔ 不留一个「看起来选上了、实际没存」的假状态。
      if (ok === false) setPending(null)
    },
    [onChange, setOpen, value],
  )

  /** 点「自动」：一把 key 都没有就先就地配（Hard Rule 8），配好才选上。 */
  const handlePickAuto = useCallback(() => {
    if (keysLoaded && !autoPick && AUTO_SETUP_MODEL) {
      setOpen(false)
      setQuickSetup({
        open: true,
        modelId: AUTO_SETUP_MODEL.modelId,
        modelLabel: AUTO_SETUP_MODEL.label,
        adapterType: AUTO_SETUP_MODEL.adapterType,
        commitAuto: true,
      })
      return
    }
    void commit(ASSISTANT_ROUTE_MODEL_AUTO)
  }, [autoPick, commit, keysLoaded, setOpen])

  const handlePick = useCallback(
    (model: RouteModel) => {
      if (needsKey(model.modelId)) {
        setOpen(false)
        setQuickSetup({
          open: true,
          modelId: model.modelId,
          modelLabel: model.label,
          adapterType: model.adapterType,
        })
        return
      }
      void commit(model.modelId)
    },
    [commit, needsKey, setOpen],
  )

  const needle = query.trim().toLowerCase()
  const visibleGroups = needle
    ? ROUTE_MODEL_GROUPS.map((group) => ({
        ...group,
        models: group.providerLabel.toLowerCase().includes(needle)
          ? group.models
          : group.models.filter((model) =>
              model.label.toLowerCase().includes(needle),
            ),
      })).filter((group) => group.models.length > 0)
    : ROUTE_MODEL_GROUPS

  const selectedLabel =
    selected === ASSISTANT_ROUTE_MODEL_AUTO
      ? autoPick
        ? t('autoResolved', { model: autoPick.label })
        : t('auto')
      : (NODE_STUDIO_ASSISTANT_ROUTE_MODELS.find(
          (model) => model.modelId === selected,
        )?.label ?? t('auto'))

  return (
    <>
      <ResponsivePopover
        open={open}
        onOpenChange={setOpen}
        modal={inDialog ? true : undefined}
      >
        <ResponsivePopoverTrigger asChild>
          <button
            type="button"
            data-testid="operator-model-chip"
            aria-label={t('label')}
            data-open={open || undefined}
            /* D12 T-A：一行**灰字**，不穿框（输入区整块只有一个边框）；hover /
               展开才垫一层浅底。⛔ 不翻成近黑信号位：那一档只给发送键。 */
            className={cn(
              'touch-target flex min-w-0 shrink items-center gap-1 transition-colors duration-fast ease-standard focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none',
              mobileHeader
                ? 'h-5 max-w-full rounded-full px-1.5 text-xs font-normal leading-tight text-muted-foreground/80 hover:text-foreground'
                : mobileComposer
                  ? cn(
                      'h-8 rounded-full px-2.5 text-2sm active:bg-muted',
                      open
                        ? 'bg-muted text-foreground'
                        : 'text-muted-foreground hover:bg-muted hover:text-foreground',
                    )
                  : inDialog
                    ? 'h-9 rounded-full bg-muted px-3.5 text-2sm text-foreground hover:tint-hover'
                    : cn(
                        'h-8 rounded-md px-1.5 text-2sm hover:bg-accent hover:text-foreground',
                        open
                          ? 'bg-accent text-foreground'
                          : 'text-muted-foreground',
                      ),
            )}
          >
            <span
              className={cn(
                'truncate',
                mobileHeader
                  ? 'max-w-44'
                  : mobileComposer
                    ? 'max-w-36'
                    : 'max-w-48',
              )}
            >
              {mobileHeader && effortControl
                ? `${selectedLabel} · ${tEffort(`levels.${effortControl.value}`)}`
                : selectedLabel}
            </span>
            {/* 收着朝下、展开朝上（画板 BCards 两态）——箭头方向本身就是那一句
                「它会往上开」。 */}
            {/* 输入条窄时箭头让位给字（思考 chip 同一道门槛）。 */}
            {open ? (
              <ChevronUp
                className={cn(
                  mobileHeader ? 'size-2.5 shrink-0' : 'size-3 shrink-0',
                  !inDialog &&
                    !mobileComposer &&
                    !mobileHeader &&
                    'hidden @assistant-bar:block',
                )}
                aria-hidden
              />
            ) : (
              <ChevronDown
                className={cn(
                  mobileHeader ? 'size-2.5 shrink-0' : 'size-3 shrink-0',
                  !inDialog &&
                    !mobileComposer &&
                    !mobileHeader &&
                    'hidden @assistant-bar:block',
                )}
                aria-hidden
              />
            )}
          </button>
        </ResponsivePopoverTrigger>
        {/* 固定高度 + 自己滚（画板：列表区 320px 可滚动）——⛔ 不让它顶着面板长高。 */}
        <ResponsivePopoverContent
          side={inDialog || mobileHeader ? 'bottom' : 'top'}
          align="start"
          label={t('label')}
          /* 浮层实底（ui-spec「浮层 · 菜单」，11-18 起不再是毛玻璃）：用 Popover 原语自带的
             `bg-popover rounded-12 shadow-pop`。 */
          className="w-64 p-0"
          mobileClassName="px-0"
        >
          {effortControl ? (
            <div
              data-testid="operator-model-sheet-effort"
              className="flex items-center justify-between gap-2 border-b border-border/60 px-3 py-2.5"
            >
              <span className="text-2sm font-semibold text-foreground">
                {tEffort('label')}
              </span>
              <div
                role="radiogroup"
                aria-label={tEffort('label')}
                className="grid grid-cols-3 gap-0.5 rounded-full bg-muted p-0.5"
              >
                {ASSISTANT_REASONING_EFFORTS.map((effort) => {
                  const active = effortControl.value === effort
                  return (
                    <button
                      key={effort}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      data-testid={`operator-model-sheet-effort-${effort}`}
                      onClick={() => void effortControl.onChange(effort)}
                      className={cn(
                        'touch-target-y rounded-full px-2.5 py-1 text-2xs transition-colors duration-fast ease-standard focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                        active
                          ? 'bg-card font-semibold text-foreground shadow-seg'
                          : 'text-muted-foreground hover:text-foreground',
                      )}
                    >
                      {tEffort(`levels.${effort}`)}
                    </button>
                  )
                })}
              </div>
            </div>
          ) : null}
          {searchable ? (
            <label className="flex items-center gap-2 border-b border-border/60 px-3 py-2">
              <Search
                className="size-4 shrink-0 text-muted-foreground"
                aria-hidden
              />
              <input
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={t('search')}
                aria-label={t('search')}
                data-testid="operator-model-search"
                className="min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted-foreground/70"
              />
            </label>
          ) : null}
          <div
            ref={centerCheckedRow}
            role="menu"
            aria-label={t('label')}
            data-testid="operator-model-chip-menu"
            className="flex max-h-[58svh] flex-col gap-0.5 overflow-y-auto overscroll-contain p-1.5 md:h-80 md:max-h-none"
          >
            {needle ? null : (
              <button
                type="button"
                role="menuitemradio"
                aria-checked={selected === ASSISTANT_ROUTE_MODEL_AUTO}
                data-testid="operator-model-option-auto"
                onClick={handlePickAuto}
                className={cn(
                  'touch-target-y flex items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left transition-colors duration-fast ease-standard hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  selected === ASSISTANT_ROUTE_MODEL_AUTO && 'bg-muted',
                )}
              >
                <span className="flex flex-col gap-px">
                  <span className="text-2sm font-semibold text-foreground">
                    {t('auto')}
                  </span>
                  <span
                    data-testid="operator-model-option-auto-hint"
                    className="text-2xs text-muted-foreground"
                  >
                    {autoPick
                      ? t('autoHintResolved', { model: autoPick.label })
                      : keysLoaded
                        ? t('autoHintNoKey')
                        : t('autoHint')}
                  </span>
                </span>
                {selected === ASSISTANT_ROUTE_MODEL_AUTO ? (
                  <Check
                    className="size-3.5 shrink-0 text-foreground"
                    aria-hidden
                  />
                ) : null}
              </button>
            )}
            {needle && visibleGroups.length === 0 ? (
              <p
                data-testid="operator-model-search-empty"
                className="px-2.5 py-6 text-center text-2xs text-muted-foreground"
              >
                {t('noMatch')}
              </p>
            ) : null}
            {visibleGroups.map((group, index) => (
              <div key={group.adapterType} className="flex flex-col gap-0.5">
                <p
                  className={cn(
                    'mt-0.5 px-2.5 pt-2.5 pb-1 text-2xs tracking-nav text-muted-foreground',
                    // 搜索时第一组顶上没有「自动」，不画分隔线。
                    !(needle && index === 0) && 'border-t border-border/60',
                  )}
                >
                  {group.providerLabel}
                </p>
                {group.models.map((model) => {
                  const isSelected = selected === model.modelId
                  const missingKey = needsKey(model.modelId)
                  return (
                    <button
                      key={model.modelId}
                      type="button"
                      role="menuitemradio"
                      aria-checked={isSelected}
                      data-testid={`operator-model-option-${model.modelId}`}
                      onClick={() => handlePick(model)}
                      className={cn(
                        'touch-target-y flex items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-2sm text-foreground transition-colors duration-fast ease-standard hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring coarse:min-h-11',
                        isSelected && 'bg-muted font-semibold',
                      )}
                    >
                      <span className="truncate">{model.label}</span>
                      {isSelected ? (
                        <Check
                          className="size-3.5 shrink-0 text-foreground"
                          aria-hidden
                        />
                      ) : missingKey ? (
                        <span className="shrink-0 text-2xs text-muted-foreground">
                          {t('needsKey')}
                        </span>
                      ) : null}
                    </button>
                  )
                })}
              </div>
            ))}
          </div>
          {footer ? (
            <div className="border-t border-border/60 p-1.5">{footer}</div>
          ) : null}
        </ResponsivePopoverContent>
      </ResponsivePopover>

      {/*
        配完 key 就是用户刚才想选的那一档 —— ⛔ 不让他配完再点一次。
        ⚠ **开着才挂**：这颗弹层要读 API key 上下文，常挂等于让每一个渲染 chip 的
        地方都背上那份依赖，而它一年里只开几次。
      */}
      {quickSetup.open ? (
        <QuickSetupDialog
          open={quickSetup.open}
          onOpenChange={(next) =>
            setQuickSetup((current) => ({ ...current, open: next }))
          }
          modelId={quickSetup.modelId}
          modelLabel={quickSetup.modelLabel}
          adapterType={quickSetup.adapterType}
          optionId={`llm-route:assistant:setup:${quickSetup.modelId}`}
          onVerified={(modelId) => {
            if (quickSetup.commitAuto) {
              void commit(ASSISTANT_ROUTE_MODEL_AUTO)
              return
            }
            // 词表外的 id 不该落进 persona —— 对表之后再存（同一张路由表）。
            const entry = getAssistantRouteModelEntry(modelId)
            if (entry) void commit(entry.modelId)
          }}
        />
      ) : null}
    </>
  )
}

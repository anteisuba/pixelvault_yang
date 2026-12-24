# src/components/business/studio/ — Studio Workspace Components

> 2026-11-01 起：工作台组件（除 `shell/`、`assistant-operator/` 外）已搬到 `src/features/studio/components/`，`image/` 在 `src/features/studio/components/image/`，LoRA 在 `src/features/lora/`。下面树里写的 `studio/` 指 `features/studio/components/`，`studio/assistant-operator/` 指 `features/assistant/components/operator/`，`business/assistant-settings/` 指 `features/assistant/components/settings/`；`studio-shared/` 仍在原处（多个域共用）。

## Risk Level: HIGH (`studio/` + `studio-shared/` 全部组件共享 3 个 context)

现行方向 A「连续对话与结果优先」：工具记录默认折叠，失败摘要独立显示，没有五动词常驻条和「参考依据」折叠。现行增量契约见 `docs/references/pages/assistant-shell-v2.md` 的 A 方向节。

## Component Tree

Studio chrome 已物理拆分：稳定外壳在 `studio-shared/`（`chrome/` + `workflow/` + `setup/`），
image-only 与尚未迁移的组件留在 `studio/` 或 `image/`。下面标注每个节点的真实目录。

三个模态统一走横向工作台（`studio-shared/chrome/StudioWorkbenchLayout`），栏位差异归
`StudioPromptArea` 按 `outputType` 自己分。`StudioFlowLayout` / `StudioBottomDock` /
`StudioToolbarPanels` / `StudioToolbar` 已删，勿复活。

```
(workspace)/layout.tsx
└── StudioProvider
    └── StudioWorkspaceUI (components/business/ — mounted once for image/video/audio)
        ├── StudioWorkbenchLayout (studio-shared/chrome/ — 三模态共用：`columns` = 左参数栏 + 右结果区；`bottom` = 舞台在上 + 底部输入框卡（图片台桌面，自然语言与标签两台，2026-09-26；视频台桌面 09-27 同一个外壳；标签台桌面由 `StudioWorkspaceUI` 直接挂进**同一个**布局元素：输入框 `tags/StudioTagsComposer` + 舞台 `tags/StudioTagsStage`，手机走 `tags/StudioTagsWorkbench` 上方舞台 + 固定底部编辑框，复用 `StudioTagsComposer`，负向默认折叠；台顶 `data-bench-header` 一行空着给收起的头像，⛔ 写法切换条——标签台在左栏单列、改图是工具行一颗 chip，owner 2026-11-04），助手展开时地台右内边距绑 `studioOperatorYield` 让位)
        │   ├── params: StudioPromptArea (studio/ — 提示词 + 加料 chip + 模态参数 + 模型 + 规格 + 生成；`layout="bottom"` 同一套控件排成输入框 + 工具行（图片自然语言台与视频台桌面；`column` 竖排栏只剩音频档），生成键走 `StudioGenerateButton variant="round"`；工具行 chip 外观由 `StudioChipLookProvider` 圈定、各 chip 用 `useStudioChipClasses()` 取类（两样都在 `components/ui/chip.tsx`），⛔ chip 里不判断自己住哪个宿主；这一行的弹层开合 = ②「从 chip 放大」，走 `tool-surface.tsx` 的 `useStudioChipPopoverMotion`（`StudioToolPopoverContent` 已内置，自己画弹层的 chip 自己接）；⛔ `liquid-popover.tsx` 共享形状那一版已删)
        │   │   ├── StudioVideoAssetRail (studio-shared/chrome/ — 视频台输入框顶上的素材排：挂了才出现，图片N · 视频N · 音频N，
        │   │   │    首 / 尾帧是角标、点一格换角色或移除；最右一行只读灰字说这一枪怎么发)
        │   │   ├── StudioVideoAssetChip (studio/ — 视频台工具行左下角的「＋」（11-04 起与图片台同一颗圆钮，不写字）：唯一的「＋」，挂满 / 这个型号不收的那一项灰着写原因)
        │   │   └── StudioVideoPromptInput (studio/ — 视频档提示词框：按模型写法把素材编号渲染成缩略图胶囊，存储仍是原文)
        │   └── stage: StudioCanvas (studio-shared/chrome/；外面套一层 `StudioStageSwap`（同目录）在结果与一块舞台面板之间换场，左上返回键 `StudioStageBackButton`、Esc 与打开时的焦点 `use-stage-panel.ts` 各面板同一份 —— 模板面板 `templates/StudioTemplatesPanel`（每一台都有，模板 C：点一张直接套用；手机走 `variant="phone"`；撤销条 `templates/StudioTemplateUndoToast` 挂在输入框卡 / 手机输入条 / 标签台底栏上沿，竖排参数栏那一台（音频）挂在舞台底部（`StudioWorkbenchLayout.stageOverlay`）；开合与套用 / 撤销快照住在 `StudioWorkspaceUI` + `features/studio/hooks/use-studio-template-apply.ts`，模型清单按档取 `features/studio/hooks/use-studio-mode-model-options.ts`），标签台另有查资料 / 构图；结果层不卸载只藏)
        │       ├── StudioReferenceRail (studio-shared/chrome/ — 参考轨，与结果并存；`bottom` 布局不画（`referenceRail={false}`），附件在输入框里)
        │       ├── GenerationPreview (studio/ — current result)
        │       ├── CompareGrid (image/ — 共享图墙：多模型 / 多张 / 矩阵)
        │       ├── AudioVariantGrid (studio/ — 音频变体，内联播放器)
        │       └── StudioResultFeedback / StudioAudioFeedback（生成失败在 GenerationPreview 里就地说：线停住变灰 + 原因 +「重试」，⛔ 错误对话框，加载态 A）
        ├── StudioOperatorDock (studio/assistant-operator/ — 操作员面板外壳：宽度/收放；所有档（第 9c 步起旧 `StudioAssistantDock` / `StudioAssistantFab` / `StudioEnhanceButton` 已删）)
        │   ├── StudioOperatorAvatarToggle (**头像开关**：36px 人设头像 + 数字角标（待确认 + 未读结果，打开面板清零），**右上角**；一个持久 fixed 元素、两个锚点（顶栏 36 ↔ 面板头部槽 22），位移跟着形状左边沿走；图片台桌面（布局 A，锚点 `avatarStays`）头像留在原位不进头部，面板改从右侧滑入、工作台同一根弹簧让位（不走 B 形状）。面板宽 = 视口 × 比例（缺省 0.3，`STUDIO_OPERATOR_PANEL_RESIZE`）。D7b ④；展开形状 = B「先横成一条，再落下」（clip-path，09-26），铁律见 v2 §4.3。⛔ StudioOperatorCollapsedButton · StudioOperatorIconRail · StudioOperatorCollapsedCard · StudioOperatorMobileFab 四个文件都已删)
        │   ├── StudioOperatorMobileSheet (手机 vaul Sheet：**接近满屏 95svh、顶上只留一条窄缝**，往下拖即关；`modal={false}` 不画遮罩也不锁 body —— 装的是下面同一个 Panel 元素。⛔ 半屏 0.55 与 `snapPoints` 整套已删（owner 2026-09-20「半屏高度不够」），软键盘由 `maxHeight` 扣 `--keyboard-inset` 接住)
        │   └── StudioOperatorPanel (同目录 — 面板内容：空态 / 时间线 / 双行输入区)
        │       ├── StudioOperatorHeader (头部一行 44px：左上头像槽（桌面留位给外壳那颗，手机自己画）/ 会话标题▾（= 历史下拉、唯一的历史入口，新会话在底部）/ 续跑 / 右上一颗 ⋯（助手设置 · 隐身）。⛔ 没有收起键（09-26 试过又撤回），收起 = 点头像（悬停「收起 · Esc」）；头像位 `slot` / `own` / `none` 由外壳给；⛔ 域标记胶囊已搬去输入框上方（D7c ④）)
        │       ├── StudioOperatorPinnedEvidence (面板顶部「钉住的证据」常驻条：钉住后在顶部留一份、点回原卡、× 取消钉住；⛔ 没钉住就整条不渲染；v2 §3.2 / 画板 BCards「已钉住 · 留在面板顶部」)
        │       ├── StudioOperatorSeatMotion (首页居中 ↔ 贴底：输入框和她的话滑过去；摆法是 `styles/assistant.css` 的 `operator-seat-center`；v2 §4.2「首页」)
        │       ├── StudioOperatorHomeLine (首页默认助手那一行大字，⛔ 头像)
        │       ├── StudioOperatorEmptyState (台旁边窄栏的空态：助手头像 + **一句话**（`face.emptyLine`），⛔ 就这两样；起手药丸已搬去输入框正上方那一排 28px chip（D7c ④，只在空态出现）。上下留白是两根 `shrink`+`grow` 的 spacer（basis 52 / 44）—— ⛔ 不写成 padding：矮容器里 padding 不让步)
        │       ├── StudioOperatorTimelineRow (时间线沟一行 + **五类卡的分派点**)
        │       │   └── TimelineAvatar (用户 / 助手 32px 头像，与竖线同轴；助手那一档另出口 `AssistantTimelineAvatar` —— 它不碰 Clerk，收起态与空态用的是它)
        │       ├── StudioOperatorToolGroup (「5 个操作 · 4 成功 1 失败」折叠行；跑着时标题是**人话动词**（`operatorRunningPhrase`），跑着自动展开、跑完自动收起，用户点过以用户为准。§9.1)
        │       ├── StudioOperatorResearchProgress (调查那一行，三态：跑着一行微光 + 预估 / 点开展开步骤 / 跑完收成灰底一行「搜了 N 条 · 读了 M 页」，创作者让 Grok 看视频时多一段「看了 X 上 N 段视频」；有失败步时退回 ToolGroup。56b 切片 2)
        │       ├── StudioOperatorCheckpointCard (每轮过程行上的「撤销」，点一下退回这一轮的改动 —— **撤回的唯一入口**，owner 2026-09-24)
        │       ├── StudioOperatorQueueBar (排队条，浮在输入框上方)
        │       ├── MentionInput（共享输入框：正文存 `<@kind:id>`，渲染成缩略图胶囊（`literal` token）；
        │       │    助手这里走**外部菜单**模式（`mentionMenu` 绑定 = combobox ARIA + 多词查询 + Esc 记住放掉的 `@`），
        │       │    单击胶囊 → `onChipClick`。统一引用模型见 v2 §4.4「`@` 引用」）
        │       ├── StudioOperatorMentionMenu（`@` 菜单：贴在输入框正上方、⛔ 不 portal；最近使用 · 分组 4 条 +「查看全部」·
        │       │    「全部 @」· 素材库文件夹下钻 · 搜索 ≤20 条 · 悬停预览；形状来自 `lib/assistant-mention-menu.ts`）
        │       ├── StudioOperatorMentionCard（单击胶囊的小卡片：看大图 · 在画布上定位 · 当作哪种参考 · 移除；已删除只剩移除）
        │       ├── AssetSelectorDialog（＋ 弹层里「从素材挑图」/「全部」开的弹层：
        │       │    `AssetPickerBrowser` 多选 + 图片锁 + 文件夹分类 + 无限滚动，首屏 10 条；选中 = 插 `library` 胶囊）
        │       ├── StudioOperatorResultRow (结果卡三态：生成中 / 单张 / 多张；**无审核态**，只有「再来一组」「用它当参考」两颗。回流在 use-studio-operator-results.ts)
        │       ├── StudioOperatorLogItem (时间线一行：工具步 / 动作 / 系统行 / 证据卡)
        │       ├── StudioOperatorWebCandidateGrid (找到的图：摆在**回答正文底下**（`StudioOperatorMessageBody.webFinds`，挂哪段按位置 `collectOperatorAnswerWebFinds`），没等到回答时就地画在那一块工具步的过程行外面。P4 第 12 项（owner 2026-10-16）：**电脑**按原比例一行行铺满（`useJustifiedGrid`，`STUDIO_OPERATOR_WEB_GRID`），先露两行、多了「还有 N 张」展开，站名悬停才出；**手机**（`useIsMobile`）仍是胶片条、站名在图下。图上只留「#n」和右上一颗圈；点圈 = 选上，底下吸住一条「选了 N 张 · #n / 清空 / 保存」；**保存 = 只进素材库**（`use-studio-operator-web-import.ts`，⛔ 不再挂进输入框、⛔ 没有参考位上限、⛔ 没有「取下」），存好的圈换 ✓；回复点到的那张常驻黑框。只能看原页的图变淡没有圈。第三方网图一律 `hooks/use-third-party-image.ts`（no-referrer → 热链代理 → 直连），灯箱 `openOperatorLightbox(url, caption, { thirdParty })`)
        │       ├── StudioOperatorWebVideoRow (找到的视频：排在找到的图**下面**、单独一列（P4 第 13 项，owner 2026-10-16：图和视频分开放）；一行一个 = 封面（左上「#n」、右下时长）+ 两行标题 +「频道 · 站」，先露 3 个，多了「还有 N 个」；封面 `useThirdPartyImage`，取不到画场记板占位。点一行 = **面板里播**（官方嵌入，`lib/web-video.ts` 的 `resolveWebVideo`：YouTube nocookie / B站 / niconico / Vimeo；iframe sandbox ⛔ `allow-top-navigation`），认不出稿件号的与别的站是新窗口链接。⛔ 不下载、⛔ 不转存、⛔ 视频暂不「保存」（owner 2026-10-16 选「视频先不存」）。播放器是 `StudioOperatorWebVideoPlayer`（带「放大」：整张卡是 `popover`，放大 = 同一个元素进顶层浮在页面中间、iframe 不重载接着播，样式 `operator-video-stage`，owner 2026-10-16），**全面板只有这一个**：回答底下标成视频的来源胶囊与过程行证据条也用它，⛔ 别再写第二个)
        │       ├── StudioOperatorFindRef (回复里的 `#3` 与它指的那张卡（搜索期第三片，2026-10-15）：`withFindRefs` 把正文里认得出的号换成小胶囊（认不出的原样留字，表由 `lib/studio-operator-timeline.ts` 的 `collectOperatorFindRefs` 算：这一轮 + 上一轮），悬停 / 焦点圈卡、点一下滚过去圈 `STUDIO_OPERATOR_FIND_REF.flashMs`；一轮最后那段回复点到的卡常驻细黑框（`namedFinds` 传给网格与视频那一排）。高亮是模块级 store（同 Lightbox），圈是内收 outline。⛔ 别逐层传回调、⛔ 别为它另写 markdown 渲染器)
        │       ├── StudioOperatorSpecLine (输入框上方的规格行：点开**就地**调模型 / 比例 / 清晰度 / 张数，值读 `generationControls`，三条分段条 = 台上规格 chip 那几条（`studio-shared/spec/SpecTierSections`）；只在开着台时画，首页那张脸 `face.specLine: false` 不画（owner 11-04）；例外：首页那份小配方动过（`generationDraft.edited`）就画同一条摘要，点它 = `openBench` 带着配方开图片台（`onOpenBench`，owner 11-18）。D12 B6 / P1 / P7)
        │       ├── 输入区（D12 T-A，P4 改）：**一个边框** = 文字 + 工具行（**＋**（`StudioOperatorAddMenu`：最近的图一行 +「全部」/ 从素材挑图 / 上传文件 / @ 角色或素材，⛔ 没有拍照，owner 2026-10-16）· 助手模型灰字（只列聊天模型；出图模型看输入框上方那行，跟当前台走）· 思考 · 自动生成开关 · 圆形发送 / 停止）。弹层都从自己按钮正上方长出来，同宽 `w-64`。⛔ 别复活旧 `StudioOperatorPlusMenu`（那颗管上下文卡 / 指定来源）：提及 = 打 `@` 或 ＋ 里的 `@`，指定来源在话里说（`research.onlySources`）；上下文卡只剩助手提议那张确认卡（设置里那一页 09-26 已删，09-25 定整体去掉） **手机**（iOS 稿 v16，owner 2026-10-16）：＋ 换成 `StudioOperatorPhoneAddCard`（从素材挑图 / 拍照 / 上传文件 / @，落到同一套通道），工具行整条包在 `ResponsivePopoverPhoneCard` 里，＋ / 模型 / 思考都在按钮正上方弹小卡片、⛔ 不从底部升起；＋ 卡顶一排最近 3 张素材 +「全部」，模型卡顶有搜索（`searchable`），自动生成开关收进思考卡底（`footer`），栏上只剩 ＋ · 模型 · 思考 · 发送；**桌面 11-04 跟进**，「看图再改 N 轮」同样住思考卡底。
        │       ├── StudioOperatorHistoryItem (会话历史条目)
        │       ├── StudioOperatorOldChatBar (以前「和角色聊」留下的会话只读：输入区换成「去她的配音间」。⛔ 对白改删重新生成。⛔ 没有「聊天 / 工作」开关（owner 11-18 删了胶囊、`chatMode`、`chatMark` 细线）：能做什么只看有没有台 —— 有台 = 那台的全部工具，没台（首页没小配方、库页）服务端只拦改表单与出图、引她自己开台接着做；选了角色在哪都是她)
        │       ├── StudioOperatorMessageBody (助手正文那一格：无气泡 / 长回话折首句 / `detail` 折成「为什么」 / 空正文时的「正在想…」行（`StudioOperatorThinkingRow`：<1 s 不露字 → 呼吸点 + 扫光 + 秒数，>6 s 慢提示，接力跳写「正在画布上落地…」；思考摘要流过来时换成「足迹」：一步一道短线 + 最新一步的小标题 + 秒数（owner 10-27，⛔ 铺摘要正文）；想完正文上方「想了 N 秒」，有摘要可点开一步一行，工具步之前只想没说的那段留成一条只有回执的条目。§9.1） / **句尾 `[n]` 角标**（56b 切片 1）· **`#n` 胶囊**（`findRefs`，搜索期第三片）· **末尾光标 + `motion-reduce` 扣住整段**（切片 3）)
        │       ├── StudioOperatorAnswerSources (回答底下**一行来源胶囊**（P4 第 14 项）：站点图标 + 站名，标题在悬停里，角标点下来高亮；标成视频、能嵌的那颗是按钮，同一个播放器；行尾一颗 ⋯ 收「深入调查 / 钉住」，回执灰字另起一行。⛔ 媒体小条已并掉（图归找到的图那一块）)
        │       ├── StudioOperatorQuestionBlock (问题块：**与输入框同框**、一组 ≤4 题一次一题、每题 2–6 项、「1 / 3」进度 + 竖排选项（可带缩略图）+ 「其他…」（只把焦点交给输入框）+ 「跳过 · 全部用推荐」；**单选点即进下一题、⛔ 没有「确定」；多选勾选 + 「确定（N）」是唯一例外**（owner 2026-10-14）；勾选住 store（`question.checked`）；键盘 ↑↓ / 1–9 / 空格 / Enter / Esc 跳过；radiogroup / checkbox。面板只交 id，文案与缩略图由 hook 从卡上取。答完的回执（「问题 · 答案」）**不再画进时间线**，只以 `questionAnswered` 系统条目留在数据里、`userText`（i18n）进对话。v2 §3.4)
        │       ├── StudioOperatorConfirmCard (确认卡：多步 / 生成两支，就地换「已确认 · 时间」)
        │       └── StudioOperatorLightbox (全屏单例，模块级 store，三处共用)
        ├── StudioDockPanelArea (studio/ — 工具面板宿主，见下方规则 3)
        ├── StudioKeepChangePanel (image/)
        └── StudioCommandPalette (studio-shared/chrome/ — Cmd+K)
```

**operator 系对外只有一颗入口**（`assistant-operator/index.ts`）：`StudioOperatorDock`（`StudioWorkspaceUI` 与 LoRA 工作台 `features/lora/components/LoraWorkbench.tsx` 挂）。其余是面板内部件，不从 index 导出。⛔ 撤回只有每轮过程行上那一颗「撤销」（owner 2026-09-24）：✦ 字段还原、全部还原、逐步撤销、连对话一起回、恢复到这一步（含整套配置快照）都已删除。训练 tab 的身体在 `features/lora/components/training/TrainWizard.tsx`（配 `features/lora/hooks/use-lora-train-wizard.ts`），`LoraWorkbench.tsx` 里只剩 tab 分派那一行。
**卡片已收敛为五类（v2 §3.2）**：消息 / 问题 / 确认 / 结果 / 证据 + 系统行，分派表在 `StudioOperatorTimelineRow.tsx`（`STUDIO_OPERATOR_CARD_KINDS`）。⛔ `StudioOperatorSpendConfirmCard` · `StudioOperatorAssetChoiceCard` · `StudioOperatorProgressBand` **三个文件已删**，旧的覆写三选条也整块删掉 —— 别再按名字找：花钱确认随决策 8 消失，缩略图单选并进问题卡，覆写三选降级成问题卡，进度带的两样挂件搬去了头部。`StudioOperatorConfirmCard`（`confirm` 两支；生成支确认即客户端扣扳机）· `RuleChip`（面板已渲染）· `AssistantSettingsDialog` + `AssistantAvatarGlyph`（入口是**头部右上 ⋯ 菜单里的「助手设置」** → `onOpenAssistantSettings`，开合 state 在 Dock；⛔ 没有常驻齿轮。弹窗只是外壳，内容住 `business/assistant-settings/AssistantSettings`（助手设置 B：「人设 / 记忆」两页、改了就存，与 `/settings/assistant` 同一份）；⛔ `AssistantPersonaPreview` 已删。⋯ 菜单只有「助手设置 · 隐身」两项，历史会话只走标题下拉，D12 B7 / B9）· `StudioOperatorTimelineList`（面板那颗 `threadRef` 容器，`role=log` + `aria-live=off`；播报只走同文件的 `StudioOperatorLiveStatus`：开始 / 完成 / 停止 / 失败四句，§9.1）。
**皮肤是方向 B「玻璃仪表 · 浅色」（v2 §12）**：三层玻璃 = 面板（`assistant-glass-panel` + `shadow-pop`，18px 圆角）/ 卡片（`bg-card` + `border-border` + `shadow-assistant-card`，⛔ 不带模糊）/ 浮层（`assistant-glass-overlay` + `shadow-assistant-overlay`，历史下拉 · +菜单 · 模型选择器）。「当下要你动手的那张卡」（问题 / 确认待决 / 输入区 / 结论编辑）多一档 `border-assistant-line-strong` + `shadow-assistant-raised`。**信号位只用近黑实底 + 白字**（`bg-foreground text-background`）—— ⛔ 不用 `--primary`，那一支被工作台的生成键占着（§12.2）。token 全在 `globals.css`，⛔ 组件内不写 hex、不写任意值。

已删、勿按名字复活：`StudioOperatorChangeRail` · `StudioOperatorRestoreButton` + `types/studio-operator-checkpoint.ts`（撤回收成一个入口，owner 2026-09-24）· `StudioOperatorRoundSummary`（本轮记录不在界面上显示，owner 2026-09-24；续跑按钮拆成 `StudioOperatorResumeChip`）· `StudioOperatorPlusMenu` + `ContextCardChip`（D12 U2–U4）· `StudioOperatorCritiqueCard` + `use-studio-operator-critique.ts` + `lib/studio-operator-claim.ts`（出图后不自检，D12：助手不会自己去看刚出的图，用户 `@` 一张让它看时由正文回答，`critique_result` 那一步折进过程行）· `StudioOperatorResearchCard`（证据在回答底下的 `StudioOperatorAnswerSources`，过程折进 `StudioOperatorToolGroup`，找到的图摆在回答底下（`StudioOperatorWebCandidateGrid`，日志条只留一句「搜索 Google 图片：… · N 张」），找到的视频排在图下面（`StudioOperatorWebVideoRow`，日志条只留一句「搜索视频：… · N 个」））· `StudioOperatorReferenceAnalysisCard`（`analyze_references` 工具仍在，是 v2 内核 `set_prompt` 的取材来源，历史里的 `referenceAnalysis` 喂 `readOperatorReferenceProfiles`；v3 写词不走它，看图由主模型自己看）· `StudioOperatorQuestionCard` + `PlanOptionVisual`（反问 = 输入区 `StudioOperatorQuestionBlock`，一帧一组 ≤4 题、界面一次一题；选项 `visual` 暂无渲染方，助手提示也不要求它）· `StudioOperatorStreamingText`（正文按 `message_delta` 追加到同一条 `streaming` 气泡，末尾一根不闪的光标，定稿帧按 id 整体覆盖；`motion-reduce` 下写完才画）。

**视频档素材轨**（owner 2026-09-24 视频画板）：⛔ 没有「关键帧 / 多图参考 / 全能参考」模式 —— 这一枪走哪个端点由挂了什么推出来（有参考项 → 参考端点，首尾帧随行；否则关键帧端点），与画布同一个 `videoSendMode` / `resolveVideoSendModelId`。选择器一行一个型号 × 渠道（`isVideoPickerModel`）。素材排 `StudioVideoAssetRail`（owner 09-27 视频台 A：挂在输入框顶上）按类型编号，编号 = 显示顺序 = 参考档发送顺序（首帧 · 尾帧 · 参考图）；「＋」只有工具行的 `StudioVideoAssetChip`，拖放落点是整个输入框 —— 拖入 / 素材库 / 助手三条落法汇到同一份状态（`use-studio-video-assets.ts` 的 `acceptTransfer` / `acceptGeneration`），这一份 assets 由 `StudioPromptArea` 持有、传给素材排与 chip（上传中两边看得见）。视频档**不渲染** `ReferenceImageChip` 与提示词框里的参考图条（图在素材排上），舞台也不画参考轨、不铺参考图（还没出过结果、挂了首帧时首帧当封面）；负面提示词行只在实际端点收这个字段时出现。首帧在场、没挂参考项且线路带图锁比例时，`StudioSpecChip` 把比例组**禁用而不是移除**并说清怎么解除。

**手机形态**：Dock 在 `isMobile` 时图片 / 视频 / LoRA 档渲染 `StudioOperatorAvatarToggle`（右上角）+ `StudioOperatorMobileSheet`（单一高度、接近满屏，见上方组件树），装的是与桌面**同一个 `StudioOperatorPanel` 元素**（同一份 props，⛔ 别为手机再写一套面板内容）。判据是**宿主的域**不是路由：LoRA 手机端与桌面共用此 Dock，旧 `LoraAssistantDock` 已删除。配音台与 3D 台没有自己的宿主（没有可让助手改的表单）：桌面外壳那一栏读兜底的首页脸，手机挂 `<StudioOperatorBenchDock benchless />` —— 同一张首页脸 + 自己的开合（首页宿主 `open` 恒真），入口同样是右上头像（owner 11-18）。

**四张脸**：宿主契约多一格 `face`（`{domainIcon, contextLine(), emptyLine, inputPlaceholder}`，见 `src/contexts/studio-operator-host.tsx`），四份宿主各自实现，Dock / Header / EmptyState 只读它。⛔ 组件里不许按 `domain` 分叉挑文案 / 图标 / 药丸（`StudioOperatorDock.web.test.tsx` 有源码扫描守着）。静态那几样按域查表走 `src/features/assistant/hooks/use-studio-operator-face.ts`，只有 `contextLine` 是宿主自己算的。⛔ `STUDIO_OPERATOR_SUGGESTIONS` · `STUDIO_OPERATOR_EMPTY_SUGGESTION_COUNT` 与三语 `StudioOperator.suggestion.*` 已整块删。空态起手药丸 `face.starterPills` · `STUDIO_OPERATOR_FACE_PILLS` 与三语 `face.pill.*` 也已删（owner 11-04，ui-spec §2）；对话里唯一一排药丸是库页报的「她缺什么」（`useLibraryPills`）。

**收起态**：**右上角 36px 人设头像 + 数字角标，头像即唯一开关**（点开，再点或 Esc 收回；展开时悬停写「收起 · Esc」）。⛔ D7 ④ 的「右下 44px 近黑圆按钮」与画布顶栏那颗「助手」胶囊（`shell-assistant-toggle`）一起退场；⛔ 仍旧没有微状态卡、`N/M` 读数与那句状态词；**运行指示**（2026-10-14 §9.1）：在跑 = 运行环 + 右下呼吸点，收着时跑完 / 出错留一颗完成 / 风险色点，打开即清（外壳 `StudioOperatorDock` 渲染期派生，`activity` 传给头像）。机制与十条动画铁律见 `docs/references/pages/assistant-shell-v2.md §4.3`。

施工基准 `docs/references/pages/assistant-shell-v2.md`（A 方向节 · §3.2 五类卡片 · §4.3 收起态 · §12 皮肤）；`assistant-shell.md` 只作钱闸 / 检索链参考。动这一系之前先读 v2，别照现状扩。

按需挂载、不在主树固定位置的常用单元：StudioWorkflowPicker
（studio-shared/workflow/）、StudioSpecChip（studio/）、StudioErrorBoundary（studio-shared/chrome/）。

**画布不在这个目录**：`/studio/node` 的全部实现在 `src/features/canvas/components/`（v4 工作台 `node/workbench-v4/` + 节点卡 `node/nodes/v4/`），分层与禁改见 `src/features/canvas/components/CLAUDE.md`，基准见 `docs/references/pages/node-canvas-v2.md`。两边**不共用**面板与动作总线——画布走 `useNodeCanvasActions()` 与 v4 op 表，⛔ 别把 studio 的 context 或 operator 组件搬进画布。

## Data Flow

```
User Input (prompt, aspect ratio, cards)
    ↓
StudioFormContext (HOT — useStudioForm)
    ↓
StudioDataContext (cards, projects via useStudioData)
    ↓
useUnifiedGenerate() → POST /api/studio/generate
    ↓
StudioGenContext (result via useStudioGen)
    ↓
GenerationPreview renders result
```

## Rules

1. **Before modifying any component**: check which context hooks it uses (`useStudioForm`, `useStudioData`, `useStudioGen`)
2. **Panels**: controlled by `StudioFormState.panels` — toggling is handled by reducer dispatch, not local state
3. **Panel hosts**: `StudioDockPanelArea` (studio/) renders the centred dialogs (civitai, voiceSelector, voiceTrainer, audioTranscribe, videoAudio, script)，由 **`StudioWorkspaceUI` 直接挂载**。⚠ 它还持有全仓唯一一处 `imageUpload.setMaxImages(...)` —— 不挂载它，参考图上限就是 Infinity。比例 / 规格走 `StudioSpecChip`（自持开合，不占 `panels`）。
4. **Entry point**: `index.ts` re-exports the main component

## Relatively Isolated Components (safer to modify)

- `CompareGrid.tsx` (image/) — **共享图墙**：多模型、单模型多张、以及两者相乘的矩阵都渲染它（`VariantGrid` 已于 2026-08-14 退役）。格子自带模型名，同模型多张时带 `1/2` 序号
- `StudioCommandPalette.tsx` (studio-shared/chrome/) — Cmd+K overlay, reads context but doesn't write
- `StudioErrorBoundary.tsx` (studio-shared/chrome/) — Error recovery wrapper

## High-Risk Components (modify with caution)

- `StudioPromptArea.tsx` (studio/) — Core input, dispatches to FormContext
- `StudioCanvas.tsx` (studio-shared/chrome/) — result surface, complex layout logic
- `StudioWorkbenchLayout.tsx` (studio-shared/chrome/) — 三模态共用的横向外壳

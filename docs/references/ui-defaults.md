# UI 默认食谱 — ui-defaults.md

> 状态：**现行默认（2026-09-03 owner 拍板三条：字体收回脊柱 · semantic 颜色全站锁死 · UI 完成定义压成 8 项）**。
> 定位：AI 或人动任何 UI 之前必读的**肯定句清单**——不写"不准"，只写"默认这样做"。禁忌见 `forbidden.md`，治理边界见 `brand-dna.md`，实现事实见 `frontend.md`，动效原则见 `interaction.md`。
> 冲突时：[`ui-spec.md`](ui-spec.md)（界面规范，owner 2026-10-24 逐个确认，冲突点列在它的 §0）> 本文 > 当前页面长相 > 任何 skill 的自带审美。需求卡（`templates/ui-request.md`）里没写的，一律按本文默认。
> 本文无未决项；标 **[待验证]** 的（页面切换 View Transitions）验证通过前不用。

---

## 1. 字体 — 三个槽，全站同一套

| 槽       | 类名           | 拉丁       | CJK（zh / ja）              | 用在哪                                                                                                                                                         |
| -------- | -------------- | ---------- | --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **正文** | `font-sans`    | Geist      | Noto Sans SC / Noto Sans JP | 一切默认文字、控件、表格、标签                                                                                                                                 |
| **等宽** | `font-mono`    | Geist Mono | 回落正文 CJK                | 参数、seed、代码、数值、模型 id、快捷键                                                                                                                        |
| **展示** | `font-display` | Fraunces   | Noto Serif SC / JP          | **只给两处**：首页 hero、legal 页标题（owner 2026-09-03；空态大标题 2026-10-25 按 ui-spec ⑱ 退掉）；应用内页面 h1 一律正文槽加粗，**不进控件、表格、卡片标题** |

**等宽槽判据（2026-09-20，进度表 32 ②）**——`font-mono` 只给**机器串**，两问一判：

- **这串字是机器产生或机器读的吗**：数值（价格 · 尺寸 · 时长 · 时间码 · 计数 · 百分比）、id（模型 id · seed · voice id · 触发词 · 掩码 key · @handle · 域名 · 短代号如 `S01`）、参数行（`1024×1360 · Steps 30`）、代码与提示词原文、快捷键 → **等宽**，数值再配 `tabular-nums`。
- **这串字是写给人读的一句话吗**：标签 · 按钮文案 · 标题 · 分组头 · 状态词 · 说明 · 文章标题 · 出版方名 → **正文槽**。含 CJK 的更是如此：Geist Mono 没有 CJK，整句会回落到正文 CJK 字形，等宽只让句中那几个拉丁字母对不上，白付一次视觉噪音。
- **一格里两样都有**就拆两个 span（评价卡的「首帧 / 00:04」已按此拆），⛔ 不给整行套等宽；拆不动时以**哪一半是主语**为准（`已挂 3` 是标签，`×1.25` 是数值）。
- 机器门只守最硬的那一档：`src/test/typography.contract.test.ts` 扫 `src/**/*.tsx`，`<h1>`–`<h6>` 上出现 `font-mono` 即红。按钮与 span 两边都有正当用法（掩码 key 是按钮、触发词 chip 是按钮），⛔ 不为它们造规则。

规则：

1. **栈顺序三语一致**：拉丁字体永远排第一，CJK 排第二。zh/ja 下正文栈写成 `Geist, Noto Sans SC`（ja 为 Noto Sans JP），不能把 Geist 丢掉——丢了会让标题和正文里的英文长得不一样。
2. **没有 `font-serif` 槽**：真要衬线用 `font-display`，否则就是正文 `font-sans`。
3. **首页营销域与 legal 页也只用这三槽**：首页保留的只是"标题用衬线"这个用法（走 `font-display`），不另起字体家族变量。
4. 根布局挂载 7 个家族（Geist · Geist Mono · Fraunces · Noto Sans SC · Noto Sans JP · Noto Serif SC · Noto Serif JP，见 `src/i18n/fonts.ts`）。
5. **字号只走下面这张表**，⛔ 不写 `text-[13px]` 一类 arbitrary（Hard Rule 5），⛔ 不为同一个值再起第二个名字。更大的只在 `font-display` 槽里出现。
6. **字重只有两种**：正文 400 · 要认出来的那一项 600（`font-semibold`）。⛔ `font-medium`、⛔ `font-bold`。
7. **行高**：正文 `leading-normal`(1.5)，CJK 段落 `leading-relaxed`(1.625)，标题 `leading-tight`。
8. **助手面板例外（owner 2026-10-16，P4 第 9 项）**：面板根挂 `assistant-type`，zh 下 CJK 那一位换成系统字优先（PingFang SC → Hiragino Sans GB → Microsoft YaHei → Noto Sans SC），拉丁仍 Geist 打头、ja 不变；正文与输入框 `text-md leading-reading`（15px · 1.7）。⛔ 别处照抄这一档，要扩到全站先问 owner。

**字号档 → 用途（四档两重，owner 2026-11-11 定、2026-12-24 全站换完；真值 SoT = `src/app/globals.css`，机器门 = `src/test/typography.contract.test.ts`）**

| 档         | 值               | 用途                                                    |
| ---------- | ---------------- | ------------------------------------------------------- |
| `text-2xs` | 0.6875rem / 11px | 时间、计数、标签、角标、图上编号。**全站下限**          |
| `text-2sm` | 0.8125rem / 13px | 控件、菜单、行标题、说明，默认档                        |
| `text-md`  | 0.9375rem / 15px | 对话与提示词正文；配 `font-semibold` 是弹窗和面板的标题 |
| `text-xl`  | 1.25rem / 20px   | 一屏里最大的那一行，最多一处                            |

例外只有这几处：创作首页那句大字 `text-3xl font-semibold`、首页大输入框 `text-lg`、手机上的输入框 `text-base`（不到 16px，iOS 一点就放大整页；`md` 起回到四档）、wordmark `text-brand`、首页营销域的 `text-hero-*`。

**展示槽已拍板（2026-09-03）：A = Fraunces + Noto Serif SC/JP**，全站唯一衬线，首页 08-28 方向 B 的衬线标题与 legal 页 Fraunces 合成这一个槽。代价是 zh/ja 页面首屏多一个 Noto Serif 请求，`preload: false` 已挡在关键路径外。

---

## 2. 颜色 — semantic 全站一套，强调色只有 `--primary`

### 2.1 脊柱（锁死，任何域不得覆盖）

| 语义             | token                                                                                        | 现值（浅色）                                                                      |
| ---------------- | -------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| 页面底           | `bg-background`                                                                              | 纯白 oklch(100%)                                                                  |
| 卡片/浮层        | `bg-card` `bg-popover`                                                                       | 纯白 + `border-border`                                                            |
| 次级面           | `bg-muted` `bg-secondary` `bg-accent`（hover）                                               | oklch(97%) 中性浅灰                                                               |
| 壳底             | `bg-surface-sunken`（只给应用壳 `--sidebar` 用）                                             | #ebebeb = oklch(94%)，2026-09-03 已落地                                           |
| 正文/次文        | `text-foreground` / `text-muted-foreground`                                                  | oklch(14.5%) / oklch(52%)（2026-09-03 由 55.6% 压深：原值对 `--muted` 只有 4.35） |
| 主动作           | `bg-primary text-primary-foreground`                                                         | 纯黑上白字                                                                        |
| 破坏             | `bg-destructive` / `text-destructive`                                                        | 红                                                                                |
| 边/输入/焦点     | `border-border` `border-input` `ring-ring`                                                   | oklch(92.2%) / 70.8%                                                              |
| 已应用/警告/风险 | `--status-applied` / `--status-warning` / `--status-risk`，各带 `-surface` 浅底（risk 除外） | 绿 #16794c · 琥珀 #a04f00 · 红 #b3261e；对比度见 globals.css 注释                 |
| 模态             | `bg-modality-image` / `-video` / `-audio`（**只给 prompts 域**，见 §2.3）                    | 紫 292 / 蓝 255 / 玫瑰 10，低饱和                                                 |

**素档的值 2026-11-11 起偏暖（owner 定，值与对比度见 ui-spec.md §3.3）；上表「现值」一列是 09-03 的来历，真值以 `globals.css` 为准。**

**两档外观：素（默认）/ 暗房（owner 2026-10-24）。** 上表是素档的值；暗房的值只写在 `globals.css` 的 `.dark` 一块（色板 = 9f 方向 E 样件的暗房：壳 `#060607` · 面板 `#111214` · 次级面 `#191a1d` / `#1f2023` · 字 `#ecebe7` / `#8e8c86`，对比度逐对算过、写在那块注释里），组件**不认外观、只用 token**。

- 换档在头像菜单「外观」一行，只记在本机（`src/lib/theme.ts`，localStorage `pv:theme`），⛔ 进账号、⛔「跟随系统」。
- 选了暗房 = `<html>` 挂 `.dark`，**只在 `(main)` 里挂**（`THEMED_ROUTE_SEGMENTS`，`theme.test.ts` 扫目录对账）：首页、登录注册、隐私 / 条款、对话分享页一直是素。首帧由根布局 `<head>` 的脚本挂（⛔ 先白一下），进出 `(main)` 由 `ThemedScope` 挂 / 摘。
- 域皮肤（画布 / LoRA / 配音间）跟着外观走：各自的暗档写在 `.dark .domain-*` 一块，⛔ 在域里钉 `color-scheme: light`。
- **查看器跟着外观走**（ui-spec §9「查看器」，2026-10-25）：`InPlaceViewer`（素材 / 画廊）是 `scrim` 上的大卡，素档白、暗房 `float`。还没并进来的 `MediaDetailViewer`、画布图片编辑工作台在各自那一台改到之前仍两档都暗：要么自己挂 `.dark`，要么用 §2.4 的固定明暗 chrome。

### 2.2 "白"只有一种

> 2026-10-25 起层次以 [ui-spec.md](ui-spec.md) §3.2 为准：`ground`（= `--surface-sunken`）→ `panel`（= `--background` / `--card`）→ `fill`（= `--muted`）→ `fill-strong`，浮起来的另有 `raise` / `float`（= `--popover`），值在 `globals.css`。下面是这几层的来历。

浅底只有脊柱这几层，域不各自给值：

- **页面底 = `--background` 纯白；分组/次级面 = `--muted` 中性灰。** 首页 `--paper/--panel`、LoRA `--lora-page/--lora-well`、壳 `--sidebar` 全部 alias 到这两个，不再各自给值。**壳底例外（owner 2026-09-03 拍板保住浮岛层次）**：脊柱新增第三层 `--surface-sunken: oklch(94% 0 0)`，只给应用壳 `--sidebar` 用，主卡浮在它上面。连同下面的 `--surface-workbench`，全部就是四层：`--background` 纯白 · `--muted` 97% · `--surface-sunken` 94% · `--surface-workbench`；域不得再造第五种浅底。
- **画布米纸与 composer 象牙是"材质"，不是页面底**：作为 canvas 域和 studio 域各自的材质 token 保留，只贴在卡片/输入条那一件东西上，不铺整页。
- **第四层 `--surface-workbench`（owner 2026-09-03，配音间灰底+白卡推广到工作台）**：配音间原实现是 `#f4f4f1`，真机实测与壳底 `--sidebar`（计算值 #ebebeb）通道差 (9,9,6)，超过「肉眼几乎一样」的 ≤6 判据，没有直接复用 `--sidebar`，单独开了这一档（暗色沿用 `--surface-sunken`，即壳底暗档，配音间锁浅色没有暗档可对齐）。工作台框 = `.workbench-ground`（灰底地台）+ `.workbench-card`（白卡），四个工作台（配音间 / 图像 / 视频 / LoRA）共用一份值，值以 `src/app/globals.css` 为准，不在域内各自维护。**2026-09-20（进度表 32 ④）画廊页与素材库页也推到这一层**：页面底（含两页的 `loading.tsx` 与素材库未登录壳）走 `bg-surface-workbench`，卡走不透明 `bg-card` —— 画廊卡原本是 `bg-card/84`、素材库图块是 `bg-muted/40`，半透明白摆在纯白页面底上等于没有卡，换到灰底后卡边才立得住。⛔ 只换底与卡面，卡片布局与信息不动（那是 34）。

### 2.3 强调色

**黑（`--primary`）只管动作；`--highlight`（素档蓝、暗房米白）只表示「选中了、正在进行」，焦点环也是它**（ui-spec.md §3.1，2026-10-25 替掉 2026-09-06 的「全站只用 `--primary`」）；`--modality-*` 仅 prompts 域使用。⛔ 不新造域强调色变量。

不做大面积填色，不做渐变。

### 2.4 写法

- 颜色一律用 token 类名，Tailwind 调色板类（`text-amber-700` `bg-emerald-500/15` 一类）**不出现在业务代码**。文字用 `text-status-*`，浅底用 `bg-status-*-surface`，实心点 / 进度用 `bg-status-*` 或 `bg-status-*/70` 一类透明度。
- **风险面**：浅红底用 `bg-status-risk-surface`，同一个 className 里文字 `text-status-risk`、边 `border-status-risk/N`；不拿 `bg-destructive/N` 透明度凑浅红。`--destructive` 只给**实心破坏按钮**（`bg-destructive text-destructive-foreground hover:bg-destructive/90`）。警告浅底同理用 `bg-status-warning-surface`。对比度（实算）：`#b3261e` 对 risk-surface **5.91** · 对白 **6.54** · 对 `--surface-workbench` **5.93**；`--foreground` 对 risk-surface **16.65**；暗档 `#e06c65` 对 `#3e1d1a` **4.66**；warning **5.28** · applied **4.98**。
- 未清的两处例外：**装饰性渐变**（素材库未登录壳的占位图块）与**贴在媒体上的固定明暗 chrome**（`bg-neutral-950/85` 的 stage HUD、3D 预览黑台、图上白底小按钮）——后者刻意不跟随主题，换 `foreground` / `background` token 会在暗档整个翻过来。图上的标签 / 读数 / 播放钮 / 遮罩统一写 `bg-black/N` + `text-white`（暗色主题模块 2026-10-24 把 35 处 `bg-foreground/N text-background` 收成这一种：暗房里它们会变成浅底黑字，和同屏的暗标签不一致）。⛔ 实底 `bg-primary` / `bg-status-*` 上写死 `text-white`：暗房里这几格变浅，字用 `text-primary-foreground` / `text-background`。
- 任何新颜色先用脚本算对比度（Claude Code 用 `contrast-check`，其他客户端用同等 WCAG 计算），文字 4.5:1、大字与图标 3:1、AA 底线 24px 命中区。
- 透明度修饰符是允许的：`bg-primary/90` `border-border/60`。

---

## 3. 间距、圆角、阴影

- 间距只走 Tailwind 4 尺度：控件内距 `px-3 py-2`，卡片内距 `p-4`，区块间距 `gap-4` / `gap-6`，页面外距 `px-4 lg:px-6`，最大宽 `max-w-content`（画廊、素材库这类内容浏览页不封顶）。
- 圆角：按钮、药丸、圆钮、头像、开关、搜索框、切换条一律全圆（`rounded-full`）；其余照 ui-spec.md §5 圆角表，档位 `rounded-12 / 16 / 20 / 24` 加上原有的 `rounded-md`(8) / `rounded-2xl`(18)。基准 `--radius: 0.625rem` 不改。
- 阴影：只用 ui-spec.md §5 的九种（`shadow-ring / soft / seg / card / lift / pop / bar / media-action / focus`，值在 `globals.css` 的 `--elevation-*`，暗房各自一套）；⛔ `shadow-md` / `shadow-lg`。暗房靠亮度分层：浮层里的浅底块自动升一档（`globals.css`「叠一层亮一档」那段，自写浮层挂 `data-float`）。
- 边线：`border-border` 一档；材质描边（画布卡）用域内 token。

### 3.1 画布节点卡例外（owner 2026-09-08 定，只此一处）

画布上的节点卡是全站唯一不走 `rounded-lg` 的卡片：它同时是**卡片、可拖对象和工作面**，在缩放的画布里比页面卡片需要更软的轮廓才认得出「这是一块可以拿起来的东西」。

- 圆角走 `rounded-node`（脊柱新增的一档，比卡片档大一档），并与 `corner-squircle` 一起写：连续圆角只有 Chromium 认，不认的浏览器自动退回同值的普通圆角——形状差、布局不差，是渐进增强不是分支。
- 材质分两种，**不要混**：卡面用不透明卡色（画布上可能同时有上百张卡，半透明卡每帧都要合成）；只有浮层——工具条、右键菜单、媒体 transport、移动端浮动条——用 `surface-glass`（半透明面 + vibrancy）。
- 卡的立体感靠**两层低不透明阴影**（一层贴边、一层大扩散），不靠一档 `shadow-lg`；展开态把扩散那层加大，就是「当前工作面」。
- 填充式控件（填充输入、inset 分组、分段控件底、滑杆轨）用 `surface-fill` 三档，值由 `--foreground` 派生，⛔ 不引入新色相；最深那档只做非文本图形。
- 其他页面的卡片**不跟着抬**，这一节的授权范围就是画布节点卡及其卡内控件。

### 3.2 图标 — Phosphor 一套，只从桶里拿

- 图标库是 **Phosphor**（`@phosphor-icons/react`），全站唯一一套。lucide 已卸载，`src/**` 再出现 `lucide-react` 由 eslint 报错。
- 默认 **weight `regular`**（ui-spec.md §9，2026-10-25 起），尺寸与颜色由调用点的 `className` 给（`size-4` 一档为主，`currentColor`）；全局默认写在 `src/components/icons/IconDefaults.tsx`，⛔ 不在调用点逐个传 `weight` / `size` prop。
- **只从桶 `@/components/icons` import**，⛔ 不直接 import `@phosphor-icons/react`：桶是换库时唯一要改的一处，也是「这个语义用哪个字形」的唯一裁决点。
- 需要新图标：**先查桶**——多数语义已经有了（同义词落在同一个字形上是有意的）。桶里没有才加一条 re-export，并挑与已有字形同族的那一支，⛔ 不为一个页面引入孤立风格。
- 转圈只有一个来源：`@/components/ui/spinner` 的 `Spinner`（三个点依次变深，自带 `motion-reduce` 降级，见 `loading.md`），⛔ 不在调用点手写 `animate-spin`。

---

## 4. 动效配方 — 每个交互一行，直接照抄

时长/曲线只用 `globals.css` 的 token：`--duration-fast` 120 · `--duration-base` 200 · `--duration-slow` 320 · `--duration-reveal` 500；曲线 `--ease-standard`。只动 `transform` / `opacity`。**每条都带 `motion-reduce:` 降级**。

> 真值 SoT = `src/app/globals.css` 的 `--ease-standard: cubic-bezier(0.22, 1, 0.36, 1)` 与四个 `--duration-*`。⛔ 别信任何写着 `150 / 300 / 400ms` 或 `cubic-bezier(.2,0,0,1)` 的设计稿——那是 2026-09-06 助手改版简报里的一处错值，已在 `pages/assistant-shell.md` §11.5 订正。

| 交互                                      | 配方                                                                                                                                                                                                                                                                                                                                                                                                                      | 库                 |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| 按钮/卡片按压                             | `active:scale-98 transition-transform duration-fast`（`<Button>` 自带）                                                                                                                                                                                                                                                                                                                                                   | CSS                |
| hover 提亮                                | `transition-colors duration-fast hover:tint-hover`（任何底色叠同一层，ui-spec §8）                                                                                                                                                                                                                                                                                                                                        | CSS                |
| 焦点环                                    | 只在 `:focus-visible` 出：2px 实色 `ring`（= `highlight`）、离边 2px、不透明、不做动画，全局默认在 `globals.css` base 层，⛔ 半透明、⛔ 鼠标点下也出环；贴圆角 / 压在图上的控件改写 `focus-visible:shadow-focus` + `outline-none`（同一观感）                                                                                                                                                                             | CSS                |
| Dialog 开/关                              | 已内置：`data-[state=open]:animate-in fade-in-0 zoom-in-95` / closed 反向，`duration-200`。**不要覆盖**。例外只有两处（owner 2026-10-08）：`AlertDialog`（删了找不回的大事）与 `QuickSetupDialog`（点「配置 / 换一把」那颗键弹出的录入框，`DialogContent growFromPointer`）——从按下的那一点长到正中（`spring-expand`），关上缩回那一点（`duration-base` + `ease-in`），实现收在 `lib/grow-from-pointer.ts`，⛔ 调用方不写 | radix + tw-animate |
| Sheet / Drawer 开/关                      | Sheet 已内置 slide；手机底部抽屉走 vaul，自带拖拽关闭。**不要自己写 translateY**                                                                                                                                                                                                                                                                                                                                          | radix / vaul       |
| Popover / Dropdown / Tooltip              | Popover / Dropdown / Select 已内置同一套（`ui/menu-spec.ts` 的 `MENU_MOTION_CLASS`）：开 `spring-slot` 放大 + 由糊变清，关 `duration-fast` 且关着那一拍 `pointer-events-none`；tooltip `fade-in-0 zoom-in-95`、delay 0                                                                                                                                                                                                    | radix              |
| 列表/网格项进入                           | `motion.div` `initial={{opacity:0,y:8}} animate={{opacity:1,y:0}}` + 父级 `staggerChildren: 0.03`，最多前 12 项做 stagger，其余直接出现                                                                                                                                                                                                                                                                                   | motion             |
| 元素移除                                  | `AnimatePresence` + `exit={{opacity:0,scale:.98}}`，`duration-fast`                                                                                                                                                                                                                                                                                                                                                       | motion             |
| 骨架 → 内容                               | 灰块**静止**（⛔ `animate-pulse` / 呼吸，owner 2026-10-08）；数据到了内容在自己那一格里由糊变清（图 14px → 清楚 0.5 秒、按位置左上往右下错开 70ms；行 / 文字短暂一糊），实现只有 `components/ui/load-reveal.tsx` 一份；**骨架尺寸 = 内容尺寸**，不许跳动；细则见 `loading.md`「页面 / 列表加载」                                                                                                                          | motion / CSS       |
| Tab / 分段选中指示条                      | `layoutId="tab-indicator"` 共享布局动画                                                                                                                                                                                                                                                                                                                                                                                   | motion             |
| 面板从触发物长出来（助手头像 / 画布侧栏） | 面板按全尺寸排版，只动 `clip-path` 内缩：先横成一条标题条，`LIQUID_TIMING.unfoldDelayS` 后纵向展开；弹簧 `LIQUID_SPRING`；标题随第一拍、正文随第二拍短模糊进场；动着时投影走外层 `drop-shadow`，落定后撤                                                                                                                                                                                                                  | motion             |
| 换内容（同一位置的字 / 图标换成另一份）   | `BlurSwap`（`components/ui/blur-swap.tsx`）或 `useBlurSwapIn`：新内容由糊变清进场（`LIQUID_TIMING.swapInS` / `blurPx`），只有进场、首次挂载不播；owner 2026-10-07 定                                                                                                                                                                                                                                                      | motion             |
| 选中态切换（卡片/chip）                   | `transition-[background-color,border-color,box-shadow] duration-fast`                                                                                                                                                                                                                                                                                                                                                     | CSS                |
| 生成进度                                  | 不确定 = spinner；确定 = 进度条 `linear`（`loading.md`）                                                                                                                                                                                                                                                                                                                                                                  | 已有组件           |
| 页面切换                                  | 默认无动画。**[待验证]** Next 16 `viewTransition` 可试，验证通过前不用                                                                                                                                                                                                                                                                                                                                                    | —                  |
| 数字变化                                  | 读数变了逐位滚：`RollingNumber` / `RollingText`（首次不滚）；进来时「数一遍」：`CountUp`（`COUNT_UP_SPRING`，设置页用量，owner 2026-10-08）；`number-ticker.tsx` 只剩素材侧栏                                                                                                                                                                                                                                             | 已有组件           |
| 拖拽                                      | 排序 / 挪位置用 dnd-kit；跨区域、带文件的拖放用原生 HTML5 + `src/constants` 里的 MIME（dnd-kit 接不到桌面拖进来的文件；pragmatic-dnd 11-01 已删）；拖起 `scale-[1.02] shadow-lg`，落下回弹 `--ease-soft-return`                                                                                                                                                                                                           | 已有依赖           |

**app 内动效库只有一个：`motion`，且只从 `motion/react` 进**（服务端安全的那一档走 `motion/react-client`）。`framer-motion` 是 `motion` 的旧包名，`package.json` 里**没有**它 —— 写 `from 'framer-motion'` 不会报模块找不到（`motion` 把它作为传递依赖拖了进来），只会让一个幽灵包悄悄进 bundle。

**首页营销域**例外：GSAP 允许，且只在 `src/components/business/home-v4/**` 内动态导入（`CLAUDE.md` 动画库分工）。截至 2026-09-20 首页一行 GSAP 都没有——规则照样立着，它守的是下一次有人想加的时候。

两条都由 `eslint.config.mjs` 的 **`ANIMATION_LIBRARY_FORBIDDEN_PATHS`** 守（`@typescript-eslint/no-restricted-imports`，与 Phosphor 图标门同一条规则 id，⛔ 不能各起一个块——flat config 会整块替换同名规则的 options）。

**液态展开那一族**（owner 2026-09-26 定 B）走 `constants/motion.ts` 的 `LIQUID_SPRING` / `LIQUID_TIMING`：形状只裁剪不变尺寸，这是「只动 transform / opacity」之外唯一放行的 `clip-path` 用法；内容换场的短模糊（`filter: blur`）只在这一族、上表「换内容」那一行（`BlurSwap`，owner 2026-10-07 起）与「骨架 → 内容」那一行（`load-reveal`，owner 2026-10-08 起）里用。⚠ 同时要让工作台每帧重排的场合**不用**这一族（owner 09-26「打开时有点卡」）：图片台的助手列从右侧滑入、工作台同一根弹簧让位，只动 `transform`。 chip 弹层**不在**这一族（owner 2026-09-26 从四种开法里选 ②「从 chip 放大」，替掉液态共享形状）：弹层以 chip 中心为原点从 0.72 放大、由糊变清进场（`spring-slot` 弹簧，轻过冲），关上缩回 chip（`--duration-base` + `ease-in`）；每颗弹层各开各的、⛔ 不跨弹层共享形状。实现只有一处（`studio-shared/primitives/tool-surface.tsx` 的 `useStudioChipPopoverMotion`，起止形态见 `CHIP_POPOVER`），宿主用 chip 外观（`outline`）接入，⛔ 不在弹层里各写一套开合动画。 分段切换也在这一族（`components/ui/liquid-segmented.tsx`，owner 2026-09-26「视频里那个效果」）：选中块的两条边各一根弹簧，往哪边走哪边是硬的 `lead`、身后是软的 `trail`，途中被拉长再收拢；选中块是一层按两条边裁出来的实底，里面反色再排一遍字，字是被扫过时逐像素变色的。写法切换 · 标签台「整体 / 角色」分页 · 查资料「角色 / 画师」都用它，⛔ 不再各画一颗滑块。

**过冲那一族**（助手灯箱 / 参考图挂上去）走 `constants/motion.ts` 的 `EASE_POP` / `EASE_POP_STRONG`：时长照旧四档刻度，曲线单列是因为「蹦出来」和脊柱那条收敛曲线是两种意思。⛔ 组件里不再出现裸的 `ease: [...]` 数组。

### 4.1 弹簧三档（owner 2026-09-08 定，只给画布节点卡）

四档线性时长仍是全站默认。画布节点卡多出三档弹簧，因为它的展开是**物体在原地长大**——线性缓动会让这件事读起来像面板切换而不是同一张卡：

| 档              | 用在哪                                            | 感觉                 |
| --------------- | ------------------------------------------------- | -------------------- |
| `spring-expand` | 卡展开 / 收起 · 邻居让位 · 分区进入 · 展开钮旋转  | 主弹簧，轻微过冲     |
| `spring-slot`   | 槽卡进入 · 折叠段展开 · 分段控件 thumb · 开关拨子 | 更快更脆，几乎不过冲 |
| `spring-press`  | 按压回弹                                          | 无过冲               |

- 类名是 T-shirt 档：`duration-spring-expand` / `ease-spring-expand` 等。⛔ 不用数字后缀——数字档会和 Tailwind 内置的同名档在 tailwind-merge 里互相吞掉。
- **邻居让位与卡宽必须同一条曲线同一个时长**，否则卡长大和邻居退让读起来是两件事。
- **移除不用弹簧**：弹着消失像 bug，退回 `duration-base` + `ease-standard`。
- hover / 焦点 / 颜色过渡照旧走四档线性，本来就不该有弹性。
- `prefers-reduced-motion` 下三档整体退化为 `--duration-base` + `--ease-standard`（在 `globals.css` 里改的是 token 值本身，所以 keyframes 也一起降级）。

---

## 5. 交互状态 — 每个可点的东西都有这七态

`default` · `hover`（fine pointer 才有，叠一层 `hover-overlay`：`hover:tint-hover`）· `active/pressed` · `focus-visible`（`focus` 环：2px 板色 + 2px `highlight`，`focus-visible:shadow-focus`）· `disabled`（`opacity-45 pointer-events-none`；黑主钮改成 `bg-muted` 灰字，**不隐藏**）· `loading`（按钮内 `Spinner size="sm"` 替换图标，文字不变，宽度不跳）· `selected`（`aria-selected`/`aria-pressed`；图格选中只靠右上角的勾，当前那一行 `row-selected` / `fill`，见 ui-spec.md §9）。

- 状态不只靠颜色：selected 加图标或边线，error 加图标 + 文案。
- 点击有结果的按钮，结果必须可见：打开的东西有进入动画（第 4 节）；点了就有结果的（下载 / 保存 / 复制 / 上传）**结果写在键上**（`FeedbackButton`，§7.1），⛔ 弹 toast；失败 inline error + 可重试。
- 触屏（`coarse:`）：hover 态改为按压态；命中区 44px；tooltip 改为长按或省略。
- 命中区：fine 32/36px，coarse 44px，AA 底线 24px。

---

## 6. 移动端配方 — 375px 起，不是桌面缩小

**断点**：`<768` 移动壳（`MobileShell`：左上一颗抽屉键拉出 去处 · 工作台 · 库 · 历史，进台多一条「抽屉键 · 工具 ▾」顶栏（对话页不算台），见 `pages/app-shell.md` §6），`≥768` 桌面壳（`/studio` 外壳 768 起就与电脑同一套；外壳以外的页是 `AppSidebar`，768–1023 平板钉死收起档，见 `pages/app-shell.md` §6）。Tailwind `lg:` = 桌面壳（48rem），「1024 才放得下」写 `desk:`。组件内部**用容器查询** `@container` + `@md:`，不用视口断点。

| 桌面上的东西        | 375px 上变成                                                                                                                                                                                    | 用什么                                                                                  |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| 居中 Dialog         | 底部抽屉                                                                                                                                                                                        | `ResponsiveDialog`                                                                      |
| 锚定 Popover        | 触屏紧凑态抽屉；窄视口 + 鼠标仍是 Popover                                                                                                                                                       | `ResponsivePopover`                                                                     |
| 侧栏参数面板        | 底部 vaul 抽屉；页面底部固定一条主动作栏（生成/保存），底边用 `pb-safe-bottom`                                                                                                                  | `drawer.tsx` + `dvh` 全高布局                                                           |
| 多列表格            | 卡片列表，每行主字段 + 一个次级行                                                                                                                                                               | —                                                                                       |
| 模型选择器          | 同一个选择器，触屏自动切到底部抽屉分支，行内展开渠道                                                                                                                                            | `ModelPickerPopover`                                                                    |
| hover 显示的操作    | 常显或长按菜单                                                                                                                                                                                  | `dropdown-menu`                                                                         |
| 图墙                | 2 列，`gap-2`，缩略图 `aspect-square` 或 `aspect-[3/4]`                                                                                                                                         | grid                                                                                    |
| 点开看一张图 / 视频 | 整屏：从格子长出来，左右滑翻张、往下拉关上，信息在底部上滑（平时露动作行）                                                                                                                      | `InPlaceViewer phone` → `PhoneViewer`                                                   |
| 工作台出图结果      | 图撑满舞台（不画参考轨，参考图只在输入条里），动作键竖排在图右：下载 · 编辑 · 当参考 · 原图 · 更多；标签台输入条默认收成一行摘要，点它展开、点舞台收回；键盘和展开的输入条盖在图上，⛔ 把图压小 | `GenerationPreview` 手机分支 · `StudioTagsPromptArea` · `useStudioMobileComposerHeight` |
| 软键盘              | 已处理，dock 会让位                                                                                                                                                                             | `KeyboardInsetBridge`                                                                   |
| 全高容器            | `min-h-svh` / `h-dvh`，不用 `100vh`                                                                                                                                                             | CSS                                                                                     |
| 扣顶栏的高          | 读手机壳写下的 `--mobile-chrome-height`（`h-page` 就是它），⛔ 写死 `3.5rem` / `5.75rem`：顶栏实高 44 + 刘海安全区，装到主屏时写死的值会多出一截整页滚动                                        | `h-page` / `var(--mobile-chrome-height)`                                                |
| 横着滚的一排        | 药丸 / 切换条放不下就整排横滚（`scrollbar-none`），coarse 上下让出再抵回，保住 44 命中区；⛔ 散成两三行、⛔ 逐字折行                                                                            | `LibraryToolbar` · `GalleryHeader`                                                      |

**每条路由的移动端等级**（写进各 `references/domains/<域>.md`）：

- **完整**：gallery · assets · cards · prompts · u/[username] · 详情页 · 首页 · 登录。
- **降级**：studio/image · tags · video · audio · 3d · LoRA（11-18 第一轮）——同一副骨架：灰地台上一张舞台白卡（预览）+ 底部一张输入白卡（真输入 + 一颗模型药丸 + 右下圆形 ↑ 生成键；缺 key 键不禁用、点了就地 `QuickSetupDialog`）；其余参数进药丸弹层或抽屉。两档差异走 CSS 断点（`max-lg:` / `lg:`），⛔ 靠 `useIsMobile()` 分树（首帧闪桌面）。enhance · analyze 照旧参数进抽屉。
- **降级 · 画布（现行，11-18）**：手机是镜头带列表（`CanvasMobileRail`，桌面 ReactFlow 不挂）：顶上直接是四格分段（镜头 / 图 / 语音 / 文本），⛔ 自带页头；助手头像回壳顶栏右端那一格（同一颗 `StudioOperatorDock`），左下项目胶囊、右下 ＋ FAB 同一条底线。下面这条 09-03 的「自由画布降级」方案已被镜头带取代，只留作历史。
- **降级 · 画布（09-03 旧方案，已取代）**（owner 2026-09-03 拍板要做，参考 updream.cn 手机画布的结构，不借皮肤）：视口全屏可 pan/zoom；节点卡放大到 `calc(100vw - 2rem)` 宽、单指拖动；左侧一条竖排浮动工具栏（4 到 5 个图标：素材 / 新节点 / 历史 / 剪辑）；composer 是底部 vaul 抽屉，收起只露一行输入、拉起露出模式 chip + 媒体类型 + 模型/参数；小地图缩到左下角可折叠；撤销/重做/全屏/预览压成底部一条 44px 工具条；助手 dock 改为全屏 Sheet；节点详情改为底部抽屉。连线用"点端口 → 点目标端口"两步点击，不用拖拽。
- **降级 · LoRA**（owner 2026-09-03 拍板）：模型库、训练进度、用已训模型生成三条路径完整；**训练创建流程不做**，入口在手机上渲染"请在桌面创建训练"提示。

---

## 7. 状态配方

- **空态**：一句说明 + 一个可点动作（起手势）；⛔ 示例按钮（工作台起手屏不算空态，见下面「起手屏」）；不留白板。长相只有一种 —— `src/components/ui/empty-state.tsx` 的柔影白卡（ui-spec.md §9「空状态」⑱）：图标格（40，`fill` 底）在左 → 15 加粗标题 → 一句话 → 黑色主钮，最多再跟一个白药丸。⛔ 不画插画、⛔ 虚线框 + 衬线标题。那句话回答「为什么是空的 / 接下来做什么」，⛔ 不写「暂无数据」。

**全站空态落点清单（2026-09-20 收口，进度表 33 ①）**——机器门 `src/test/empty-state.contract.test.ts` 守这张表：名册写死，长出第四类落点就红；每个落点都得给一句话 + 一个 `rounded-full` 主动作。

| 落点                          | 文件                                                                                                                                                                                           |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 画布空项目                    | `node/NodeCanvasEmptyGuide.tsx`（画布皮肤覆盖）                                                                                                                                                |
| 画廊为空                      | `GalleryGrid.tsx`                                                                                                                                                                              |
| 素材库空库                    | `features/assets/components/AssetStateBlocks.tsx`（整页与挑选弹框共用，弹框传 `variant="picker"`）                                                                                             |
| 角色卡为空                    | `cards/CharacterRoster.tsx`                                                                                                                                                                    |
| 画廊提示词为空                | `gallery/GalleryPromptList.tsx`                                                                                                                                                                |
| 设置页记忆为空                | `settings/SettingsAssistantSection.tsx`                                                                                                                                                        |
| LoRA 我的库 / 类型筛空        | `lora/LoraWorkbench.tsx` · `lora/library/LoraLibraryTypeStates.tsx`                                                                                                                            |
| LoRA 库收藏 / 自训 / 角色为空 | `lora/library/LoraFavoritesBrowse.tsx`（去 LoRA 库 / 去训练）                                                                                                                                  |
| LoRA 训练起手                 | `lora/training/EmptyState.tsx`                                                                                                                                                                 |
| 音色库没收藏                  | `voices/VoicesLibraryDesk.tsx`（没克隆时第一格就是「克隆音色」，不另画空态）                                                                                                                   |
| dev 展柜                      | `dev/ui-states/UiStateGallery.tsx`                                                                                                                                                             |
| 404                           | `NotFoundState.tsx`（图标角**不放**红点：404 不是出错；登录了回工作台、没登录回首页）。三处 `not-found.tsx` 共用：`[locale]`（整屏）· `(main)`（导航留着）· `(shell)/studio`（外壳和对话留着） |
| 路由段出错                    | `RouteErrorState.tsx`（各 `error.tsx` 共用；库与我的主页经 `LibraryRouteErrorState.tsx` 画在叠层里）· `studio-shared/chrome/StudioErrorBoundary.tsx` · 根布局也坏了：`app/global-error.tsx`    |
| 整页加载失败                  | `PageLoadError.tsx`（画廊、素材库、LoRA 库三格、酒馆卡库、角色、音色库与各挑选框共用，owner 2026-10-08 加载中）                                                                                |

**故意不收进原语的几处**（理由写在契约测试的 `EXCEPTIONS` 头注里，改代码前先读）：

- **素材库「空文件夹」随进度表 19**（`AssetEmptyFolder`）——文案与出口依赖 19 那一整套，⛔ 现在不提前收，收了还得再改一遍。
- **起手屏不是空态**：台的起手屏（11-18 起共用 `studio-shared/chrome/StudioStarterState`，手机桌面同一个）= 标题（ui-spec §4 `head`，桌面位置不变）+ 一行「这个台能做什么」+ 2–3 颗例子白药丸（`Button secondary sm`）——点例子只把那段字填进这个台的输入，⛔ 直接生成、⛔ 抢焦点；有结果就不再渲染。图像 / 标签 / 视频经 `StudioEmptyState`，配音、LoRA（手机直接挂，桌面经 `LoraResultStage`，同一份 props，11-18）；3D 吃图不吃字，⛔ 文字例子，换成「上传 · 从素材选 · 打开已有 3D」三颗入口。例子药丸手机上要放得下：每条 ≤ 约 28 个字符。⛔ 示例大卡、⛔「继续创作」最近作品、⛔「查看操作教程」与首访自动弹的教程。对话的起手（`StudioOperatorEmptyState`）同样只有一句话（u-audit-message 已去起手药丸）。D7b ③ 的原话是「一句话就是一句话，不再是标题 + 说明两段」。
- **搜索无结果不是空态**：它回答「你的筛选太窄」，出口只有清除搜索 / 清除筛选，套空态配方会硬造一个不该有的主动作。库整页与挑选框统一用 `library-kit` 的 `LibraryNoResults`（「没找到「x」」/「没有符合筛选的」+ 清除搜索 · 清除筛选，LoRA 另带「放宽一项」）；素材整页保留 `AssetEmptySearch`（回显全部生效筛选）。
- **LoRA 稀疏引导卡**本页有 1–5 条内容，是结果流尾部的引导行。
- **加载**：`loading.md`。行内 `Spinner md`，区块 `lg` + 一行文案，列表用与内容同尺寸的 `Skeleton`（**静止**，⛔ 呼吸）。页面 / 列表 / 面板 / 查看器怎么等、怎么到、等太久与失败怎么说，见 §7.2。
- **错误**：整块出错（路由段、区块、整页加载失败）与 404 用**空态同一个模板**（`EmptyState tone="error"`）：⛔ 整块变红，只在图标格右上角放一颗红点；「重试」是黑丸，按下键里转圈、字换成「重试中」（owner 2026-10-08 加载中），救回来的内容由糊变清（`useErrorRecoveryReveal`）。缺 API key 走 `QuickSetupDialog`，不禁用 UI。
- **不支持的能力不渲染**，不做禁用占位。
- **成功**：点按钮得到的结果写在键上；后台跑完的才弹底部黑条（§7.1）；改变布局的结果就地出现（第 4 节进入动画）。

### 7.1 提示与弹窗（owner 2026-10-08 定稿，原型 `NzjiqK3k2DuKDji7wQdeBL`）

| 场合                                                         | 做法                                                                                                                                                                                                                                | 实现                                                                                                                                                                 |
| ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 点按钮得到结果（下载 / 保存 / 上传）                         | 键自己拉长、变黑写结果（「✓ 已开始下载」「上传中 2/3」→「✓ 已上传 3 张」），约 1.6 秒缩回；宽度走 `SPRING.slot`，字由糊变清换进来                                                                                                   | `components/ui/feedback-button.tsx` 的 `FeedbackButton` + `useButtonFeedback`（`progress` 档不自己缩回）。上传：素材页上传键（`useAssetUploadQueue.batchProgress`）  |
| 复制                                                         | 只放复制图标，点了换成勾 1.5 秒变回（ui-spec.md §9「复制」㉑）                                                                                                                                                                      | `components/ui/copy-button.tsx` 的 `CopyButton`（`COPIED_ACK_MS`）；剪贴板被拒时退回可全选的文本框                                                                   |
| 后台跑完的（出图完成 / 失败、上传完成）                      | 底部正中黑色小条，最多叠 3 条：新的在前，旧的往上推、缩小、变淡；每条最多一个动作（查看 / 撤销 / 重试）；失败用红点代替对勾，⛔ 整条变红                                                                                            | sonner（`components/ui/sonner.tsx`，皮肤在 `src/styles/toast.css` `.toast-bar`，不分层）。业务代码照旧 `toast.success / toast.error`                                 |
| 黑条与底部输入框                                             | 黑条浮在工作台输入框卡 / 手机固定输入条 / 画布底栏之上 12px                                                                                                                                                                         | `hooks/use-toast-lift.ts` 改写 `--toast-offset-bottom`；六个台的输入框都挂着它，新的贴底输入框也要挂                                                                 |
| 删东西（删图、删对话、删一条记忆、删密钥、删项目、注销账号） | 一律居中小弹窗（ui-spec.md §9「删除确认」㉒，2026-10-25 替掉键上两步「确认删除」）：标题「删除这 2 张？」+ 一句后果 + 取消 / 红色删除，宽 340，从按下的那颗键长到正中；注销账号要先输登录邮箱。能撤销的删完照旧在底部黑条给「撤销」 | `ConfirmDialog`（`confirmPhrase`）/ `AlertDialog`；撤销 = `lib/undoable-action.ts` 延后 5 秒落库（注销账号在设置 › 账号，2026-12-23 起；规则见 `pages/settings.md`） |
| 空态 / 出错 / 404                                            | 同一个模板：柔影白卡 · 40px 图标格在左 · 15 加粗标题 · 一句话 · 黑色主钮；出错只在图标角放红点                                                                                                                                      | `EmptyState`（`tone="error"`）                                                                                                                                       |

动效：只用 `SPRING` 预设（最多一丝过冲）、换内容时短暂一糊、⛔ 发光 / 渐变；颜色只走脊柱（黑条 = `--primary` 底 `--primary-foreground` 字，危险 = `--destructive`）。黑条上的红点用 `--danger-on-primary`（两档各自一个值，保证对黑条底的非文本对比 ≥ 3:1）。

### 7.2 加载中（owner 2026-10-08 定稿，原型 `ThV7ucUtgNZS4zbGry9XPh`）

| 场合               | 做法                                                                                                   |
| ------------------ | ------------------------------------------------------------------------------------------------------ |
| 页面打开、数据没到 | 静止的灰块（⛔ 呼吸），形状 = 真内容；瀑布流按已知的真实比例占位                                       |
| 数据到了           | 每张图在自己格里由糊变清（14px + 透明 → 清楚，0.5 秒，左上往右下错开 70ms）；文字行同样糊一下变清      |
| 往下滚             | 离底部一屏就接一排灰块并开始拿；拿完最底写「没有更多了」                                               |
| 等超过 6 秒        | 底部黑条「网有点慢，还在加载」（§7.1 那条），数据到了自己收掉                                          |
| 失败               | 整页 → 统一出错模板（红点 + 「重试」→ 转圈「重试中」）；滚动那一批 → 灰块底下一句「这批没拿到 · 重试」 |
| 列表和面板         | 设置 key 列表 / 助手历史会话 / 模型选择器：灰条占位，到了短暂一糊变清                                  |
| 按钮里             | 照 §7.1（转圈 +「保存中」→「✓ 已保存」）；有真进度的写「上传中 3/12」；转圈三档不变                    |
| 看大图             | 先显列表里那张小图（糊），原图到了变清，⛔ 转圈；原图没拿到 →「先给你看小图 · 重试」                   |
| 生成中             | 「边即进度」照旧（`loading.md`），不归这一节                                                           |

reduced-motion 下不糊、不错开，直接出现。实现与落点见 `loading.md`「页面 / 列表加载」；共享原语只有 `components/ui/load-reveal.tsx`，⛔ 页面里各抄一份 `loading → fading → shown`。

### 7.3 登录注册（owner 2026-12-24 定稿「她来开门」，小样 `33J5u2f5RyZWhbSHxjZ2JW` · `29hspfGdZjZ4CuBtUHVmSc`）

首页点「登录」不弹窗、不换页：首页自己的窗口关上一扇门，门板上就是登录，返回就是拉开；`/sign-in` `/sign-up` 是同一扇门。她站在左下（手机趴在门上沿）问「是哪位？」。上次用的那一种是唯一的黑键；验证码六格填满自己提交，不对就一行红字、清空、门推一下没推开；60 秒后可重发；登录成功门拉开、她说「请进」。⛔ 密码。施工与 Clerk 后台设置见 [`pages/auth.md`](pages/auth.md)。

### 7.4 补动效（owner 2026-10-08 动效样片 `2jv32LhznXpQ5so1nDRBeM`）

只用 `SPRING` 预设 / CSS `--spring-*` 那三档（最多一丝过冲）；同一时刻只有一样在动；颜色只走脊柱（⛔ 发光 / 渐变）；`prefers-reduced-motion` 下全部退成直接到位。

| 样片 | 场合                 | 做法                                                                                                                                                     | 实现                                                                                                           |
| ---- | -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| AB   | 画布拖线             | 线头平时死跟指针；进了合法卡 `SPRING.slot` 吸到那张卡的入口，离开同一根弹簧追回指针；合法卡的 2px 黑环用 `--spring-slot` 长出来（原来那圈 8px 淡晕撤掉） | `CanvasV4` 的 `CanvasConnectionLineV4` · `canvas.css .node-card-glow`                                          |
| V    | 「做同款」落进输入框 | 提示词糊 → 清，模型 / 规格 chip 从上方一颗颗落下（错开 120ms），最后一颗落定卡顶一下                                                                     | `lib/studio-workbench-motion.ts` 的 `landRecipeInComposer`（chip 挂 `data-studio-recipe-chip`）· `RECIPE_LAND` |
| M    | 规格 chip 换比例     | chip 上那颗比例框用 `SPRING.slot` 拉成新形状，比例字照旧糊一下换掉                                                                                       | `StudioMorphRatioGlyph`（`tool-surface.tsx`）                                                                  |
| H    | 收藏                 | 书签先缩到 0.78 再弹回 + 涂满（ui-spec.md §9「收藏」⑳，2026-10-25 心换书签）；卡片、素材瓦片、两个查看器同一颗                                           | `components/ui/favorite-bookmark.tsx`                                                                          |
| P    | 拖着排序             | 其余项用弹簧让位、落下滑到新位：dnd-kit 走 `useSpringSortableTransition`（`SORTABLE_SPRING`），原生拖放列表走 `useSpringReorder`（FLIP）                 | 素材页文件夹 · LoRA 训练图 · LoRA 装配栏                                                                       |
| R    | 悬停作品卡 / 素材格  | 卡抬起 4px + 浮层投影（`spring-slot`），左下信息条从下面滑上来                                                                                           | `ImageCard` · `AssetTile`                                                                                      |
| T    | 拖图进输入框         | 接住图的区域先填实，再整块缩成 28px 缩略图、`spring-expand` 飞到参考图 / 素材排末尾                                                                      | `lib/fly-to-composer.ts` 的 `flyDropIntoRow`（排上挂 `data-studio-drop-row`）· `DROP_FLY`                      |
| W    | 放大 / 修图结果      | 前后对比：分隔线左右拖，拖过两端被拉出去一点、变细，松手弹回（与参数滑块同一根橡皮筋 `RUBBER_BAND`）；←/→/Home/End 可键盘                                | `components/ui/image-compare.tsx` · 编辑舞台有上一步时显示                                                     |
| Z    | 点进工作台输入框     | 框先长高（`spring-slot`），长完模型 / 规格 chip 从框里浮上来                                                                                             | `floatComposerChips` · `FOCUS_FLOAT`                                                                           |
| AE   | LoRA 训练进度        | 进度条拆 10 格一格格填（一格 = 10%，⛔ 编步数），百分比逐位滚；训练完整条收拢后顶出一颗 ✓，卡多留 1.2 秒再换完成仪式卡                                   | `TrainingStatusCard` · `TRAINING_CELLS`                                                                        |
| AF   | 素材拖上画布         | 拿起：跟手影子放大到 1.06 + 浮层投影；落进画布：影子 `spring-expand` 展开成刚建好的那张卡再淡掉；没落进去：缩回淡掉。落卡照旧走 op 表                    | `features/canvas/hooks/node-media-drag-ghost.ts`（替掉 2026-09-12 的纯透明拖影）                               |

---

## 8. 完成定义 — 8 项，缺一不合

| #   | 项                                            | 怎么证明                                                    |
| --- | --------------------------------------------- | ----------------------------------------------------------- |
| 1   | lint + typecheck 绿                           | `npm run lint && npm run typecheck`                         |
| 2   | 颜色对比度过                                  | 对比度计算输出贴进报告（Claude Code 可用 `contrast-check`） |
| 3   | 移动端 e2e 过                                 | `npx playwright test e2e/mobile.spec.ts --project=mobile`   |
| 4   | 真机三张截图：桌面 1440 · 平板 820 · 手机 375 | 浏览器实跑截图（Claude Code 可用 `verify-real`）            |
| 5   | reduced-motion 目检：开启后无位移动画         | DevTools 渲染面板模拟，截一张                               |
| 6   | i18n en/ja/zh 三语同步，zh/ja 长文本不破版    | `src/messages/` diff + zh 截图                              |
| 7   | 需求卡状态矩阵每格实跑                        | 报告逐格勾                                                  |
| 8   | 需求卡交互动作表每行实跑，每行有可见反馈      | 报告逐行勾                                                  |

与 `checklists/ui.md` 同一份 8 项（2026-09-03 已替换旧 16 项 P0）；证据格式以 checklist 为准。

---

## 9. 机器挡住的漂移（待落地 eslint / grep 门）

- `src/app/*.css` 之外出现 `font-family` → 报错。
- 类名 `font-serif` → 报错（槽已废止）。
- 业务代码出现 Tailwind 调色板类（`-(amber|emerald|red|blue|...)-\d{2,3}`）→ 报错。
- `:root {` 出现在 `globals.css` 之外 → 报错（域 token 只写域根）。
- `src/**` import `lucide-react` → 报错（已落地：`eslint.config.mjs` 的 Phosphor 图标门，`@typescript-eslint/no-restricted-imports` 一条管整棵树）。
- `src/**` import `framer-motion` → 报错（已落地：动效库门 `ANIMATION_LIBRARY_FORBIDDEN_PATHS`，与图标门同一条规则）。app 内一律 `motion/react`。
- `src/**` import `gsap` → 报错，**只放行 `src/components/business/home-v4/**`**（已落地，同上）。两道门的「真的会红」由 `src/test/animation-library.contract.test.ts` 拿 fixture 源码喂同一份配置验证，⛔ 不靠读配置文件里有没有那几个字符串。
- 自画的空态 → 红（已落地：`src/test/empty-state.contract.test.ts` 的落点名册）。
- 应用内组件出现 `font-display` → 红（已落地：`src/test/typography.contract.test.ts`，展示槽应用内没有落点）。
- 第 1 条与第 4 条现在就可以用 `grep -rn` 当 PR 前门，eslint 规则化是独立任务。

## Last Verified

- 2026-12-23 · 注销账号入口（§7.1）：连数据一起删做好了，入口放在设置 › 账号；`ConfirmDialog` 的 `confirmPhrase` 改为照着输登录邮箱、不分大小写。

- 2026-10-24 · 暗色主题（素 | 暗房）：§2.1 由「应用只有浅色、`.dark` 只给媒体观看面」改为两档外观；`.dark` 整块换成暗房色板（原 Krea 暗档作废，画布修图台这类自己挂 `.dark` 的地方一起换）；画布 / LoRA / 配音间去掉浅色钉子、各给暗档；图上 chrome 收成 `bg-black/N text-white`（§2.4）；`ui/` 原语里 shadcn 自带的 `dark:` 变体按 token 写、暗房里正好生效，保留。

- 2026-10-09 · 提示与弹窗收尾（§7.1）：逐个过了剩下的成功 / 提示黑条。改到键上的 10 处：素材详情的复制链接 / 收藏 / 存为模板与查看器的收藏键（`useAssetDetailActions` 改为把结果交回调用方，查看器「⋯」菜单里的复制链接 / 存为模板因菜单会关、仍走黑条）、`ImageDetailModal` 置顶、助手头部分享、Civitai 令牌保存、音色训练「自动转写」、LoRA 作者描述复制、配方查看器与来源配方弹窗的复制键（多颗键共用一份结果、按 `copyTarget` 落到按下的那颗）。其余照旧留黑条：出图 / 修图 / 训练等后台结果，带「撤销」的，菜单项、弹窗或编辑态随结果关掉的，删掉后内容消失的，被闸挡住的提示与引导，以及上传（另有切片接）与批量删除撤销。

- 2026-10-08 · 补动效（§7.4，动效样片 AB / V / M / H / P / T / W / Z / AE / AF）：画布拖线线头吸附 + 合法卡黑环弹簧长出；做同款 chip 依次落下；规格 chip 比例框变形；收藏心收成 `FavoriteHeart` 一颗；排序让位换弹簧；拖图进输入框飞进参考图排；编辑舞台前后对比；输入框点进 chip 浮出；LoRA 训练格子进度 + ✓；素材拖上画布拿起放大、落下展开成卡。作品卡 / 素材格悬停（R）当时保持现在，2026-10-09 owner 看过对比页后改成 R。新常量全在 `constants/motion.ts`（`RECIPE_LAND` · `FOCUS_FLOAT` · `TRAINING_CELLS` · `SORTABLE_SPRING` · `SPRING_CSS_MS` · `DROP_FLY` · `RUBBER_BAND` · `MEDIA_DRAG_LIFT`）。

- 2026-10-08 · 加载中（§7.2，原型 `ThV7ucUtgNZS4zbGry9XPh`）：`Skeleton` 与全站骨架去掉 `animate-pulse` / `animate-skeleton-breathe`（后者连 keyframe 一起删）；新原语 `load-reveal`（`useMediaReveal` / `LoadReveal` / `ArrivalReveal`）收编画廊卡、素材瓦片、LoRA 封面、`OptimizedImage` 四份各自的「由糊变清」；`FeedTail`（一屏前预取 + 灰块尾巴 + 「这批没拿到 · 重试」+「没有更多了」）画廊与素材库共用；`PageLoadError` 收编画廊 / 素材库整页失败；`useSlowLoadingNotice` 6 秒黑条；查看器先小图后原图；重试键转圈时写「重试中」。

- 2026-10-08 · 设置页换皮加动效（原型 `Scp29Uk4yzuMG2foDn6y76`，落点见 `pages/settings.md` §8）：`QuickSetupDialog` 加入「从按下的那一点长出来」（`lib/grow-from-pointer.ts` 与 `AlertDialog` 共用），保存键「检查中 → ✓ 已保存」写在键上；`SelectContent` 新增 `spring` 档；新原语 `CountUp`；助手记忆删一条改走 `ConfirmDeleteButton` + 撤销黑条、全部清空改正中弹窗（§7.1 表的用法不变）。

- 2026-10-09 · 提示与弹窗收尾（§7.1）：素材页上传键「上传中 2/3 → ✓ 已上传 3 张」走 `FeedbackButton`（`progress` → `done`）；素材多选删除走 `runUndoableAction`（「已删除 N 张 · 撤销」）。注销账号入口做过但没上线：owner 2026-10-09 定等连作品 / 文件 / key 一起删的管线做好再放出（现有 Clerk `user.deleted` webhook 只软删）。

- 2026-10-08 · 提示与弹窗（§7.1）：sonner 换成底部正中黑条（最多 3 条、红点失败、`useToastLift` 让开底部输入框）；`FeedbackButton` / `ConfirmDeleteButton` 落地，画廊与素材查看器的下载 / 复制、`CopyPromptButton`、`ImageDetailModal`、素材详情的删除改走键上结果；素材删除可撤销（延后落库）；`AlertDialog` 从按下的那一点长出来、`ConfirmDialog` 支持 `confirmPhrase`；四个 `error.tsx`、`not-found.tsx`、`StudioErrorBoundary`、素材页整页加载失败收进空态模板（落点名册见 §7 表）。

- 2026-09-20 · 动效语法合一（进度表 33 ②）：`src/` 里 `framer-motion` = 0（迁移先于本次完成，本次补的是门），eslint `ANIMATION_LIBRARY_FORBIDDEN_PATHS` 锁死 `framer-motion` 与 `gsap`（后者只放行首页域）；三处硬编时长（0.18 / 0.26 / 0.42s）按**角色**归到 `DURATION.base` / `.slow`，两条裸过冲曲线收进 `EASE_POP` / `EASE_POP_STRONG`。

- 2026-09-20 · 空态收口（进度表 33 ①）：全站空态收进 `EmptyState` 原语，落点清单见 §7，`empty-state.contract.test.ts` 守名册与「一句话 + 黑丸动作」；展示槽应用内落点数 = 1（空态原语自己那一行，首页 hero 与 legal 走各自域 CSS 的 `--font-stack-display`），由 `typography.contract.test.ts` 守。

- 2026-09-20 · 皮肤脊柱（进度表 32）五片：① 模态色只留 prompts 域，站外 12 处调色板强调色改 `--primary` / 去色；② `font-mono` 131 → 101，判据写进 §1，`src/test/typography.contract.test.ts` 守标题；③ 字号档收成 §1 一张表，删 `--text-nav` / `--text-tab` 两个 11px 重名档，61 处 arbitrary 换档名；④ 画廊 / 素材库推到 `--surface-workbench` 灰底 + `bg-card` 白卡；⑤ 风险浅底 64 处统一 `bg-status-risk-surface` + `text-status-risk`，对比度见 §2.4。

- 2026-09-17 · 图标基座换 Phosphor：`src/**` 全部改走 `@/components/icons`，`lucide-react` 已从 `package.json` 卸载，eslint 门覆盖整棵 `src/**`。
- 2026-09-03 · 新增 `--status-warning` / `-surface`（浅暗两档），28 个文件 170 处 amber/emerald 调色板类收口为 status token，43 处 `dark:` 变体删除。
- 2026-09-03 · 颜色脊柱落地：`--surface-sunken` 入脊柱并接管壳底；首页 `--paper/--panel/--line` 与 LoRA 表面/文本/主色 token 全部 alias 脊柱（LoRA 的 `--destructive` 琥珀覆盖一并删除）；cards 页与 assets loading 去 `.dark`；`--muted-foreground` 55.6%→52%。对比度见 globals.css 注释。
- 2026-09-03 · 展示槽收窄到首页 hero / legal / 空态三处，应用内 h1 退回正文槽（owner 看过画廊 375 截图后定）。
- 2026-09-03 · owner 拍板展示槽 A、`--surface-sunken`、cards/assets 改浅色；移动端等级：画布与 LoRA 走「降级」（画布结构参考 updream.cn 手机画布；LoRA 不做训练创建），arena 待删不做（2026-09-17 已整删）。
- 2026-09-03 · 首版。字体 9 家族/三槽、五种浅底、`.dark` 孤岛、`font-serif` 86 处、zh/ja 正文丢 Geist 均为当日 `src/i18n/fonts.ts` · `globals.css` · `home-v4.css` · `canvas.css` · `lora.css` 核验。本文只定默认，落地 `src/` 另起任务。

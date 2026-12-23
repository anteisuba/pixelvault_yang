# Gallery 域 — 公开展示层（现状事实）

> 职责：公开作品 feed + 详情页，只展示用户**主动公开**的作品。**不负责**：私有素材管理、项目文件夹、provider 执行、credit/quota、社交扩张主线。

## 路由面

- `/gallery` 公开 feed（locale 前缀，`revalidate = 60`）；`/gallery/[id]` 公开详情——只解析已公开的 generation，未公开或不存在 → `notFound()`。
- 两者都是**公开路由**（middleware 白名单，见 `../backend.md` 认证节）。

## 数据路径（页面不碰 Prisma）

- feed：`GallerySearchSchema` 校验 searchParams → `getPublicGenerationPage`（generation.service）SSR 首页 → `GalleryFeed` 接管。
- 详情：`getPublicGenerationById` **slim 查询**（跳过重 JSON 列）；`isPromptPublic=false` 时 **redact prompt/negativePrompt**（隐私红线，不能破坏）。
- 媒体经 `getGenerationPreviewUrl` 渲染（R2 事实源，provider URL 不做展示源）。
- **公开闸（2026-10-06，owner 定只做提示词检查）**：`toggleGenerationVisibility` / `setGenerationVisibility` / `batchUpdateVisibility` 是仅有的三处能把 `isPublic` 置真的写入，都先过 `getPublishBlockedErrorCode`。2026-11-11 起画廊全年龄：正向提示词（含 NovelAI 分角色提示词 `recipe.advancedParams.novelAiLayout.characters[].prompt`）里有露骨词就拒，未成年词与性暗示词同时出现也拒（单条 422 `CONTENT_NOT_PUBLISHABLE`，批量跳过并回 `blockedIds`）；`large breasts` / `cleavage` 这类性暗示词单独不拦。成人内容照常生成、留在素材库，只是不能公开。画廊、创作者主页、sitemap、OG、首页作品墙只读 `isPublic`，所以拦住写入即可。词表与边界见 `src/constants/content-safety.ts`。⚠ 只看提示词，按图片判断的审核 owner 11-11 定为先不加。存量用 `scripts/audit-public-content.ts`（只读）盘点。10-06 上线当天两件命中的存量作品已手动下架。

## 组件分工

| 组件                | 职责                                                                                          |
| ------------------- | --------------------------------------------------------------------------------------------- |
| `GalleryFeed`       | filter 状态接线 · URL query 替换 · 加载/错误 · 无限滚动（哨兵）· 空态回 Studio                |
| `GalleryHeader`     | 一条顶栏：类型 / 模型 / 时间 / 排序分面（复用素材页分面弹层）· 搜索 · 我赞过的；下滚收线      |
| `GalleryGrid`       | 瀑布流分批渐进渲染 · 近视口预量图 · 键盘空间导航 · 空态                                       |
| `GalleryPromptList` | 「提示词」看法：提示词大卡 + 角上小图 · 复制 · 点开同一个查看器                               |
| `ImageCard`         | 单卡：媒体 + 悬停的作者小签与 ♥ · 下载；点开交给查看器（平板 768–1023 开 `ImageDetailModal`） |
| `GalleryViewer`     | 就地查看器：大图 + 缩略轨 + 作者与配方栏（与素材页共用查看器外壳）                            |

filter 维度：search / model / sort / outputType / timeRange / liked / published / projectId / view。

**两种看法（2026-10-23 落地，owner 10-22 定）**：顶栏最左一颗「图片 / 提示词」分段（`?view=prompts`，地址可分享）。「提示词」= 同一批公开作品，服务端只给 `isPromptPublic=true` 的（`GalleryQueryOptions.promptPublic`），排成提示词大卡、图缩成角上一块；点卡开同一个就地查看器（平板只读 + 复制）。两种看法都是公开的。**一段提示词一张卡**（owner 10-23）：按提示词文字一字不差归组（不分作者，`getPromptGroupSlice` 用 `groupBy`，翻页游标是组序号），卡面取组里最新一件，角上标件数（`promptWorkCount`）；这一看法不数 `total`。点开后查看器**只翻这段提示词的公开作品**（`/api/images?samePromptAs=<id>`，`useSamePromptWorks`，一次取 50），⛔ 翻到列表里别的提示词的图；只有一件时没有缩略条和左右箭头。

## 已拍板方向（2026-07-19；共享提示词并入画廊已于 2026-10-23 落地）

- Gallery 成为**公开作品与公开配方的唯一发现入口**；不再由 Prompts 维护第二套共享 feed。
- 公开单位仍是 Generation/作品或图集，不是脱离作品的 Prompt 卡。配方是作品的可展开、可比较、可复用层。
- 仅在 `isPublic=true` 且对应内容得到公开授权时展示；继续允许“作品公开、Prompt/配方保密”。
- 可公开配方目标包含 Prompt、Negative Prompt、模型、允许公开的生成参数、seed、LoRA 依赖与来源；必须通过专用 public projection 清洗，禁止直接返回完整 `snapshot` / `recipeSnapshot` / 私有引用。
- Gallery 负责浏览、搜索、比较和“使用这套配方”；执行后保存到用户自己的 Prompts 工作区，私有编辑/版本管理仍不属于 Gallery。
- 旧 MeiGen 造型、展厅/画册跨页/藏书票隐喻随视觉规则重建废止；route-backed 详情只作为可分享 URL 与交互连续性的候选行为重新评估。

## 卡片、顶栏与详情 — 卡片与详情 A（owner 2026-09-29）

设计载体：设计画布「画廊 · 卡片与详情 · 三个方向（照素材页 A）」A 列 +「A / B 点开 = 就地查看器」+「作者没公开提示词」+ 动效表。与素材页 A 同一套皮、同一种查看器（`../pages/assets.md` §3「详情」）。

**顶栏收成一条**（与素材页同一颗）：「画廊 N」+ 类型 / 模型 / 时间 / 最新四个下拉（素材页的分面下拉，画廊没有「状态」那一格；模型选项来自模型目录）+ 搜索框 + 「我赞过的」。替掉原来的大标题、「已显示 20 / 26」胶囊、三组分段与高级筛选面板。

- 吸顶：桌面与平板（10-09 起平板也是桌面壳）贴页顶 12；手机同样吸顶（手机稿 v10，2026-10-15 起，推翻「三行不吸」）。吸住的是外面一层方角页底色，头顶的缝与圆角外面都盖住，滚过去的图不从缝里露出来。

**卡片**（排法见下「换皮与动效」：瀑布流 2–6 列）：

- 皮照 LoRA 库：`rounded-xl`、没有描边与首张的高亮框；一上来就占位、铺中性浅灰，真图解码好后 200 由糊变清（服务端渲染出来就看得见，⛔ 再等水合才淡入）。
- 静态卡面只有媒体本体与贴在媒体上的角标（参考图 · 图层拆分 · 视频播放圆点与时长）。
- 悬停 / 键盘进到这一格：卡抬起 4px + 投影（`spring-slot`，动效样片 R，2026-10-08；减少动态效果下只留投影）；左下作者小签从下面滑上来（同一根弹簧）（头像 + 名字，点它去主页）；右上白底 ♥（带数）· 下载。⛔ 底部那条压着提示词、模型与按钮的大黑条 —— 提示词、复制、进 Studio 全部挪进查看器。
- 触屏：悬停那一层不渲染，点图进详情。

**详情 = 就地查看器**（桌面 ≥1024；平板沿用 `ImageDetailModal`，owner 09-29 —— 平板 820 宽时右栏 340 把舞台挤到约 290 宽；手机 <768 是同一个查看器的整屏形态 `PhoneViewer`，与素材页、我的主页共用，owner 2026-10-14）：

- 从点的那一格长出来，居中浮在 `scrim` 遮罩上（ui-spec §9「查看器」，2026-10-25）；点遮罩或 Esc 关，缩回当前那一张、焦点回到它、滚动位置不变；开着时页面不跟着滚。
- 左：舞台上的大图（视频可播、音频是播放器），`‹ ›` / `←` `→` / 缩略轨在当前已加载的**图片**之间翻，首尾停住。
- 右栏 340：作者行当标题（头像 · 名字 · @handle，点它去主页）→ 做同款（原「在 Studio 使用」，带着提示词进对应工作台）· ♥ N · 分享（复制 `/gallery/<id>`）· 下载 · ⋯（存为提示词模板 · 打开原图）→ 提示词折 6 行 + 复制 → 负面 · 模型 · 尺寸 · 发布于 → 参考图 · 图层。
- **作者没公开提示词**（`isPromptPublic=false`，服务端已 redact）：提示词位置锁一行「作者没有公开这张的提示词」，做同款、复制提示词、负面、存为模板一起收起。
- `/gallery/<id>` 整页（可分享地址，`SharedWork`）：右栏和查看器同一套（作者 · 做同款 · 收藏 · 分享 · 下载 · ⋯ → 提示词 → 模型 / 尺寸 / 发布于 → 参考图）；音频、3D 都能直接放；没登录也能下载。

动效表（时长只取 120 / 200 / 240 / 320）：首屏占位静止浅灰 → 图到了 500 由糊变清（14px，左上往右下错开 70，2026-10-08 加载中）；悬停投影与小签 120；点 ♥ 数字跳一下 240；复制键换字「已复制」1.2 秒；下拉从键长出来 0.72 → 1；换筛选旧结果变淡留着、新结果 200 淡入；查看器开 320（0.3 → 1）· 关 240 缩回当前那一张 · 翻张 200；减少动态效果下位移缩放一律换 120 淡入淡出。

## 换皮与动效（owner 2026-10-08 定稿原型 https://claude.ai/artifact/4XbUNDDsH6kKdRHPaR2JoH）

与素材页 §4.6（`../pages/assets.md`）同一套皮与动效；颜色只用现有白底 / 中性灰 / 黑字，动效只取现有弹簧档（`SPRING` / `LIQUID_SPRING` / `--spring-*`）。

| 位置             | 怎么动 / 长什么样                                                                                                                                                                                                                                                                                                                                                                                                                                | 落在                                            |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------- |
| 排法             | ⛔ 左侧文件夹栏（原型里有，画廊本来就没有）；整宽瀑布流，按视口取 2 / 3 / 4 / 5 / 6 列（0 · 768 · 1024 · 1536 · 1920，`desk` / `3xl` 断点在 `@theme`），缝 8                                                                                                                                                                                                                                                                                     | `features/gallery/constants.ts` · `GalleryGrid` |
| 加载             | 打开先摆静止灰块（顶栏一条 + 瀑布流，`gallery/loading.tsx` · `GallerySkeleton`），图到了在自己格里由糊变清、左上往右下错开；换筛选没缓存时同样摆灰块（⛔ 先闪空态）。无限滚动：离底部一屏就开始拿（`useGallery` 的哨兵），末尾接一排灰块；翻页失败灰块下一句「这批没拿到 · 重试」，⛔ 自动重试；拿完一行「没有更多了」。整页失败走 `PageLoadError`；等过 6 秒底部黑条「网有点慢，还在加载」。⛔「加载更多」键（`loading.md`「页面 / 列表加载」） | `GalleryFeed` · `FeedTail`                      |
| 顶栏             | 只留类型 / 模型 / 时间 / 排序四个分面（素材页分面弹层：一行一项、选中灰块 + 勾、从键长出来）+ 搜索 + 「我赞过的」；「画廊 N」标题只给读屏；与图之间 12                                                                                                                                                                                                                                                                                           | `GalleryHeader`                                 |
| 顶栏收放         | 往下滚收成 6px 灰线、往上滚 / 指针移上去 / 键盘进到里面就展开；查看器开着时一直展开。只动 `clip-path`（`SPRING.slot`），⛔ 改文档流高度（瀑布流会整片跳）；手机同样收放，触屏没有悬停 = 点那条线展开                                                                                                                                                                                                                                             | `GalleryHeader`                                 |
| 搜索框           | 聚焦时变宽（`ease-spring-slot`）；服务端只按**公开提示词**搜                                                                                                                                                                                                                                                                                                                                                                                     | `GalleryHeader`                                 |
| 卡片悬停         | 不变：左下作者小签、右上 ♥ 带数 · 下载；数字变了只滚变了的那几位（`RollingNumber`），心先缩到 0.78 再弹回                                                                                                                                                                                                                                                                                                                                        | `ImageCardActions`                              |
| 查看器           | 与素材页同一个 `InPlaceViewer`（邻居露边、滑动翻图、缩略轨黑框滑过去）；右栏头 = 作者行；做同款 · ♥ N（滚数）· 分享 · 下载 · ⋯；分享 / 复制提示词复制后原地变黑底对勾；大图先显列表小图（糊），原图到了变清，⛔ 转圈，原图没拿到写「先给你看小图 · 重试」（`ViewerMedia`）                                                                                                                                                                       | `GalleryViewer`                                 |
| 作者没公开提示词 | 提示词位置锁一行，做同款 · 负面 · 复制提示词 · 存为模板一起收起（服务端已 redact）                                                                                                                                                                                                                                                                                                                                                               | `GalleryViewer`                                 |

**数据缺口（这轮按现有数据做，⛔ 加 schema / 后端）**：搜索只按公开提示词（`getPublicGenerationPage` 的 `search` 只查 `prompt`），原型里的「搜作者 / 模型」没有接口，模型走分面；@handle 用的是 `creator.username`（没有单独的 handle 字段）；「作者藏了提示词」用 `isPromptPublic`。

## Source of Truth

`src/app/[locale]/(main)/gallery/**` · `src/services/generation.service.ts`（getPublicGenerationPage / getPublicGenerationById）· `GalleryFeed/GalleryGrid/ImageCard` 组件族；历史详版 `git show cddc4384:docs/domains/gallery.md`。

## 移动端等级（owner 2026-09-03 拍板，配方见 `../ui-defaults.md §6`）

- **完整**。公开 feed 与详情页手机是首要场景。
- 375px：feed 2 列，`gap-2`；顶栏的下拉一行放不下就换行；点开是整屏看图（左右滑翻张、往下拉关上；作者 · 做同款 · ♥ · 分享 · 下载露在底部，往上推看配方）；视频详情播放器控件命中区 44px。
- 验收：375 图能完成「浏览 → 打开详情 → 返回保持滚动位置」主路径。

## Last Verified

- 2026-10-08 · 加载中：灰块静止、图由糊变清错开、一屏前预取 + 灰块尾巴 +「这批没拿到 · 重试」+「没有更多了」、整页失败模板、6 秒慢网黑条、查看器先小图后原图（`loading.md`）。单测见 `GalleryFeed.test`；未做浏览器实测。
- 2026-10-08 · 换皮与动效施工：2–6 列 8 缝瀑布流、无限滚动、顶栏只留分面 / 搜索 / 我赞过的并下滚收线、搜索聚焦变宽、♥ 数字滚与心弹、查看器分享 / 复制原地变黑对勾。tsc、eslint、相关 vitest 通过；云端没有登录态，未做浏览器实测。
- 2026-09-29 · 查看器位置：顶栏以前被外壳的 `overflow-x-hidden` 废了吸顶，往下滚再点开，查看器按滚走的顶栏定位、整块被推出屏幕上方（owner 实拍「图片又溢出了」「视频打不开」）；外壳改 `overflow-x-clip` 后顶栏吸住。无头 Chrome 1470 / 820 / 375 验：滚 1500 后顶栏 top 12（820 吸在 56）、查看器 80–784、视频可加载可播；平板 / 手机改走全屏详情（owner 09-29）。
- 2026-09-29 · 卡片与详情 A（owner 选定）：顶栏收成一条、卡片换 LoRA 皮（悬停只剩作者小签 + ♥ · 下载，底部大黑条拿掉）、桌面 / 平板点开是就地查看器；09-20 进度表 34 的卡面三态被本节取代。
- 2026-09-20 · 新增「卡片信息层级」节（进度表 34 画廊卡减负：静态只剩媒体 + 时长，作者 / 操作 hover 再出，触屏走详情弹窗）。
  2026-09-03 · 新增「移动端等级」节（owner 拍板，配方见 ui-defaults.md §6）。
  2026-07-19 · 当前代码仍是公开 Generation feed/详情；owner 已拍板公共配方发现从 Prompts 合并到 Gallery，尚未实施。Prompt redaction 与公开路由边界仍是安全红线。

## 图层拆分结果面（2026-09-18，进度表 62）

- Seedream 5.0 Pro（火山 / BytePlus）开 `layer_decomposition` 的产物：结果卡右上角「底图 + N 图层」角标（`ImageCardMedia`，左上仍是参考图角标）；详情弹窗侧栏 `GenerationLayerStrip` 逐层列出 name / description，各自可下载，缩略图放在 `.studio-alpha-checkerboard` 棋盘格底上。
- 数据：底图 = `Generation` 本身；图层 = `GenerationLayer`（`zIndex` · `boundingBox` 0–1000 归一化整数 `[left, top, right, bottom]`），`LIST_GENERATION_SELECT` 带 `layers`。只做「能看、能下载 / 存素材」，不做图层编辑或叠放预览。

# CLAUDE.md — ANTEI

Personal AI Gallery — multi-model AI 生成（图/视频/音频/3D）+ 永久归档。

**Stack**: Next.js 16 (App Router + Turbopack) · TypeScript · Clerk · Prisma 7 + PostgreSQL (Neon) · Cloudflare R2 · next-intl (en/ja/zh)
**AI Providers**: 多 adapter 架构——**名册与个数一律以 `src/services/providers/registry.ts` 的 `PROVIDER_ADAPTERS` 为准**，接入契约与逐 provider 现状见 `docs/references/providers.md`

任务授权与流程以 `AGENTS.md` 和 `docs/WORKFLOW.md` 为准；本文件补充代码约束和目录入口，客户端专属工具说明只适用于该客户端。

**语言**：对话默认用中文回复（代码标识符、文件路径、专有名词保留英文）。

## 任务入口（必读）

**进度与下一步看施工单 artifact（[链接](https://claude.ai/artifact/26GyGzhHfYtBR4S8NVZBU7)，唯一来源，owner 2026-10-29 定）**；owner 的工作规矩在 AGENTS.md「owner 工作规矩」，待做模块的设计稿在 `docs/design/`。按 [WORKFLOW](docs/WORKFLOW.md) 选择最小 scene/业务域阅读集与验证。问题先从已有上下文和代码回答，缺少实质决策时才问 owner。代码修改前读 `docs/forbidden.md` 的相关节。

## 完成定义（检查命令）

改了 `src/`、`prisma/` 或配置，结束前必须通过：

- 定向（默认）：对改动文件跑 `npx eslint <files>` · `npx vitest run --project node --project dom --changed origin/main --passWithNoTests`；改了类型、接口签名或跨模块调用时加跑 `npx tsc --noEmit`（全量约 4–5 分钟）
- 全量（共享 / 高风险改动、发布前）：`npm run preflight`（= typecheck + lint + test:run）
- `int` 项目本机跑不了（PGlite 起手即断），只在 CI 的 Integration Tests job 跑；本机报它失败不算回归
- Stop hook（`.claude/hooks/stop-check.mjs`）会在结束前自动跑 eslint + 相关 vitest（不含 tsc，tsc 由 pre-push 与 CI 拦），不过会挡住结束；同一份改动挡过一次仍修不好时放行并提示 owner。报告里分清「定向通过」和「全量通过」

## 工程原则

共享原则只维护在 [AGENTS.md](AGENTS.md)：最小端到端切片、现有依赖优先、模块边界、删除过时实现和授权范围。

## Hard Rules

1. **业务常量** — 模型 ID、配置与重复业务值复用 `src/constants/`；不为局部无歧义字面量制造常量层
2. **No `any`** — 用 Zod schema + `z.infer<typeof schema>`
3. **No fetch in components** — 所有 API 调用走 `src/lib/api-client.ts`
4. **API routes 三件事** — auth → Zod validate → call service（优先走 `src/lib/api-route-factory.ts`）
5. **No Tailwind arbitrary values** — 扩展 `globals.css` 的 `@theme inline`（Tailwind 4，项目无 tailwind.config.ts）
6. **分层实现** — 沿依赖关系贯通 constants/types → services → hooks → components；只修改当前切片需要的层
7. **Import order** — React/Next → 第三方 → 内部 constants/types → components/hooks → styles
8. **API key gates** — 缺 API key 时不禁用 UI。**选模型**：点没配 key 的模型先不选中，就地弹 `QuickSetupDialog`，验证通过才选上（owner 2026-10-07：一律就地弹窗，⛔ 跳 `/settings/keys`）；**出图 / 生成键等动作**缺 key 同样走 `QuickSetupDialog`。`/settings/keys` 只留给「配置渠道与 key…」这类主动管理入口

## 分层（读代码不明显的部分）

- `src/services/` 是唯一碰 DB / 外部 API 的层；`src/components/business/` 只经 hooks 取数；新常量、枚举、路由先查 `src/constants/`
- i18n 在 `src/messages/<模块>/{en,ja,zh}.json`，同一改动三语齐
- Resilience 工具（logger / withRetry / breaker / prompt-guard / llm-output-validator）见 `docs/references/backend.md`

## Change Safety — High-Risk Modules

改这些前先用 `rg` 搜索模块的导入与调用方，确认影响范围。**grep 的目的是把所有调用方在同一个改动里一起改完**，不是给旧签名留垫片（见 AGENTS.md 工程原则）：

- `src/types/index.ts`（see `src/types/CLAUDE.md`）
- `src/services/user.service.ts`
- `src/services/image/generate-image.service.ts` — 路由解析 + 上传模块（不是 orchestrator；provider 调用走 execution worker）
- `src/contexts/studio-context.tsx`（see `src/contexts/CLAUDE.md`）
- `src/constants/models.ts`（see `src/constants/CLAUDE.md`）
- `src/services/storage/r2.ts`

## Security

- `NEXT_PUBLIC_` 只用于 Clerk public key、CDN domain、App URL
- API route 必须先 `auth()` from Clerk；ownership 服务端校验
- Credit 扣减逻辑只能跑在服务端

## Dev Server

dev server 规矩见 AGENTS.md「必要边界」（3000 被占就复用、不另起实例——双实例会毁 `.next`、dev 跑着不并行 build）。UI 实跑 / 目检用当前会话能访问该 URL 和登录态的浏览器工具，不可用时报告缺口。

## Design / Testing / Ship（指针）

- **UI 任务（现行设计治理）**：**动任何 UI 先读 `docs/references/ui-defaults.md`（字体三槽 / 颜色脊柱 / 动效配方 / 移动端配方 / 8 项完成定义）和 `docs/references/ui-spec.md`（界面规范：骨架 / 颜色层次 / 组件长相，owner 2026-10-24 逐个确认；两者冲突以 ui-spec 为准）**；日常 UI 任务可用 `docs/templates/ui-request.md` 核对移动端与交互，已有上下文足够时不重复填卡。改版级再读 `docs/brand-dna.md`，按 `docs/scenes/ui-page.md`（或 ui-marketing.md）进入对应业务域，并过 `docs/checklists/ui.md`。改版必须先完成域定义 → 三方向 → 关键切片 → owner 确认，之后才实现。全局只统一薄品牌脊柱、行为与品质底线；旧方向、当前页面和共享组件皮肤均不能充当新设计答案。
- **demo / 原型是例外**：探索阶段的原型**不受**上述任何设计文档约束——`brand-dna.md`、`forbidden.md`、`docs/references/pages/*`、现有 token 体系、现有页面皮肤全部不适用，可以换配色、换字体、换材质、换整个视觉世界。闸门只管**要合入 `src/` 的代码**。理由：沿用现有令牌的原型看不出新东西，约束会抵消探索的价值。同一轮宁可并排给几个视觉世界，也别只给一个安全版本。
- **测试**：策略与闸门见 `docs/references/testing.md`；按 WORKFLOW 的影响面选择定向或全量检查并准确报告；视觉基线按 OS 分套；测试 key 一次性 dev 实例。
- **Commit / Push / 上线**：见 AGENTS.md「必要边界」与 `docs/WORKFLOW.md`（上线 = 推 `release`，push main 只跑 CI）。
- **CI/CD 与部署状态查询**：`docs/references/cicd.md`（gh CLI + Vercel MCP 操作手册）。

## Docs

文档导航 [`docs/README.md`](docs/README.md)；常驻结论全在 `docs/references/`。

## Skill Routing

按当前客户端实际可用的技能选择，不因关键词把整套技能串联起来。Codex 从 `.agents/skills/` 发现，Claude Code 从 `.claude/skills/` 发现；缺少快捷工具时可读取实际存在的 SKILL.md，不虚构调用成功。

- Bug：`debug-antei-runtime`（Codex 项目入口）或 `diagnosing-bugs`（复杂诊断）。
- UI：由 `docs/scenes/ui-page.md` / `ui-marketing.md` 选择设计、审计或打磨技能。
- 测试：用户要求测试先行时用 `tdd`；需要全量闸门时 Claude Code 可用 `full-gate`。
- 文档：Codex 用 `sync-antei-docs`；其他客户端遵循 WORKFLOW 文档同步节。
- OpenCLI：仅在实际使用时读 `opencli-usage`，再按需进入浏览器或 adapter 技能。

动画库：app 内部只用 `motion`（从 `motion/react` 引入；`framer-motion` 被 eslint 拦截）；GSAP 仅用于首页营销域且动态导入。GSAP 技能的推荐不覆盖此边界。

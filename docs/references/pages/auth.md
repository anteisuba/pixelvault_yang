# 登录注册施工图 — auth

> **状态：现行基准（流程 owner 2026-10-08 定稿；长相与动效 owner 2026-12-24 定稿「她来开门」，小样 `33J5u2f5RyZWhbSHxjZ2JW`、`29hspfGdZjZ4CuBtUHVmSc`）。**
> 范围：首页点「登录」关上的那扇门、`/sign-in` `/sign-up` 两条路由、Google 一键框、登进来之后的「已登录」黑条。
> 长相在 `src/app/auth-door.css`；Clerk 预制步骤的那张卡在 `src/app/auth.css` + `src/lib/clerk-appearance.ts`。

---

## 1 · 域定义

| 负责                                                                    | 不负责                                               |
| ----------------------------------------------------------------------- | ---------------------------------------------------- |
| 让访客用 Google / GitHub / Apple 或邮箱验证码进来；一扇门，登录注册不分 | 账户资料、退出登录（设置页 `settings.md`）、会话管理 |

- **一扇门**：输入邮箱后先按登录试，Clerk 说「没这个人」（`form_identifier_not_found`）就转注册。卡上只有一个标题，访客不用先想自己是登录还是注册。
- **登录方式只有两类**：三家社交 + 邮箱验证码。Clerk 免费版社交上限 3 个；手机号登录、通行密钥要付费版，不加。
- ⛔ **密码**：owner 在 Clerk 后台关掉了密码（密码登录会触发 Device Trust 二次验证码）；代码、皮肤与文案里都不出现密码步骤。

## 2 · 载体：一扇门

右边那面作品墙前面有一扇推拉门。门关上 = 登录，门板上就是登录内容；返回首页 = 门拉开；登录成功 = 门也拉开。她站在左下（手机趴在门上沿）替网站说话。

| 载体                              | 跑什么                                                                                                        |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| 首页点「登录」（顶栏、名单末尾）  | `HomeV6Door` 把 `AuthDoor` 盖在首页上：网址不变、首页不卸载，历史里加一条，浏览器返回 / Esc / 返回首页 = 拉开 |
| `/sign-in`、`/sign-up` 根路由     | 同一个 `AuthDoor` 自己成一页                                                                                  |
| `/sign-in/*`、`/sign-up/*` 子路由 | Clerk 预制 `<SignIn>` / `<SignUp>`（`routing="path"`，皮肤 `clerkAuthAppearance`），装在 `AuthCard` 里        |

子路由留给预制组件，因为它们接得住**进行中**的那次尝试：`sso-callback`（三家社交跳回来、含「没账号转注册」）、`factor-two`（万一要二次验证）、`continue`（后台要求额外必填项时）、邮件里的链接。`AuthFlow` 遇到 `needs_second_factor` / `missing_requirements` 就带着 `redirect_url` 交给这些子路由。

## 3 · 为什么自建（而不是只调 Clerk 皮肤）

门板上的两步（上次用的那一种放成大键、「验证码已发到 xxx · 换邮箱」、六格填满自己提交、60 秒重发）Clerk 预制组件都给不了：重发倒计时是 30 秒纯文字，步骤与按钮内部也没有可挂动效的口子。可选的三条路：

1. 只改 `appearance` —— 改得了颜色与结构类名，改不了行为。不够。
2. `@clerk/elements` —— 没装，且仍是 beta，要多一个依赖。
3. **已装的 `@clerk/nextjs` 6.39 自带的 `useSignIn` / `useSignUp`（custom flow）** —— 零新依赖，只替换「起手 + 验证码」两步，其余全部仍走预制组件。

选 3，侵入最小：自建的只有 `src/hooks/use-email-code-auth.ts`（流程）与 `src/components/business/auth/AuthFlow.tsx`（两步的界面）。注册那一下需要的人机校验挂点 `#clerk-captcha` 放在 `AuthFlow` 底部。

## 4 · 第一步：怎么进来

她问「来啦，是哪位？」。上次怎么进来的决定门板长什么样（**一屏最多一颗黑键**）：

| 上次用的 | 她说             | 门板                                                                                         |
| -------- | ---------------- | -------------------------------------------------------------------------------------------- |
| 没来过   | 来啦，是哪位？   | 三家（电脑竖排、手机一排三颗）+ 邮箱框；「继续」填了邮箱才变黑                               |
| 某一家   | 是你呀，回来啦。 | 那一家整行一颗黑键，焦点就在上面，回车就进；另外两家和「邮箱」收成一排小键，点「邮箱」才出框 |
| 邮箱     | 是你呀，回来啦。 | 邮箱框排最上面（⛔ 预填地址，我们不记）；三家收成一排小键                                    |

- 三家按 `AUTH_SOCIAL_PROVIDERS`（`src/constants/auth.ts`）的顺序：Google · GitHub · Apple，品牌标 `AuthProviderLogo`。点下去键里转圈、焦点留着、其余锁住，`authenticateWithRedirect` 整页跳走；回跳落在 `/sign-in/sso-callback`。跳走后又按返回（页面冻着回来）时圈会松开。
- 后台还没打开 Apple 时点 Apple → 一行「这个登录方式暂时用不了」，不卡死。
- 明显不是邮箱（没有 @）当场说「邮箱好像没写完，再看一眼」，焦点回到框里，不打 Clerk。
- **「上次用的」**：读 Clerk 自带的 `client.lastAuthenticationStrategy`，⛔ 不自己存、⛔ 不记邮箱地址，折成四种方式之一（`authMethodFromStrategy`）。Clerk 载入那一刻只认一次；已经开始填邮箱的人不换版面。
- 触屏上一进来不把焦点放进邮箱框，免得弹键盘。

## 5 · 第二步：验证码

她说「看一眼邮箱。」

| 场合          | 做法                                                                                                                                           |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| 进来          | 一行「验证码已发到 **a@b.co** · 换邮箱」（回第一步，邮箱留在框里、整段选中）；焦点在格子里                                                     |
| 输入          | 看见六格，底下是**一个**透明输入框：粘贴、退格、手机键盘的「来自邮件的验证码」（`one-time-code`）、读屏都是浏览器自己的行为，⛔ 六个框各管一位 |
| 填满          | 自己提交，⛔ 没有「验证」键；格子下面那一行写「正在核对…」                                                                                     |
| 输错          | 六格变红、清空、焦点不动，下面一行「验证码不对，再试一次」；她难过一下，门板推了一下没推开（14px、一次）。再开始输红就退                       |
| 过期 / 太多次 | 同一行，分别「验证码过期了，重新发一个」「试太多次了，稍等一会儿再试」                                                                         |
| 重发          | 「没收到？60 秒后可以重发」，到 0 变成「没收到？重新发送」；重发了她点头，读屏播报「验证码已重新发到 …」                                       |
| 通过          | 她说「请进。」，顶栏「已登录」，门滑开露出作品墙（从首页开的就是首页窗口），700ms 后进工作台                                                   |

登录后用 `router.replace`：从工作台按返回，回到登录之前那一页，⛔ 回到登录页。

### 隐私提示

没答过的人，隐私提示跟在门板的登录内容后面（`AuthConsent`），不钉底；全站那张 `PrivacyConsentBanner` 在门开着时收起（`auth-door.css` 按 `.privacy-consent` 收），录屏开关仍由它负责。两处是同一个决定。

## 6 · 开门（`src/lib/home-v6/open-door.ts`）

- **从舞台上点**：门关在首页自己的窗口上（`data-glass`）。电脑上窗口和她本来就对齐，只有门板从右边滑进来（600ms）；手机上窗口和她同时挪到登录页的位置（460ms），她、窗口、遮她的那道边同一帧走同一步，由一个 rAF 一起推，⛔ 各走各的（露缝）。
- **从名单、页脚点**：那里没有窗口，整页 180ms 淡成登录页的纸底再关门，她从底下升上来。
- **关**：从现在的位置重新走一次「先快后慢」，⛔ 倒放（会先慢后快，看着像卡住）。关到一半又点登录，从半路接着走。
- 门开着时首页 `inert`、不能滚；关上后焦点回到点开它的那颗键，滚动位置不动。
- 指针碰到「登录」就先把门备好（她的画布、第一列画），点下去不等。
- `prefers-reduced-motion`：门直接开关，她不动，登录成功直接进工作台。
- 手机键盘弹起：她缩回门后、那句话收成一行、门板上移（`visualViewport`，`.kb`）；收起再冒出来。
- ⛔ 发光、渐变。换步只淡入，标题原地换一句。

## 7 · Google 一键框

`AuthOneTap`（Clerk `<GoogleOneTap />`）挂在 `HomeV6Door` 里，也就是只在营销首页。

- 只给**确定未登录**的访客：Clerk 解析出来之前不挂，已登录不挂。
- 一次访问只出一次（sessionStorage `pv-auth-one-tap-shown`）。Clerk 的组件没有「被关掉」回调（FedCM 下那个框是浏览器自己的界面），所以出过一次就当看过了；Google 自己对连续关掉也有冷却。

## 8 · 登进来之后：「已登录」黑条

登录发生在首页那扇门 / 登录页 / 社交跳转 / 一键框，落地都在工作台，而黑条的 `<Toaster />` 只在应用壳里。所以发起登录时记一笔（sessionStorage `pv-auth-arrival`，10 分钟内有效），`AuthArrivalToast`（挂在 `(main)/layout.tsx`，排在 `<Toaster />` 后面）在确认已登录时消费它，弹 `toast.success(Toasts.signedIn)`——§7.1 那条底部黑条。未登录时（取消了 OAuth）记号留着。

## 9 · 文件

| 文件                                                | 角色                                                                  |
| --------------------------------------------------- | --------------------------------------------------------------------- |
| `src/constants/auth.ts`                             | 三家、6 位、60 秒、存储键、停留时长                                   |
| `src/lib/auth-marks.ts`                             | sessionStorage 记号（全部 try/catch）+ 上次方式的映射                 |
| `src/hooks/use-email-code-auth.ts`                  | 一扇门流程：发码 / 验证 / 重发 / 换邮箱 / 社交跳转                    |
| `src/components/business/auth/AuthDoor.tsx`         | 整个画面：顶栏、她和她的话、作品墙、门板                              |
| `src/components/business/auth/AuthFlow.tsx`         | 门板上的两步                                                          |
| `src/components/business/auth/AuthCodeInput.tsx`    | 6 格（一个输入框）                                                    |
| `src/components/business/auth/AuthConsent.tsx`      | 门板里的隐私提示                                                      |
| `src/components/business/home-v6/HomeV6Door.tsx`    | 首页外壳：什么时候开关、历史记录、焦点；`useHomeV6Entry` 给「登录」键 |
| `src/lib/home-v6/open-door.ts`                      | 开门关门的位置和动画                                                  |
| `src/components/business/auth/AuthCard.tsx`         | Clerk 预制步骤的卡                                                    |
| `src/components/business/auth/AuthOneTap.tsx`       | 一键框                                                                |
| `src/components/business/auth/AuthArrivalToast.tsx` | 「已登录」黑条                                                        |
| `src/app/auth-door.css`                             | 门的皮肤；她的骨架在 `src/app/her.css`（和首页共用）                  |
| `src/app/auth.css`                                  | Clerk 预制步骤的卡                                                    |

文案在 `Auth` 命名空间（只在 `(main)` 之外消费，新消费者要登记 `src/i18n/messages-split.test.ts`）；「已登录」在 `Toasts.signedIn`（应用壳里用）。

## 10 · Clerk 后台（owner 操作，Dev 与 Production 都要）

1. **User & authentication → Email**：打开 Email address 作为登录标识；验证方式勾 **Email verification code**（sign-up 验证与 sign-in 第一因子都用验证码）。
2. **Password**：关掉 **Sign-up with password** 与 **Add password to account**（整项关闭）。
3. **SSO connections**：Google、GitHub、Apple 三个（免费版上限 3）。Production 下三家都要填自己的 OAuth 凭据；Apple 要 Services ID / Team ID / Key ID / 私钥。
4. **Google One Tap**：只在 Google 用**自定义凭据**时可用（共享开发凭据不支持）；在 Google Cloud 的 OAuth 客户端里把站点域名加进 Authorized JavaScript origins。
5. **Paths**：Sign-in / Sign-up URL 保持 `/sign-in` `/sign-up`（`ClerkProvider` 已传）；OAuth 回跳落 `/sign-in/sso-callback`，在 allowlist 里就行。
6. 「上次用的」用的是 Clerk 自带的 `lastAuthenticationStrategy`，不用开关；如果后台有 _Last used_ 相关设置，保持开启。

## 11 · 测试

- `src/hooks/use-email-code-auth.test.ts` —— 一扇门（已知邮箱登录 / 未知邮箱转注册、全程无密码参数）、输错计数、成功 ✓ 后才走、缺字段交给 `continue`、60 秒重发、换邮箱、社交回跳地址、未开通的方式就地报错。
- `src/components/business/auth/AuthCodeInput.test.tsx` —— 六格显示、填满提交、粘贴只留数字、输错清空、核对时锁住不丢焦点。
- `src/components/business/auth/AuthDoor.test.tsx` —— 三种门板（没来过 / 某一家 / 邮箱）、无密码、转圈、报错一行、换邮箱、倒计时重发、通过后她请进、隐私提示。
- `src/components/business/home-v6/HomeV6Topbar.test.tsx` —— 点「登录」门关上、Esc / 返回拉开、焦点回到原处；已登录直接进工作台。
- `src/components/business/auth/AuthOneTap.test.tsx` —— 一键框只给未登录、一次访问一次；「已登录」黑条只在发起过登录后弹一次。
- `src/lib/auth-marks.test.ts` —— 方式映射、存储被拦时不抛。

## 已知缺口

- 没有真登录过：三家社交、收码、一键框、`redirect_url` 带回原页要在线上各走一次；iPhone Safari 的键盘和返回手势没有真机看过。
- 后台若开了「法律条款勾选」或姓名必填，注册会在验证码之后跳到 `/sign-up/continue` 的预制页补填，那一页是 Clerk 皮肤的卡，不是这扇门。

## Last Verified

- 2026-12-24 · 「她来开门」替掉弹窗和米色卡。本地生产构建，无头 Chrome 在 1440×900 / 1180×860 / 680×773 / 390×844 / 375×640、中日英各走过：从首页和页脚开门、返回 / Esc / 返回首页关门、焦点和滚动位置、隐私提示、减少动态效果、`/sign-in` `/sign-up` 与预制步骤的卡。没有真登录，没有 iPhone 真机。
- 2026-10-08 · 登录注册批落地（本地提交，未推送）：tsc、lint、定向与全量 Vitest；未做浏览器实测（无 Clerk key）。

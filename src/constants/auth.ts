/**
 * 登录注册（流程 owner 2026-10-08 定稿；长相 owner 2026-12-24 换成「她来开门」）——页面文档
 * `docs/references/pages/auth.md`。
 *
 * 登录方式只有两类：三家社交账号 + 邮箱验证码。⛔ 密码：owner 在 Clerk 后台关掉了
 * 密码，代码里也不出现任何密码步骤（密码登录会触发 Device Trust 二次验证码）。
 */

/**
 * 三家社交账号，按门板上的顺序。Clerk 免费版社交上限 3 个，所以就这三家；
 * Apple 由 owner 在 Clerk 后台打开（没打开时点了会就地报错，不会卡死）。
 */
export const AUTH_SOCIAL_PROVIDERS = [
  { id: 'google', strategy: 'oauth_google', label: 'Google' },
  { id: 'github', strategy: 'oauth_github', label: 'GitHub' },
  { id: 'apple', strategy: 'oauth_apple', label: 'Apple' },
] as const

export type AuthSocialProvider = (typeof AUTH_SOCIAL_PROVIDERS)[number]
export type AuthSocialProviderId = AuthSocialProvider['id']

/** 「上次用的」只记方式（三家之一或邮箱），⛔ 不记邮箱地址。 */
export type AuthMethod = AuthSocialProviderId | 'email'

/** 验证码位数（Clerk 邮箱验证码固定 6 位）。 */
export const AUTH_CODE_LENGTH = 6

/** 「重新发送」冷却秒数。 */
export const AUTH_RESEND_COOLDOWN_S = 60

/** 登录成功后，门拉开、她说「请进」多久再进工作台（毫秒）；减少动态效果时直接进。 */
export const AUTH_SUCCESS_HOLD_MS = 700

/**
 * 浏览器存储里的两个键。都只在本标签页（sessionStorage）：
 * · `oneTapShown` —— Google 一键框这次访问已经出过一次（关掉就不再出）。
 * · `arrival` —— 刚发起了一次登录；进到工作台且确实已登录时，底部黑条说「已登录」。
 */
export const AUTH_STORAGE_KEYS = {
  oneTapShown: 'pv-auth-one-tap-shown',
  arrival: 'pv-auth-arrival',
} as const

/** 发起登录到真的进工作台之间最多隔多久，「已登录」黑条才算数（毫秒）。 */
export const AUTH_ARRIVAL_TTL_MS = 10 * 60 * 1000

/** Clerk 的 OAuth 回跳落点（`/sign-in` 的 catch-all 交给 Clerk 预制组件处理）。 */
export const AUTH_SSO_CALLBACK_SEGMENT = 'sso-callback'

/**
 * 门后那面作品墙，一列一组（装饰，读屏不念）。窄屏只摆前几列（`auth-door.css`）；
 * 平时门关着只露第一列的一条边，登录成功门拉开才看得到全部。
 */
export const AUTH_WALL = [
  [
    'v4/hero-01-luna-moth-480',
    'v4/hero-04-risograph-laundry-480',
    'v4/hero-05-frost-flower-480',
  ],
  [
    'production/umbrella/umbrella-kf3-hydrangea',
    'v4/hero-06-watch-robot-480',
    'production/quad/quad-gemini-3-pro',
    'v4/hero-02-desert-observatory-480',
  ],
  [
    'v4/hero-07-snow-train-480',
    'production/quad/quad-gpt-image-2',
    'v4/hero-03-black-clay-480',
  ],
  [
    'v4/hero-09-ruby-chair-480',
    'v4/hero-10-cenote-diver-480',
    'v4/hero-08-glacial-river-480',
  ],
].map((column) => column.map((name) => `/homepage/${name}.webp`))

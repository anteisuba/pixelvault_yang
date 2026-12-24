/**
 * 首页 v6「她 + 一个窗口」的常量：滚动手感、素材路径、名单。
 * 施工图：`docs/references/pages/home.md` §v6。文案在 `Homepage.v6.*`。
 */

const P = '/homepage/production'
const V6 = '/homepage/v6'

export const HOME_V6_SEGS = [
  'shots',
  'lora',
  'voice',
  'canvas',
  'char',
] as const
export type HomeV6Seg = (typeof HOME_V6_SEGS)[number]

/**
 * 滑动手感：所有和「手指走多少、画面走多少」有关的数字都在这一张表里。
 * 长度单位 vh = 舞台高的百分之一（桌面鼠标滚轮一格约 11vh）。
 *
 * 只有两种动法：
 * - 走：推窗口、长带、刷画风、镜头。跟着手指成比例走，停在半路也是一幅完整的画面。
 * - 亮：由糊变清、气泡出现这类「有 / 没有」。压在 `beat` 这么短的路程里，几乎停不到半明半暗的地方。
 */
export const HOME_V6_FEEL = {
  /** 推一屏窗口时，画面走的路 ÷ 手指走的路。1 就是和普通网页滚动一样快。 */
  push: { wide: 1.15, narrow: 1.1 },
  /** 横着走的带子（① 的画、④ 的镜头带）最快也不超过手指的这么多倍，路程由画有多宽算出来。 */
  across: 1.5,
  /** 走的头尾各留多少做起步和收步（占全程）；中间匀速，不用头尾慢中间快的 smoothstep。 */
  soft: 0.12,
  /** 亮一下要走多远。 */
  beat: 9,
  /** 窄窗口的戏份按这个比例缩短（一次甩动走得远，画面也小）。停留（`hold` / `rest`）不缩。 */
  narrow: 0.85,
  /**
   * 滚轮一格会让滚动位置一帧跳 100px：多出来的那一截分几帧补上。触屏不走这里；触控板只有猛甩时会碰到。
   * free：一帧之内这么多像素直接跟；settle：剩下的在这么多毫秒里追上；cut：一次跳过这么多屏就直接切过去。
   */
  glide: { free: 10, settle: 240, cut: 1.5 },
  /**
   * 手机松手以后的惯性里，画面每秒最多往前演 `cap` vh，落下的靠惯性尾巴追平（`tail` 毫秒追掉六成）。
   * 手指按着时一点不管。`early`：离舞台松开还有这么多像素就必须追平，⛔ 名单上来了舞台还在补演。
   */
  flick: { cap: 180, tail: 160, early: 60 },
} as const

/**
 * 每段的拍子：手指从「这一段推到位」起再走多少 vh。负数 = 还在推就已经开始，窗口里不留空。
 * `end` 是戏演完、她说结束那句的时候；`hold` 是说完以后再留多远（连着推走的头几下，这句话至少看得到 25vh），下一段才开始推。
 * ⑤ 的推分成两下，所以它从自己的开头算起。
 */
export const HOME_V6_BEATS = {
  /**
   * 第一屏 → ①：作品墙往后退 `run` 这么远，退成橘猫身后那面墙；墙一暗猫就从画框底下露头；猫坐稳了才换成画里自己的墙（`own`）。
   * 两张画并排时第二只晚 `next` 上来。手机上先等窗口跟着手指升到位，再开始退。从滚动开始到全部接好不超过 90vh。
   */
  wall: {
    from: 4,
    run: 48,
    runPhone: 40,
    cat: [-24, 8],
    own: [6, 17],
    next: 5,
  },
  /** 你那句露出来以后她才答应。 */
  reply: -30,
  /** 每张都是画框先到、猫再从里面升上来。长带往左走；一次只看得到一张的时候，每张走到位停 `rest`。 */
  shots: { rest: 12, hold: 20 },
  lora: { clear: -8, wipe: 6, each: 20, gap: 3, hold: 20 },
  /** 三张卡一直在，先淡后实。`lamp`：旁白开口以后，画展里的画从这里起一张张亮。 */
  voice: { card: -10, next: 11, lamp: 14, end: 32, hold: 20 },
  canvas: {
    script: -40,
    /** 窄窗口的镜头带一到就往左走：分镜得先写好。 */
    scriptSlim: -64,
    img: -18,
    /** 五张图画完，一张张变成片段。 */
    vid: 14,
    out: 32,
    /** 全图停一下再推到成片上。 */
    dive: [50, 78],
    end: 78,
    /** 窄窗口：上面的镜头带从 `from` 起横着走，走到第三个镜头整张露出来（她说最喜欢那张），⛔ 为了走完五张而飞过去；走到 `film` 时下面的成片开始放。 */
    rail: { from: -24, film: 26 },
    hold: 20,
  },
  char: {
    nudge: [0, 12],
    reply: 12,
    leave: 26,
    tide: [30, 62],
    push: 44,
    enter: 48,
    hello: [64, 84],
    hold: 10,
  },
  /** 减少动态效果：不推不移，每走这么多 vh 直接换到下一段演完的样子。 */
  still: 60,
} as const

/* ─── 第一屏作品墙 ───────────────────────────────────────────── */

/** 墙上一格的图。服务端取数（`homepage-showcase.service.ts`）与客户端演出共用。`id` 只作 key，不打印。 */
export interface HomeV6WallShot {
  id: string
  src: string
  /** 原图宽高，按它排瀑布。 */
  w: number
  h: number
}

const bundled = (key: string): HomeV6WallShot => ({
  id: key,
  src: `/homepage/v4/${key}-480.webp`,
  w: 480,
  h: 640,
})

const umbrella = (key: string): HomeV6WallShot => ({
  id: key,
  src: `${P}/umbrella/${key}.webp`,
  w: 16,
  h: 9,
})

/**
 * 第一屏那面墙，**一张张挑的**，顺序就是上墙的顺序（2026-12-23）。
 *
 * 写字符串 = 公开画廊里的一张（generation id，详情页 URL 末段）；写对象 = 仓库自带图。
 * ⛔ 不自动取「最新公开作品」：这是站点的门面，谁都能公开一张图，画面本身又没有审核
 * （`constants/content-safety.ts` 只看提示词）。
 * ⛔ 不放同人图：拿别人的角色当门面是版权问题。
 */
export const HOME_V6_WALL: readonly (string | HomeV6WallShot)[] = [
  bundled('hero-01-luna-moth'),
  '2234e57f-f4fb-45c7-af1f-1107bc0d5951',
  bundled('hero-07-snow-train'),
  bundled('hero-09-ruby-chair'),
  '9b751a3f-8b24-4ab7-b0bd-0fb55cebccb2',
  bundled('hero-04-risograph-laundry'),
  umbrella('umbrella-kf3-hydrangea'),
  bundled('hero-10-cenote-diver'),
  '4bfd96e8-fc7f-4ec5-b55c-05877fd195a5',
  bundled('hero-06-watch-robot'),
  '2fb00a19-61ed-4b61-8b65-bcd6eea525af',
  bundled('hero-02-desert-observatory'),
  umbrella('umbrella-kf5-farewell'),
  bundled('hero-03-black-clay'),
  '19d2b18b-d96a-4bba-ae1b-3c8c4a37adab',
  bundled('hero-05-frost-flower'),
  '66b941f7-068a-462b-b658-1e0a1c205396',
  bundled('hero-08-glacial-river'),
]

/** 作品墙四列往上走的快慢（乘窗口高）。 */
export const HOME_V6_WALL_SPEED = [0.12, 0.34, 0.2, 0.44] as const

export const HOME_V6_ASSETS = {
  /** 她：原图 her.webp 只是烘焙源，页面用 scripts/bake-home-her.mjs 烘出来的这三张。 */
  her: {
    still: `${V6}/her-still.webp`,
    base: `${V6}/her-base.webp`,
    parts: `${V6}/her-parts.webp`,
  },
  whale: `${V6}/whale.webp`,
  /** ① 四张同题图（同一句提示词）。第二张是 ⑤ 里两个人点评的那张。 */
  shots: ['flux-2-pro', 'gemini-3-pro', 'gpt-image-2', 'seedream-5-0'].map(
    (k) => `${P}/quad/quad-${k}.webp`,
  ),
  /** 同样四张离线拆成两层：`cat` = 猫和桌子，`room` = 身后的墙（猫挡住的那块是补出来的糊色，⛔ 单独久留）。 */
  layers: ['flux-2-pro', 'gemini-3-pro', 'gpt-image-2', 'seedream-5-0'].map(
    (k) => ({
      cat: `/homepage/v6/depth/fg-${k}.webp`,
      room: `/homepage/v6/depth/bg-${k}.webp`,
    }),
  ),
  lora: [1, 2, 3, 4].map((i) => `${P}/lora/lora-body-${i}.webp`),
  voiceAvatar: (key: HomeV6Voice) => `${P}/voice/avatar-${key}.webp`,
  voiceAudio: (key: HomeV6Voice, locale: string) =>
    `${P}/voice/voice-${key}-${locale}.mp3`,
  /** ④ 《借伞》：五张关键帧 + 30 秒成片。 */
  keyframes: ['entrance', 'shared', 'hydrangea', 'arcade', 'farewell'].map(
    (k, i) => `${P}/umbrella/umbrella-kf${i + 1}-${k}.webp`,
  ),
  film: `${P}/umbrella/umbrella-film-30s.mp4`,
} as const

/** ③ 今晚的画展上挂的画（按墙的大小取前几张）：第一屏墙上就有的，不用再下载。 */
export const HOME_V6_HALL = [
  'hero-07-snow-train',
  'hero-01-luna-moth',
  'hero-09-ruby-chair',
  'hero-02-desert-observatory',
  'hero-10-cenote-diver',
  'hero-04-risograph-laundry',
  'hero-05-frost-flower',
  'hero-03-black-clay',
].map((key) => `/homepage/v4/${key}-480.webp`)

export const HOME_V6_VOICES = ['qing', 'lei', 'ke'] as const
export type HomeV6Voice = (typeof HOME_V6_VOICES)[number]

/**
 * 三句台词各语言的原文，和 `public/homepage/production/voice/voice-{key}-{lang}.mp3` 一一对应。
 * 这是音频的内容，不是界面文案：名单里切语言时三种都要用到，所以不进 messages。
 */
export const HOME_V6_VOICE_LINES: Readonly<
  Record<HomeV6Voice, Readonly<Record<'zh' | 'ja' | 'en', string>>>
> = {
  qing: {
    zh: '今晚的画展，八点开始。',
    ja: '今夜の展示は、八時から。',
    en: 'The show opens tonight at eight.',
  },
  lei: {
    zh: '好，我把海报再改一版。',
    ja: '了解。ポスターをもう少し直しておくね。',
    en: "Got it. I'll do one more pass on the poster.",
  },
  ke: {
    zh: '而此刻，馆里的灯一盏盏亮了。',
    ja: 'そのとき、館の灯りが一つずつ点いた。',
    en: 'And just then, the lamps in the hall came on one by one.',
  },
}

/** ④ 三句台词挂在第几个镜头上、谁念。 */
export const HOME_V6_FILM_LINES: readonly (readonly [number, HomeV6Voice])[] = [
  [1, 'lei'],
  [2, 'ke'],
  [4, 'qing'],
]

/** 语音卡波形的格数。 */
export const HOME_V6_BARS = 44

/* ─── 模型她来挑 ─────────────────────────────────────────────── */

export type HomeV6MarkKey =
  | 'openai'
  | 'gemini'
  | 'bytedance'
  | 'novelai'
  | 'minimax'
  | 'fish'
  | 'wan'
  | 'lora'

/** 名单里的品牌标。openai / gemini / lora 是内联路径，其余是文件（来源见 `public/homepage/v6/_manifest.md`）。 */
export const HOME_V6_MARK_FILES: Partial<Record<HomeV6MarkKey, string>> = {
  bytedance: `${V6}/marks/bytedance-color.svg`,
  novelai: `${V6}/marks/novelai.svg`,
  minimax: `${V6}/marks/minimax-color.svg`,
  fish: `${V6}/marks/fishaudio.svg`,
  wan: `${V6}/marks/wan.png`,
}

export type HomeV6RowId =
  | 'gpt'
  | 'gemini'
  | 'seedream'
  | 'novelai'
  | 'lora'
  | 'seedance'
  | 'wan'
  | 'minimax'
  | 'fish'

export interface HomeV6Sample {
  src: string
  /** CSS aspect-ratio，宽/高。 */
  ar: string
}

interface HomeV6RowBase {
  id: HomeV6RowId
  mark: HomeV6MarkKey
  /** 家族名。⛔ 型号（owner 第 49 轮：更新太频繁）。品牌名不翻译。 */
  name: string
}

export type HomeV6Row =
  | (HomeV6RowBase & { tray: 'pics'; samples: readonly HomeV6Sample[] })
  | (HomeV6RowBase & { tray: 'clip'; poster: string; src: string })
  | (HomeV6RowBase & { tray: 'voice' })

const M = `${V6}/models`
const QUAD = `${P}/quad/quad-`

export const HOME_V6_ROSTER: readonly {
  group: 'image' | 'video' | 'audio'
  rows: readonly HomeV6Row[]
}[] = [
  {
    group: 'image',
    rows: [
      {
        id: 'gpt',
        mark: 'openai',
        name: 'GPT Image',
        tray: 'pics',
        samples: [
          { src: `${M}/gpt-street.webp`, ar: '3/4' },
          { src: `${M}/gpt-breakfast.webp`, ar: '3/4' },
          { src: `${M}/gpt-bookstore.webp`, ar: '16/9' },
          { src: `${QUAD}gpt-image-2.webp`, ar: '3/4' },
        ],
      },
      {
        id: 'gemini',
        mark: 'gemini',
        name: 'Gemini',
        tray: 'pics',
        samples: [
          { src: `${M}/gemini-baker.webp`, ar: '3/4' },
          { src: `${M}/gemini-bike.webp`, ar: '3/4' },
          { src: `${M}/gemini-cabin.webp`, ar: '7/4' },
          { src: `${QUAD}gemini-3-pro.webp`, ar: '3/4' },
        ],
      },
      {
        id: 'seedream',
        mark: 'bytedance',
        name: 'Seedream',
        tray: 'pics',
        samples: [
          { src: `${M}/seedream-magazine.webp`, ar: '3/4' },
          { src: `${M}/seedream-festival.webp`, ar: '3/4' },
          { src: `${M}/seedream-cafe.webp`, ar: '7/4' },
          { src: `${QUAD}seedream-5-0.webp`, ar: '3/4' },
        ],
      },
      {
        id: 'novelai',
        mark: 'novelai',
        name: 'NovelAI',
        tray: 'pics',
        samples: [
          { src: `${M}/novelai-trio.webp`, ar: '4/3' },
          { src: `${M}/novelai-cel.webp`, ar: '3/4' },
          { src: `${M}/novelai-watercolor.webp`, ar: '3/4' },
          { src: `${M}/novelai-paint.webp`, ar: '3/4' },
          { src: `${M}/novelai-retro.webp`, ar: '3/4' },
        ],
      },
      {
        id: 'lora',
        mark: 'lora',
        name: 'LoRA',
        tray: 'pics',
        samples: [1, 2, 3, 4].map((i) => ({
          src: `${P}/lora/lora-body-${i}.webp`,
          ar: '3/4',
        })),
      },
    ],
  },
  {
    group: 'video',
    rows: [
      {
        id: 'seedance',
        mark: 'bytedance',
        name: 'Seedance',
        tray: 'clip',
        poster: '/homepage/v4/model-seedance.webp',
        src: `${P}/models/video/model-seedance.mp4`,
      },
      {
        id: 'wan',
        mark: 'wan',
        name: 'Wan',
        tray: 'clip',
        poster: '/homepage/v4/model-wan-30.jpg',
        src: `${P}/models/video/model-wan30.mp4`,
      },
      {
        id: 'minimax',
        mark: 'minimax',
        name: 'MiniMax',
        tray: 'clip',
        poster: '/homepage/v4/model-minimax-h3.webp',
        src: `${P}/models/video/model-minimax.mp4`,
      },
    ],
  },
  {
    group: 'audio',
    rows: [{ id: 'fish', mark: 'fish', name: 'Fish Audio', tray: 'voice' }],
  },
]

/* ─── 糊底：每张图最糊的那一帧（12–20px 宽，约 100 字节）。图还没出来时先垫在画框里，⛔ 空白画框 ───── */
export const HOME_V6_BLUR = {
  s0: 'data:image/webp;base64,UklGRlQAAABXRUJQVlA4IEgAAADwAQCdASoMABAAAsBIJaACdADcPZ4xJ4AA/vNTF56HtWfFkgcXJOR0O/ymGVtV+wS7HZETXHeEoPbGS7dXoG7MQdW0skUAAAA=',
  s1: 'data:image/webp;base64,UklGRloAAABXRUJQVlA4IE4AAADwAQCdASoMABAAAsBIJZACdAELXtKH0UAA/k+HblBundK/6RdpYKmua+1JR99MqmS6fZbHTzfJDX5QdkGTbJ3f1nKpTwSpuvITMp408AA=',
  s2: 'data:image/webp;base64,UklGRlAAAABXRUJQVlA4IEQAAAAwAgCdASoMABAAAsBIJYgCdAEfbTRdZ6ZoMAD8OKY4lFVShdFREDkyBNvP0U12N955+d4C5ANaItyzOGtecB/6TkAAAA==',
  s3: 'data:image/webp;base64,UklGRlwAAABXRUJQVlA4IFAAAACwAQCdASoMABAAAsBIJQBOgBtj3FHwAP7vUztkiH+XSl0ErI3dI7T+nOyggXVMVqQUEQ9jYmaUEOx3xyTRO9zazKbgbHSIZpOhr1PGN0gAAA==',
  l: 'data:image/webp;base64,UklGRmYAAABXRUJQVlA4IFoAAACwAwCdASoPABQAPsFQoksnpKMhsAgA8BgJZwAATvvZ48f71TjKAAD+9xDYcD7O3BcJ3Tskrzoi1+ClTaXeHmd/WDxEWx/fmQf5V0f5O99yFof3yD1HYAmgAAA=',
  f: 'data:image/webp;base64,UklGRm4AAABXRUJQVlA4IGIAAAAQBACdASoUAAsAPsFOoUqnpCMhsAgA8BgJYwCdACIcrVTc7LCqPuchJgD+3LtT/NsiFowcJOt7iBFJMedh/tNgHFmdVq129gEH7K4cHnHi+R3dFbpFFPd/X+x+IpmnxAAAAA==',
} as const

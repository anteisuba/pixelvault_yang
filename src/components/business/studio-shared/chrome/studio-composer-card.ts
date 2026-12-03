/**
 * 台输入框的外框（ui-spec §9「输入框」、§5 圆角 / 阴影）：浮起来的柔影白卡 ——
 * 圆角 16、`card` 阴影、⛔ 一圈细边。图像 / 标签 / 视频（`StudioWorkbenchLayout`）、
 * LoRA、配音、3D 六个台同一份，⛔ 各台自己再配圆角 / 内距 / 边框。
 *
 * 内距四边 18（ui-spec §5 疏密「输入框内距 18」，owner 2026-11-11）；只写外框，排布（flex、gap）由宿主自己加。
 */
export const STUDIO_COMPOSER_CARD_CLASS =
  'mx-auto w-full max-w-5xl rounded-20 bg-card p-4.5 shadow-card transition-[box-shadow,background-color] duration-fast ease-standard focus-within:ring-1 focus-within:ring-foreground/15 focus-within:shadow-pop dark:bg-popover/90'

/**
 * 手机（<768）底部输入卡的外框：各台统一成图片台那一版（owner 2026-11-18）——
 * 圆角 18（`rounded-2xl`）、左右内距 12、上内距 10、`float` 阴影、无边。
 * 图片 / 视频（`StudioMobileComposer`）、改图（`StudioImageEditWorkspace`）、标签（`StudioTagsPromptArea`）、
 * LoRA（`LoraWorkbench` 手机那支）、配音 / 3D（经下面的 `STUDIO_COMPOSER_CARD_RESPONSIVE_CLASS`）
 * 同一份，⛔ 各台再抄一串。
 * ⚠ 底边内距不在这里：由宿主按自己最后一行给（图片 / 改图 / 配音 / LoRA / 3D `pb-2`；标签台由手机工具行自带的 `pb-2` 给）。
 * `border-0` 是给 `PromptInput` 的（它自带一圈边）。
 */
export const STUDIO_MOBILE_COMPOSER_CARD_CLASS =
  'rounded-24 bg-card px-3.5 pt-2.5 shadow-card dark:bg-popover/95'

export const STUDIO_COMPOSER_CARD_RESPONSIVE_CLASS = `${STUDIO_MOBILE_COMPOSER_CARD_CLASS} lg:mx-auto lg:w-full lg:max-w-5xl lg:rounded-20 lg:p-4.5 lg:shadow-card lg:transition-[box-shadow,background-color] lg:duration-fast lg:ease-standard lg:focus-within:ring-1 lg:focus-within:ring-foreground/15 lg:focus-within:shadow-pop lg:dark:bg-popover/90`

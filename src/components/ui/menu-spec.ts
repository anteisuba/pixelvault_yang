/**
 * 菜单类浮层（dropdown-menu / select / popover，ui-spec §9「菜单」）共用的两样。
 * 单行的高度（32，触屏 44）写在各原语的行上。
 */

/**
 * 开合：从触发器那边弹簧放大出来（`--spring-slot`，一丝过冲）+ 由糊变清，和工具行
 * 药丸的弹层、账号菜单同一拍；关上 `duration-fast` 缩回。⚠ 关着的那一拍
 * `pointer-events-none` —— 收的途中鼠标再点不会点到正在消失的选项。
 * ⛔ 别在调用方用 className 覆盖 —— tw-animate 的那些类不在 tailwind-merge 的组里，
 * 覆盖不掉，只会两套变量一起生效。
 */
export const MENU_MOTION_CLASS =
  'data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 data-[state=open]:blur-in-xs data-[state=open]:duration-spring-slot data-[state=open]:ease-spring-slot data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 data-[state=closed]:duration-fast data-[state=closed]:ease-in data-[state=closed]:pointer-events-none motion-reduce:animate-none'

/** 「标题 + 一行说明」的行：一律 48；说明在英 / 日文里折行时跟着长高。 */
export const MENU_ROW_TWO_LINE_CLASS =
  'h-auto min-h-12 py-1.25 coarse:h-auto max-md:h-auto'

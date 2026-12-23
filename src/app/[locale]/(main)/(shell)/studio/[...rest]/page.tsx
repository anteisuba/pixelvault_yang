import { notFound } from 'next/navigation'

/**
 * `/studio` 下认不出的地址 → 外壳里的 404（`studio/not-found.tsx`）。
 * ⚠ 和 `@library/studio/[...rest]` 成对，⛔ 只留那一个：两格配不齐，Next 会丢掉这条路由、
 * 也不再往 `[locale]/[...rest]` 找，掉回它自带的英文 404。
 */
export default function UnknownStudioPage() {
  notFound()
}

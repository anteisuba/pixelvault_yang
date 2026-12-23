'use client'

import { useCallback } from 'react'
import { useClerk } from '@clerk/nextjs'

import { ROUTES } from '@/constants/routes'

/**
 * 退出登录的**唯一**一条路：Clerk `signOut` + 回首页。
 *
 * `/settings` 的两处导航底部、注销账号之后、侧栏账号菜单都调它，⛔ 别再抄一份。
 *
 * ⛔ 不做二次确认：退出不丢数据（D11 ④ 判据五）。
 */
export function useSignOut() {
  const { signOut } = useClerk()

  return useCallback(() => signOut({ redirectUrl: ROUTES.HOME }), [signOut])
}

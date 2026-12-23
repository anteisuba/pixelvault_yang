/** 服务端认出「地区不支持」时写进 `ApiKeyVerifyResult.error` 的那一句。 */
export const REGION_NOT_SUPPORTED_ERROR = 'Region not supported'

/**
 * 校验没过的原话（`ApiKeyVerifyResult.error`，见 `apiKey.service.ts`）→ 说给人听的那一句。
 * 设置页与配 key 弹窗共用。
 *
 * `unreachable` / `limited` 不是 key 的错：网断了、对方忙，过会儿再校验就行，
 * ⛔ 把它们标成「失效」催人换 key。
 */
export type KeyCheckReason =
  | 'rejected'
  | 'noCredit'
  | 'plan'
  | 'region'
  | 'unreadable'
  | 'limited'
  | 'unreachable'
  | 'other'

export function keyCheckReason(error: string | undefined): KeyCheckReason {
  if (!error) return 'other'
  if (error === REGION_NOT_SUPPORTED_ERROR) return 'region'
  const status = Number(/^HTTP (\d{3})$/.exec(error)?.[1])
  if (status === 401 || status === 403) return 'rejected'
  if (status === 402) return 'noCredit'
  if (status === 429) return 'limited'
  if (status >= 500) return 'unreachable'
  if (status) return 'other'
  if (/decrypt/i.test(error)) return 'unreadable'
  if (/subscription/i.test(error)) return 'plan'
  return 'unreachable'
}

/** 这一次没查成，说明不了 key 的好坏。 */
export function isCheckInconclusive(reason: KeyCheckReason): boolean {
  return reason === 'limited' || reason === 'unreachable'
}

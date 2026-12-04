import 'server-only'

/**
 * Admin Clerk IDs from `ADMIN_USER_IDS` (comma-separated). Read dynamically so
 * env updates and tests never depend on module import ordering.
 */
export function getAdminClerkIds(): string[] {
  return (process.env.ADMIN_USER_IDS ?? '')
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean)
}

export function isAdmin(clerkId: string): boolean {
  return getAdminClerkIds().includes(clerkId)
}

/**
 * Clerk IDs exempt from H3 video quotas (admins + optional `H3_EXEMPT_USER_IDS`
 * allowlist for friends/testers without granting full admin privileges).
 */
export function getH3ExemptClerkIds(): string[] {
  const extra = (process.env.H3_EXEMPT_USER_IDS ?? '')
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean)
  return Array.from(new Set([...getAdminClerkIds(), ...extra]))
}

export function isH3QuotaExempt(clerkId: string): boolean {
  return getH3ExemptClerkIds().includes(clerkId)
}

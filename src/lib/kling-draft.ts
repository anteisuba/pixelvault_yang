import { z } from 'zod'

const KlingDraftSnapshot = z.object({
  executionCallback: z.object({
    providerMetadata: z.object({
      klingDraft: z.object({
        id: z.string().min(1).max(200),
        apiKeyId: z.string().min(1),
        expiresAt: z.iso.datetime(),
      }),
    }),
  }),
})

export function readKlingDraft(snapshot: unknown) {
  return KlingDraftSnapshot.safeParse(snapshot).data?.executionCallback
    .providerMetadata.klingDraft
}

export function canFinishKlingDraft(expiresAt?: string) {
  return !!expiresAt && Date.parse(expiresAt) > Date.now()
}

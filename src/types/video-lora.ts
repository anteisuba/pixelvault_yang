import { z } from 'zod'

export const MAX_VIDEO_LORAS = 4
export const H3LoraPassSchema = z.enum(['both', 'pass1', 'pass2'])
export type H3LoraPass = z.infer<typeof H3LoraPassSchema>

export const VideoLoraChangeSchema = z.object({
  action: z.enum(['add', 'replace', 'weight', 'remove']),
  name: z.string().trim().min(1).max(200),
  replacement: z.string().trim().min(1).max(200).optional(),
  pass: H3LoraPassSchema.optional(),
  weight: z.number().min(0).max(2).optional(),
})
export type VideoLoraChange = z.infer<typeof VideoLoraChangeSchema>

export const VideoLoraSchema = z.object({
  url: z.string().trim().min(1).max(2000),
  scale: z.number().min(0).max(2).optional(),
  pass: H3LoraPassSchema.optional(),
})
export const VideoLoraMountSchema = VideoLoraSchema.extend({
  name: z.string().trim().min(1).max(200).optional(),
})
export const VideoLoraStackSchema = z
  .array(VideoLoraMountSchema)
  .max(MAX_VIDEO_LORAS)
export type VideoLoraMount = z.infer<typeof VideoLoraMountSchema>
export type VideoLora = z.infer<typeof VideoLoraSchema>

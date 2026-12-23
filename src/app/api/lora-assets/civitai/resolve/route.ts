import 'server-only'

import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'

import { RATE_LIMIT_CONFIGS } from '@/constants/config'
import { LORA_REFERENCE_AMBIGUOUS_ERROR_CODE } from '@/constants/lora'
import { guardUserRoute } from '@/lib/api-route-guard'
import {
  normalizeOptionalCivitaiHash,
  stripLoraFolderPath,
} from '@/lib/civitai-lora-reference'
import { logger } from '@/lib/logger'
import { resolveCivitaiLoraByReference } from '@/features/lora/server'
import { findLoraAssetByExtraReference } from '@/features/lora/server'
import type { LoraAssetRecord } from '@/types'

// Civitai 解析结果对所有人相同 — 长 CDN 缓存。本地库命中是用户相关
// 数据，绝不能进共享缓存（见下 private 分支）。
const CIVITAI_CACHE_CONTROL =
  'public, s-maxage=86400, stale-while-revalidate=604800'
const LOCAL_CACHE_CONTROL = 'private, no-store'

const QuerySchema = z
  .object({
    hash: z
      .string()
      .trim()
      .regex(/^[0-9a-fA-F]+$/)
      .min(8)
      .max(64)
      .optional(),
    modelVersionId: z.coerce.number().int().positive().optional(),
    // meta 里的 LoRA 名 — hash 对不上索引时的搜索兜底（词干精确匹配）。
    // 去掉作者本地的文件夹路径（ComfyUI 常带），本地库和 Civitai 都只认词干。
    name: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .transform(stripLoraFolderPath)
      .optional(),
    // 主 LoRA 的底模 family，用于 Civitai 网页索引兜底时避免跨底模误挂。
    baseModelFamily: z.string().trim().min(1).max(80).optional(),
  })
  .refine(
    (value) =>
      value.hash !== undefined ||
      value.modelVersionId !== undefined ||
      value.name !== undefined,
    {
      message: 'hash, modelVersionId or name is required',
    },
  )

interface SuccessBody {
  success: true
  data: LoraAssetRecord
}
interface ErrorBody {
  success: false
  error: string
  errorCode?: string
}

export async function GET(
  request: NextRequest,
): Promise<NextResponse<SuccessBody | ErrorBody>> {
  const gate = await guardUserRoute(request, {
    routeName: 'GET /api/lora-assets/civitai/resolve',
    rateLimit: RATE_LIMIT_CONFIGS.authedRead,
  })
  if (gate.response) return gate.response
  const { clerkId } = gate

  const { searchParams } = new URL(request.url)
  const hash = normalizeOptionalCivitaiHash(searchParams.get('hash'))
  const parsed = QuerySchema.safeParse({
    hash,
    modelVersionId: searchParams.get('modelVersionId') ?? undefined,
    name: searchParams.get('name') ?? undefined,
    baseModelFamily: searchParams.get('baseModelFamily') ?? undefined,
  })

  if (!parsed.success) {
    return NextResponse.json<ErrorBody>(
      { success: false, error: 'Invalid query parameters' },
      { status: 400 },
    )
  }

  try {
    // 第 0 层：本地库（收藏/自训练/精选/公开）— 毫秒级、覆盖 Civitai 上
    // 不存在的自训练 LoRA。
    const local = await findLoraAssetByExtraReference(clerkId, parsed.data)
    if (local) {
      const response = NextResponse.json<SuccessBody>({
        success: true,
        data: local,
      })
      response.headers.set('Cache-Control', LOCAL_CACHE_CONTROL)
      return response
    }

    const resolution = await resolveCivitaiLoraByReference(parsed.data)
    if (resolution.kind === 'ambiguous') {
      // 不进长缓存：作者改名/下架后歧义会消失。
      return NextResponse.json<ErrorBody>(
        {
          success: false,
          error: 'Several Civitai LoRAs share this name',
          errorCode: LORA_REFERENCE_AMBIGUOUS_ERROR_CODE,
        },
        { status: 409 },
      )
    }
    if (resolution.kind === 'miss') {
      return NextResponse.json<ErrorBody>(
        { success: false, error: 'LoRA not found locally or on Civitai' },
        { status: 404 },
      )
    }
    const response = NextResponse.json<SuccessBody>({
      success: true,
      data: resolution.item,
    })
    response.headers.set('Cache-Control', CIVITAI_CACHE_CONTROL)
    return response
  } catch (error) {
    logger.warn('GET /api/lora-assets/civitai/resolve failed', {
      error: error instanceof Error ? error.message : 'Unknown',
    })
    return NextResponse.json<ErrorBody>(
      { success: false, error: 'Failed to resolve Civitai LoRA' },
      { status: 502 },
    )
  }
}

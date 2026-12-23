import { auth } from '@clerk/nextjs/server'
import type { Metadata } from 'next'
import { getTranslations } from 'next-intl/server'
import { z } from 'zod'

import { ROUTES } from '@/constants/routes'
import {
  PromptLibraryShell,
  type PromptTemplateListItem,
} from '@/features/prompts'
import { listRecipeSummaries } from '@/features/prompts/server'
import { redirect } from '@/i18n/navigation'
import type { AppLocale } from '@/i18n/routing'

const PromptCreateQuerySchema = z.object({
  create: z.enum(['1']).optional(),
  name: z.string().trim().max(200).optional(),
  prompt: z.string().trim().max(5000).optional(),
  negativePrompt: z.string().trim().max(1000).optional(),
  model: z.string().trim().max(100).optional(),
  provider: z.string().trim().max(100).optional(),
  outputType: z.enum(['IMAGE', 'VIDEO', 'AUDIO', 'MODEL_3D']).optional(),
  generationId: z.string().trim().max(64).optional(),
})

interface PromptsPageProps {
  params: Promise<{ locale: AppLocale }>
  searchParams: Promise<{
    create?: string
    name?: string
    prompt?: string
    negativePrompt?: string
    model?: string
    provider?: string
    outputType?: string
    generationId?: string
  }>
}

export async function generateMetadata({
  params,
}: PromptsPageProps): Promise<Metadata> {
  const { locale } = await params
  const t = await getTranslations({ locale, namespace: 'Metadata' })
  return {
    title: t('prompts.title'),
    description: t('prompts.description'),
    robots: 'noindex, nofollow',
  }
}

export default async function PromptsPage({
  params,
  searchParams,
}: PromptsPageProps) {
  const { locale } = await params
  const queryResult = PromptCreateQuerySchema.safeParse(await searchParams)
  const query = queryResult.success ? queryResult.data : undefined
  const { userId: clerkId } = await auth()
  if (!clerkId) return redirect({ href: ROUTES.SIGN_IN, locale })

  const createInitialValues = {
    name: query?.name,
    compiledPrompt: query?.prompt,
    negativePrompt: query?.negativePrompt,
    modelId: query?.model,
    provider: query?.provider,
    outputType: query?.outputType,
    parentGenerationId: query?.generationId,
  }
  const recipes = await loadTemplates(clerkId)

  return (
    <PromptLibraryShell
      locale={locale}
      recipes={recipes}
      createInitialOpen={query?.create === '1'}
      createInitialValues={createInitialValues}
    />
  )
}

async function loadTemplates(
  clerkId: string,
): Promise<PromptTemplateListItem[]> {
  const recipes = await listRecipeSummaries(clerkId, 1, 50)
  return recipes.map((recipe) => ({
    id: recipe.id,
    outputType: recipe.outputType,
    name: recipe.name,
    compiledPrompt: recipe.compiledPrompt,
    modelId: recipe.modelId,
    version: recipe.version,
    createdAt: recipe.createdAt.toISOString(),
    coverThumbnailUrl: recipe.coverThumbnailUrl,
    templateKind: recipe.templateKind,
    tagSource: recipe.tagSource,
    lora: recipe.lora,
    lastUsedAt: recipe.lastUsedAt?.toISOString() ?? null,
    isFavorite: recipe.isFavorite,
  }))
}

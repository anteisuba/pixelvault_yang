'use client'

import { useEffect, useState } from 'react'
import { useTranslations } from 'next-intl'

import { Link2Off } from '@/components/icons'
import { SITE_NAME } from '@/constants/config'
import { ROUTES } from '@/constants/routes'
import type { SharedAssistantConversationRecord } from '@/types/assistant-conversation'
import { getSharedAssistantConversationAPI } from '@/lib/api-client/assistant-conversation'
import { stripNodeReferenceMarkers } from '@/lib/assistant-conversation-messages'
import { parseMentionTokens } from '@/lib/assistant-mention'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { Markdown } from '@/components/ui/markdown'
import { Spinner } from '@/components/ui/spinner'

/** 正文里给程序看的记号（`<@kind:id>`、`[[node:…]]`）：看链接的人认不出，去掉。 */
function readableText(content: string): string {
  return parseMentionTokens(content)
    .reduce(
      (text, mention) => text.replace(mention.token, ''),
      stripNodeReferenceMarkers(content, true),
    )
    .trim()
}

/**
 * 别人分享的一段助手对话：带链接就能看，只读，没有应用外壳。
 * 文案由页面传进来：`Metadata` 不进 `(main)` 的语言包，组件里直接取会漏出键名。
 */
export function AssistantShareView({
  token,
  labels,
}: {
  token: string
  labels: Record<
    'title' | 'user' | 'assistant' | 'expiredTitle' | 'expiredHint',
    string
  >
}) {
  const tError = useTranslations('ErrorBoundary')
  const [conversation, setConversation] =
    useState<SharedAssistantConversationRecord | null>(null)
  const [expired, setExpired] = useState(false)
  const [failure, setFailure] = useState<Error | null>(null)

  useEffect(() => {
    let active = true
    void getSharedAssistantConversationAPI(token).then((result) => {
      if (!active) return
      if (result.success) setConversation(result.data)
      else if (
        result.errorCode === 'ASSISTANT_SHARE_NOT_FOUND' ||
        result.errorCode === 'VALIDATION_ERROR'
      )
        setExpired(true)
      else setFailure(new Error(result.error))
    })
    return () => {
      active = false
    }
  }, [token])

  // 链接没坏、只是没读到：交给 `[locale]/error.tsx`，那里有「重试」。
  if (failure) throw failure

  if (!conversation) {
    return (
      <main className="flex min-h-svh items-center justify-center bg-background px-4 text-muted-foreground">
        {expired ? (
          <EmptyState
            tone="error"
            icon={<Link2Off />}
            title={labels.expiredTitle}
            description={labels.expiredHint}
            action={
              <Button asChild>
                <a href={ROUTES.HOME}>{tError('home')}</a>
              </Button>
            }
          />
        ) : (
          <Spinner size="lg" />
        )}
      </main>
    )
  }

  return (
    <main className="min-h-svh bg-background px-4 py-8 text-foreground">
      <div className="mx-auto flex max-w-2xl flex-col gap-6">
        <header>
          <p className="text-2xs text-muted-foreground">{SITE_NAME}</p>
          <h1 className="text-xl font-semibold">
            {conversation.title ?? labels.title}
          </h1>
        </header>
        <ol className="flex flex-col gap-6">
          {conversation.messages.map((message, index) => {
            const isUser = message.role === 'user'
            const text = readableText(message.content)
            return (
              <li
                key={message.id ?? `${message.role}-${index}`}
                className={cn(
                  'flex flex-col gap-2 text-md',
                  isUser &&
                    'max-w-full self-end rounded-2xl rounded-tr-md bg-bubble px-3.5 py-2.5',
                )}
              >
                <span className="sr-only">
                  {isUser ? labels.user : labels.assistant}
                </span>
                {message.mediaReferences?.length ? (
                  <div className="flex flex-wrap gap-1.5">
                    {message.mediaReferences.map((reference) => (
                      <a
                        key={reference.id}
                        href={reference.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label={reference.label}
                        className="grid size-16 place-items-center overflow-hidden rounded-lg bg-muted px-1 text-center text-2xs text-muted-foreground focus-visible:shadow-focus focus-visible:outline-none"
                      >
                        {reference.thumbnailUrl ? (
                          // eslint-disable-next-line @next/next/no-img-element -- 对话里存下来的直链。
                          <img
                            src={reference.thumbnailUrl}
                            alt=""
                            loading="lazy"
                            className="size-full object-cover"
                          />
                        ) : (
                          <span className="line-clamp-3 break-all">
                            {reference.label}
                          </span>
                        )}
                      </a>
                    ))}
                  </div>
                ) : null}
                {isUser ? (
                  <p className="break-words whitespace-pre-wrap">{text}</p>
                ) : (
                  <Markdown className="message-md leading-reading">
                    {text}
                  </Markdown>
                )}
              </li>
            )
          })}
        </ol>
      </div>
    </main>
  )
}

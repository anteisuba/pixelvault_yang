import { marked } from 'marked'
import { createContext, memo, useContext, useId, useMemo } from 'react'
import ReactMarkdown, { Components } from 'react-markdown'
import remarkBreaks from 'remark-breaks'
import remarkGfm from 'remark-gfm'
import type { Root, Element } from 'hast'

import { cn } from '@/lib/utils'
import type { StreamFrame } from '@/lib/stream-text'
import { streamMarkdown } from '@/lib/stream-markdown'
import { isOwnStorageUrl } from '@/lib/video-poster'
import { streamRun } from './stream-text'
import { CodeBlock, CodeBlockCode, CodeBlockCopyButton } from './code-block'

export type MarkdownProps = {
  children: string
  id?: string
  stream?: StreamFrame | null
  className?: string
  components?: Partial<Components>
}

const BlockStream = createContext<{
  frame: StreamFrame
  offset: number
} | null>(null)

function markText() {
  return (root: Root) => {
    const visit = (parent: Root | Element) => {
      parent.children.forEach((node, i) => {
        if (node.type === 'element' && node.tagName !== 'code') visit(node)
        if (node.type !== 'text' || !node.position || !node.value.trim()) return
        parent.children[i] = {
          type: 'element',
          tagName: 'span',
          properties: {},
          position: node.position,
          children: [node],
        }
      })
    }
    visit(root)
  }
}

const StreamSpan: Components['span'] = ({ node, children }) => {
  const stream = useContext(BlockStream)
  return (
    <>
      {stream
        ? streamRun(
            children,
            stream.offset + (node?.position?.start.offset ?? 0),
            stream.frame,
          )
        : children}
    </>
  )
}

const InsideLink = createContext(false)

const LINK_TARGET = { target: '_blank', rel: 'noopener noreferrer' } as const

const MarkdownLink: Components['a'] = ({ href, title, children }) => (
  <InsideLink.Provider value>
    <a href={href} title={title} {...LINK_TARGET}>
      {children}
    </a>
  </InsideLink.Provider>
)

/**
 * 正文是模型写的，图却是一画就会去取：只画自家存储上的，别处的写成一行链接，点了才去。
 * 链接里再套一张别处的图时只留说明文字（`<a>` 里不能再有 `<a>`）。
 */
const MarkdownImage: Components['img'] = ({ src, alt }) => {
  const insideLink = useContext(InsideLink)
  const url = typeof src === 'string' ? src : ''
  if (isOwnStorageUrl(url)) {
    // eslint-disable-next-line @next/next/no-img-element -- 尺寸事先不知道，跟着正文排
    return <img src={url} alt={alt ?? ''} loading="lazy" />
  }
  const label = alt || url
  if (insideLink || !url) return <>{label}</>
  return (
    <a href={url} {...LINK_TARGET}>
      {label}
    </a>
  )
}

function parseMarkdownIntoBlocks(markdown: string) {
  const tokens = marked.lexer(markdown)
  let offset = 0
  return tokens.map(({ raw }) => {
    const start = markdown.indexOf(raw, offset)
    if (start >= 0) offset = start
    const block = { raw, offset }
    offset += raw.length
    return block
  })
}

function extractLanguage(className?: string): string {
  if (!className) return 'plaintext'
  const match = className.match(/language-(\w+)/)
  return match ? match[1] : 'plaintext'
}

/**
 * 默认的组件覆盖表。**导出是为了让调用方能在它之上叠加而不是替换掉它** ——
 * `components` prop 一旦传入就整体接管，只传自己那几个的结果是 code/pre
 * 悄悄退回裸 HTML（长提示词的横向滚动就是靠 `CodeBlock` 兜的）。
 */
export const INITIAL_COMPONENTS: Partial<Components> = {
  code: function CodeComponent({ node, className, children, ...props }) {
    const isInline =
      !node?.position?.start.line ||
      node.position.start.line === node.position.end.line

    const stream = useContext(BlockStream)
    const offset = (stream?.offset ?? 0) + (node?.position?.start.offset ?? 0)
    const code = String(children)
    const start =
      stream?.frame.text.indexOf(code.replace(/\n$/, ''), offset) ?? -1
    const display = stream
      ? streamRun(code, start < 0 ? offset : start, stream.frame)
      : children
    if (isInline) {
      return (
        <span
          className={cn(
            'rounded-sm bg-muted px-1 font-mono text-2sm',
            className,
          )}
          {...props}
        >
          {display}
        </span>
      )
    }

    const language = extractLanguage(className)

    return (
      <CodeBlock className={className}>
        {/* 长标签串 / 提示词折行（⛔ 横向滚动）；首行让到复制键下面，「已复制」不压字。 */}
        <CodeBlockCode
          code={code}
          preview={stream ? display : undefined}
          language={language}
          className="[&>pre]:whitespace-pre-wrap [&>pre]:break-words [&>pre]:pt-9"
        />
        {!stream && <CodeBlockCopyButton code={code.replace(/\n$/, '')} />}
      </CodeBlock>
    )
  },
  pre: function PreComponent({ children }) {
    return <>{children}</>
  },
}

const MemoizedMarkdownBlock = memo(
  function MarkdownBlock({
    content,
    offset,
    frame,
    components = INITIAL_COMPONENTS,
  }: {
    content: string
    offset: number
    frame?: StreamFrame
    components?: Partial<Components>
  }) {
    return (
      <BlockStream.Provider value={frame ? { frame, offset } : null}>
        <ReactMarkdown
          remarkPlugins={[remarkGfm, remarkBreaks]}
          rehypePlugins={frame ? [markText] : undefined}
          components={{
            ...components,
            // 排在调用方那张表后面：外站的图谁也不能悄悄放回来。
            a: MarkdownLink,
            img: MarkdownImage,
            ...(frame ? { span: StreamSpan } : null),
          }}
        >
          {content}
        </ReactMarkdown>
      </BlockStream.Provider>
    )
  },
  // ⚠ `components` 也要比：覆盖表晚到（正文里 `图_N` 的缩略图查回来）时只比字会让这一块永远停在旧表上。
  //   调用方负责把表 `useMemo` 钉住，流式里才不会每个字都重挂。
  function propsAreEqual(prevProps, nextProps) {
    return (
      prevProps.content === nextProps.content &&
      prevProps.frame === nextProps.frame &&
      prevProps.components === nextProps.components
    )
  },
)

MemoizedMarkdownBlock.displayName = 'MemoizedMarkdownBlock'

function MarkdownComponent({
  children,
  id,
  stream,
  className,
  components = INITIAL_COMPONENTS,
}: MarkdownProps) {
  const generatedId = useId()
  const blockId = id ?? generatedId
  const blocks = useMemo(
    () => parseMarkdownIntoBlocks(stream ? streamMarkdown(children) : children),
    [children, stream],
  )

  return (
    <div className={className}>
      {blocks.map((block, index) => (
        <MemoizedMarkdownBlock
          key={`${blockId}-block-${index}`}
          content={block.raw}
          offset={block.offset}
          frame={
            stream &&
            (block.offset + block.raw.length >
              (stream.units[0]?.start ?? children.length) ||
              index === blocks.length - 1)
              ? stream
              : undefined
          }
          components={components}
        />
      ))}
    </div>
  )
}

const Markdown = memo(MarkdownComponent)
Markdown.displayName = 'Markdown'

export { Markdown }

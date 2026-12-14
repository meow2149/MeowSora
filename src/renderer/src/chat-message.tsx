import { snapshot, call, room, run, useApp, clock } from './state'
import { tr } from '@shared/i18n'
import { isValidElement, memo, useState } from 'react'
import type { ComponentProps, ReactNode } from 'react'
import Markdown from 'react-markdown'
import type { Element, Parent, Root, RootContent } from 'hast'
import remarkGfm from 'remark-gfm'
import { cn } from 'cn'
import { toast } from 'sonner'
import { File, Reply, X } from 'lucide-react'
import { useCopy } from '@/hooks/use-copy'
import {
  Message,
  MessageAvatar,
  MessageHeader,
  MessageContent,
  MessageFooter,
} from '@/components/ui/message'
import { Bubble, BubbleContent, BubbleGroup } from '@/components/ui/bubble'
import { Code, ActivityTrace } from './chat-output'
import { Attachment, AttachmentMedia, AttachmentContent, AttachmentTitle } from '@/components/ui/attachment'
import { parseMentions } from '@shared/routing'
import type { Attachment as FileData, Profile, Message as ChatMessage, Change } from '@shared/schema'
import { Face } from './face'
import { Async, Icon, Modal } from './controls'

type ContentProps = {
  text: string
  people: Profile[]
  user: boolean
}

function MarkdownLink({ href, children }: ComponentProps<'a'>) {
  return (
    <a
      href={href}
      className="text-primary underline underline-offset-2"
      onClick={(event) => {
        event.preventDefault()

        if (href) {
          run(call('open', { target: href, action: 'url' }))
        }
      }}
    >
      {children}
    </a>
  )
}

function MarkdownImage({ alt }: ComponentProps<'img'>) {
  return <span>{alt}</span>
}

function MarkdownQuote({ children }: ComponentProps<'blockquote'>) {
  return <blockquote className="border-l-2 pl-3 text-muted-foreground">{children}</blockquote>
}

function InlineCode({ children }: ComponentProps<'code'>) {
  return <code className="rounded bg-foreground/[0.07] px-1 py-0.5 text-[0.92em]">{children}</code>
}

function MarkdownCode({ children }: ComponentProps<'pre'>) {
  if (!isValidElement<ComponentProps<'code'>>(children)) {
    return <pre>{children}</pre>
  }

  return (
    <Code
      layout="bubble"
      lang={children.props.className?.replace('language-', '') || 'text'}
      value={String(children.props.children ?? '')}
    />
  )
}

function MarkdownTable({ children }: { children?: ReactNode }) {
  return (
    <div className="min-w-0 scroll-fade-x overflow-x-auto">
      <table
        className={cn(
          'w-max min-w-full text-[13px] leading-5 tabular-nums',
          '[&_:is(th,td)]:max-w-64 [&_:is(th,td):not(:last-child)]:pr-6',
          '[&_th]:pb-1.5 [&_th]:text-start [&_th]:font-medium [&_th]:text-muted-foreground',
          '[&_tbody_tr]:border-t [&_td]:py-1.5 [&_td]:align-top [&_tr:last-child_td]:pb-0',
        )}
      >
        {children}
      </table>
    </div>
  )
}

function mentionParts(people: Profile[], text: string) {
  const parts: { value: string; mention?: boolean }[] = []
  let offset = 0

  for (const { start, end } of parseMentions(people, text).ranges) {
    if (start > offset) {
      parts.push({ value: text.slice(offset, start) })
    }

    parts.push({ value: text.slice(start, end), mention: true })
    offset = end
  }

  if (offset < text.length) {
    parts.push({ value: text.slice(offset) })
  }

  return parts
}

// Transform only Markdown prose so links and code retain their own rendering.
function rehypeMentions(people: Profile[]) {
  return function visit(parent: Parent) {
    parent.children = parent.children.flatMap<RootContent>((node) => {
      if (node.type === 'element' && !['code', 'pre', 'a'].includes(node.tagName)) {
        visit(node)
      }
      if (node.type !== 'text' || !node.value.includes('@')) {
        return node
      }

      return mentionParts(people, node.value).map(({ value, mention }) =>
        mention
          ? {
              type: 'element',
              tagName: 'span',
              properties: { 'data-slot': 'mention' },
              children: [{ type: 'text', value }],
            }
          : { type: 'text', value },
      )
    })
  }
}

// Group the parsed document so links can reference other blocks and nested lists stay intact.
function rehypeBubbles() {
  return function groupBlocks(root: Root) {
    const bubbles: Element[] = []
    let prose: Element | undefined

    for (const block of root.children) {
      if (block.type === 'doctype' || (block.type === 'text' && !block.value.trim())) {
        continue
      }

      const separate = block.type === 'element' && (block.tagName === 'pre' || block.tagName === 'table')

      if (prose && !separate) {
        prose.children.push(block)
        continue
      }

      const bubble: Element = {
        type: 'element',
        tagName: 'div',
        properties: {},
        children: [block],
      }

      bubbles.push(bubble)
      prose = separate ? undefined : bubble
    }

    root.children = bubbles
  }
}

function MessageBubble({ children, user = false }: { children?: ReactNode; user?: boolean }) {
  return (
    <Bubble
      variant="reply"
      align={user ? 'end' : 'start'}
      className="max-w-full has-data-[slot=code-block]:min-w-[min(100%,18rem)]"
    >
      <BubbleContent
        className={cn(
          'flex w-full flex-col gap-2.5 rounded-[12px] border-0 leading-5.5 wrap-anywhere select-text',
          'has-[>[data-slot=code-block]]:p-0',
          '[&_[data-slot=mention]]:text-blue-600 dark:[&_[data-slot=mention]]:text-blue-400',
        )}
      >
        {children}
      </BubbleContent>
    </Bubble>
  )
}

function Content({ text, people, user }: ContentProps) {
  if (user) {
    return (
      <MessageBubble user>
        <p className="whitespace-pre-wrap">
          {mentionParts(people, text).map(({ value, mention }, i) =>
            mention ? (
              <span key={i} data-slot="mention">
                {value}
              </span>
            ) : (
              value
            ),
          )}
        </p>
      </MessageBubble>
    )
  }

  return (
    <BubbleGroup
      className={cn(
        'gap-1.5 [&_ul]:list-disc [&_ol]:list-decimal [&_li]:ml-5 [&_li+li]:mt-1',
        '[&_h1]:text-lg [&_h2]:text-base [&_:is(h1,h2,h3,h4,h5,h6,strong)]:font-semibold',
      )}
    >
      <Markdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={
          people.length && text.includes('@') ? [[rehypeMentions, people], rehypeBubbles] : [rehypeBubbles]
        }
        components={{
          div: MessageBubble,
          a: MarkdownLink,
          img: MarkdownImage,
          blockquote: MarkdownQuote,
          code: InlineCode,
          pre: MarkdownCode,
          table: MarkdownTable,
        }}
      >
        {text}
      </Markdown>
    </BubbleGroup>
  )
}

function FileChip({ item, remove }: { item: FileData; remove?: () => void }) {
  return (
    <Attachment size="xs">
      <AttachmentMedia>
        <File />
      </AttachmentMedia>
      <AttachmentContent>
        <AttachmentTitle>
          <button
            className="max-w-52 truncate"
            onClick={() => run(call('open', { action: 'reveal', target: item.path }))}
          >
            {item.name}
          </button>
        </AttachmentTitle>
      </AttachmentContent>
      {remove && <Icon icon={X} label={tr('Remove')} onClick={remove} />}
    </Attachment>
  )
}

function MessageCopyButton({ text }: { text: string }) {
  const { copy, icon, label, announcement } = useCopy(text)

  return (
    <>
      <Icon size="icon-xs" icon={icon} label={label} tooltipSide="bottom" onClick={() => void copy()} />
      <span aria-live="polite" className="sr-only">
        {announcement}
      </span>
    </>
  )
}

const MessageRow = memo(function MessageRow({
  message,
  people,
  reply,
}: {
  message: ChatMessage
  people: Profile[]
  reply: (message: ChatMessage) => void
}) {
  const [change, setChange] = useState<Change>()

  const data = useApp(snapshot)
  const user = !message.bot
  const bot = data.profiles.find((profile) => profile.id === message.bot)
  const group = room().owner.kind === 'group'

  const task = data.tasks.find((candidate) => candidate.id === message.task)
  const paused = task && data.tasks.some((t) => t.id === task.root && t.status === 'Paused')
  const status = paused && message.status ? 'Paused' : message.status
  // The model can still recover from an intermediate error while a turn is active.
  const error = message.status ? undefined : message.error
  const cancelled = user && task && ['Cancelled', 'Interrupted'].includes(task.status) && !task.started

  const quoted = useApp((s) =>
    message.reply ? s.messages.find((candidate) => candidate.id === message.reply) : undefined,
  )

  return (
    <Message align={user ? 'end' : 'start'} className="items-start pb-7">
      {bot && group && (
        <MessageAvatar>
          <Face
            variant="message"
            value={bot.avatar}
            size={36}
            mood={error ? 'Failed' : status}
            working={!!status && status !== 'Paused'}
          />
        </MessageAvatar>
      )}
      <MessageContent
        className={cn('relative max-w-[720px] gap-1', user && 'items-end', !user && group && 'gap-0.5')}
      >
        {!user && group && (
          <MessageHeader className="gap-2 px-0 leading-4 font-normal">
            <span className="truncate">{message.name}</span>
            {message.conclusion && <span className="shrink-0">{tr('Summary')}</span>}
          </MessageHeader>
        )}
        {quoted && (
          <p className="max-w-full truncate border-l-2 px-2.5 text-xs leading-5 text-muted-foreground">
            {quoted.bot ? quoted.name : tr('You')} — {quoted.text}
          </p>
        )}
        {message.attachments?.map((item) => (
          <FileChip key={item.id} item={item} />
        ))}
        {!user && (
          <ActivityTrace
            steps={message.trace}
            folder={task?.folder}
            status={status}
            showChange={(id) => run(call('change', id), setChange)}
          />
        )}
        {message.text && <Content text={message.text} people={people} user={user} />}
        {cancelled && (
          <span className="px-3 text-xs leading-5 text-muted-foreground">
            {tr('{status} before sending', { status: tr(task.status) })}
          </span>
        )}
        {user && task?.status === 'Queued' && (
          <span className="flex items-center gap-1 px-2 text-xs leading-5 text-muted-foreground">
            {tr('Queued')}
            <Icon
              label={tr('Cancel queued message')}
              icon={X}
              className="size-5"
              onClick={() => run(call('control', { id: task.id, op: 'stop' }))}
            />
          </span>
        )}
        {error && (
          <p className="text-[13px] leading-5 wrap-anywhere text-destructive select-text">{tr(error)}</p>
        )}
        {!message.status && (
          <MessageFooter
            className={cn(
              'absolute top-full mt-1 h-6 w-max gap-2 font-normal opacity-0 transition-opacity group-hover/message:opacity-100 focus-within:opacity-100 motion-reduce:transition-none',
              user ? 'right-0' : 'left-0 pl-0',
            )}
          >
            {(!error || message.text) && (
              <span className="-ml-1.5 flex items-center gap-0.5 *:focus-visible:ring-2 *:focus-visible:ring-inset">
                <MessageCopyButton text={message.text} />
                <Icon
                  size="icon-xs"
                  icon={Reply}
                  label={tr('Reply')}
                  tooltipSide="bottom"
                  onClick={() => reply(message)}
                />
              </span>
            )}
            <time
              className="whitespace-nowrap tabular-nums"
              dateTime={new Date(message.time).toISOString()}
            >
              {clock(message.time)}
            </time>
          </MessageFooter>
        )}
        {change && (
          <Modal title={tr('File changes')} close={() => setChange(undefined)} className="sm:max-w-2xl">
            <p className="text-xs break-all">{change.path}</p>
            <Code lang="diff" value={change.diff} />
            <Async
              variant="outline"
              disabled={change.restored}
              onClick={async () => {
                await call('restore', change.id)
                setChange(undefined)
                toast.success(tr('Restored'))
              }}
            >
              {change.restored ? tr('Restored') : tr('Restore previous version')}
            </Async>
          </Modal>
        )}
      </MessageContent>
    </Message>
  )
})

export { FileChip, MessageRow }

import { snapshot, call, room, run, useApp, reload, clock } from './state'
import { tr } from '@shared/i18n'
import { memo, useState } from 'react'
import type { ReactElement, ReactNode } from 'react'
import Markdown from 'react-markdown'
import type { Parent, RootContent } from 'hast'
import remarkGfm from 'remark-gfm'
import { cn } from 'cn'
import { toast } from 'sonner'
import { Copy, File, Pencil, Reply, RotateCcw, Trash2, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import {
  Message,
  MessageAvatar,
  MessageHeader,
  MessageContent,
  MessageFooter,
} from '@/components/ui/message'
import { Bubble, BubbleContent } from '@/components/ui/bubble'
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

function MarkdownCode({ children }: { children?: ReactNode }) {
  const code = children as ReactElement<{ className?: string; children: string }>

  return (
    <Code
      lang={code.props.className?.replace('language-', '') || 'text'}
      value={String(code.props.children)}
    />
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
              properties: {
                'data-slot': 'mention',
                className: ['text-blue-600', 'dark:text-blue-400'],
              },
              children: [{ type: 'text', value }],
            }
          : { type: 'text', value },
      )
    })
  }
}

function Content({ text, people, user }: ContentProps) {
  if (user) {
    return (
      <p className="text-[14px] leading-[1.6] whitespace-pre-wrap wrap-anywhere select-text">
        {mentionParts(people, text).map(({ value, mention }, i) =>
          mention ? (
            <span key={i} data-slot="mention" className="text-blue-400 dark:text-blue-700">
              {value}
            </span>
          ) : (
            value
          ),
        )}
      </p>
    )
  }

  return (
    <div className="min-w-0 select-text text-[14px] leading-[1.65] wrap-anywhere [&_p+p]:mt-2.5 [&_ul]:list-disc [&_ol]:list-decimal [&_li]:ml-5 [&_h1]:text-xl [&_h2]:text-lg [&_h3]:font-semibold [&_a]:text-primary [&_a]:underline [&_p_code]:rounded [&_p_code]:bg-foreground/[0.07] [&_p_code]:px-1 [&_[data-slot=code-block]]:my-3 [&_table]:block [&_table]:overflow-auto [&_td]:border [&_td]:p-2 [&_th]:border [&_th]:p-2">
      <Markdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={people.length && text.includes('@') ? [[rehypeMentions, people]] : []}
        components={{
          a: ({ href, children }) => (
            <a
              href={href}
              onClick={(e) => {
                e.preventDefault()

                if (href) {
                  run(call('open', { target: href, action: 'url' }))
                }
              }}
            >
              {children}
            </a>
          ),

          img: ({ alt }) => <span>{alt}</span>,
          pre: MarkdownCode,
        }}
      >
        {text}
      </Markdown>
    </div>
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

const MessageRow = memo(function MessageRow({
  message,
  people,
  reply,
}: {
  message: ChatMessage
  people: Profile[]
  reply: (message: ChatMessage) => void
}) {
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState(message.text)
  const [change, setChange] = useState<Change>()

  const data = useApp(snapshot)
  const user = !message.bot
  const bot = data.profiles.find((profile) => profile.id === message.bot)
  const group = room().owner.kind === 'group'

  const task = data.tasks.find((candidate) => candidate.id === message.task)
  const paused = task && data.tasks.some((t) => t.id === task.root && t.status === 'Paused')
  const status = paused && message.status ? 'Paused' : message.status
  const cancelled = user && task && ['Cancelled', 'Interrupted'].includes(task.status) && !task.started

  const quoted = useApp((s) =>
    message.reply ? s.messages.find((candidate) => candidate.id === message.reply) : undefined,
  )

  return (
    <Message align={user ? 'end' : 'start'} className="items-start pb-7">
      {bot && group && (
        <MessageAvatar>
          <Face variant="message" value={bot.avatar} size={32} mood={message.error ? 'Failed' : status} />
        </MessageAvatar>
      )}
      <MessageContent className={cn('relative gap-1', user && 'items-end')}>
        {!user && group && (
          <MessageHeader className="gap-2">
            <span className="truncate text-sm font-semibold text-foreground">{message.name}</span>
            {message.conclusion && (
              <span className="shrink-0 text-xs text-muted-foreground">{tr('Summary')}</span>
            )}
          </MessageHeader>
        )}
        {quoted && (
          <p className="max-w-full truncate border-l-2 border-primary pl-2 text-xs text-muted-foreground">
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
        {editing ? (
          <div className="flex w-[min(300px,100%)] flex-col gap-2">
            <Textarea value={text} onChange={(e) => setText(e.target.value)} />
            <div className="flex gap-2">
              <Button size="sm" variant="outline" onClick={() => setEditing(false)}>
                {tr('Cancel')}
              </Button>
              <Async
                onClick={async () => {
                  await call('editMessage', { id: message.id, text })
                  setEditing(false)
                  await reload()
                }}
              >
                {tr('Save edit')}
              </Async>
            </div>
          </div>
        ) : (
          message.text && (
            <Bubble
              variant={user ? 'default' : 'reply'}
              align={user ? 'end' : 'start'}
              className={
                user
                  ? 'max-w-[85%]'
                  : 'max-w-[min(100%,max(720px,70%),1200px)] has-data-[slot=code-block]:w-full'
              }
            >
              <BubbleContent className="w-full rounded-[20px] border-0 px-3 py-2">
                <Content text={message.text} people={people} user={user} />
              </BubbleContent>
            </Bubble>
          )
        )}
        {cancelled && (
          <span className="text-xs text-muted-foreground">
            {tr('{status} before sending', { status: tr(task.status) })}
          </span>
        )}
        {user && task?.status === 'Queued' && (
          <span className="flex items-center gap-1 text-xs text-muted-foreground">
            {tr('Queued')}
            <Icon
              label={tr('Cancel queued message')}
              icon={X}
              className="size-5"
              onClick={() => run(call('control', { id: task.id, op: 'stop' }))}
            />
          </span>
        )}
        {message.error && (
          <div className="flex flex-col items-start gap-2 text-sm break-all text-destructive select-text">
            {tr(message.error)}
            {task && task.status !== 'Completed' && (
              <Button size="sm" variant="outline" onClick={() => run(call('retry', message.id))}>
                {tr('Retry')}
              </Button>
            )}
          </div>
        )}
        {!message.status && !editing && (
          <MessageFooter
            className={cn(
              'absolute top-full mt-1 flex h-6 w-max max-w-none items-center gap-1 px-1 text-xs font-normal text-muted-foreground opacity-0 transition-opacity group-hover/message:opacity-100 focus-within:opacity-100 motion-reduce:transition-none',
              user ? 'right-0' : 'left-0',
            )}
          >
            <time className="mr-1 whitespace-nowrap" dateTime={new Date(message.time).toISOString()}>
              {clock(message.time)}
            </time>
            <span className="flex items-center gap-0.5">
              <Icon
                size="icon-xs"
                icon={Copy}
                label={tr('Copy')}
                onClick={() =>
                  run(navigator.clipboard.writeText(message.text), () => toast.success(tr('Copied')))
                }
              />
              <Icon size="icon-xs" icon={Reply} label={tr('Reply')} onClick={() => reply(message)} />
              {user ? (
                <Icon size="icon-xs" icon={Pencil} label={tr('Edit')} onClick={() => setEditing(true)} />
              ) : (
                message.task &&
                !message.error &&
                !task?.parent &&
                !data.tasks.some((task) => task.parent === message.task) && (
                  <Icon
                    size="icon-xs"
                    icon={RotateCcw}
                    label={tr('Regenerate')}
                    onClick={() => run(call('retry', message.id))}
                  />
                )
              )}
              <Icon
                size="icon-xs"
                icon={Trash2}
                label={tr('Delete message')}
                onClick={() => run(call('deleteMessage', message.id), reload)}
              />
            </span>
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

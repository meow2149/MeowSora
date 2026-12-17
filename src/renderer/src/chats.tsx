import type { Task, Attachment as FileData, Profile, Message as ChatMessage } from '@shared/schema'
import { activeTask, maxAttachmentBytes, maxAttachmentCount } from '@shared/schema'
import { groupMembers, routeMessage, skillToken } from '@shared/routing'
import { tr } from '@shared/i18n'
import { useCallback, useRef, useState, useEffect, useLayoutEffect, useMemo } from 'react'
import type { KeyboardEvent, RefObject } from 'react'
import { cn } from 'cn'
import { toast } from 'sonner'
import {
  ArrowUp,
  Folder,
  FolderOpen,
  Pencil,
  Plus,
  Square,
  Trash2,
  X,
  History,
  Ellipsis,
  PanelLeft,
  Users,
  PanelRight,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  MessageScrollerProvider,
  MessageScroller,
  MessageScrollerViewport,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerButton,
  useMessageScroller,
} from '@/components/ui/message-scroller'
import { InputGroup, InputGroupAddon, InputGroupTextarea } from '@/components/ui/input-group'
import { ProfileFace } from './face'
import { Icon, Menu, Navigation, titleBar } from './controls'
import { api, call, edit, patch, room, run, useApp, page, newChat, chatTitle, description } from './state'
import { FileChip, MessageRow } from './chat-message'
import { SignIn } from './account-settings'

type Draft = {
  text: string
  files: FileData[]
  reply?: string
}

function EmptyChat() {
  const { thread, owner, data } = room()

  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 px-6 pb-3 text-center">
      <ProfileFace profile={owner} profiles={data.profiles} size={96} />
      <h1 className="max-w-full truncate text-[24px] font-semibold tracking-tight">{owner.name}</h1>
      {data.codex.status !== 'ready' ? (
        <SignIn />
      ) : (
        <p className="line-clamp-3 max-w-md text-sm wrap-anywhere text-muted-foreground">
          {owner.kind === 'group'
            ? tr('{count} members', { count: owner.members.length }) + ' · ' + tr(owner.mode)
            : description(owner) || chatTitle(thread.title)}
        </p>
      )}
    </div>
  )
}

function readDraft(thread: string): Draft {
  const saved = sessionStorage.getItem('draft:' + thread)

  if (saved) {
    return JSON.parse(saved)
  }

  return { text: '', files: [] }
}

function writeDraft(thread: string, changes: Partial<Draft>) {
  const next = { ...readDraft(thread), ...changes }

  if (!next.text && !next.files.length && !next.reply) {
    sessionStorage.removeItem('draft:' + thread)
  } else {
    sessionStorage.setItem('draft:' + thread, JSON.stringify(next))
  }

  return next
}

function useGroupMentions(
  owner: Profile,
  profiles: Profile[],
  text: string,
  input: RefObject<HTMLTextAreaElement | null>,
  reply?: ChatMessage,
) {
  // Keep the roster stable while typing so past messages don't reparse their Markdown.
  const people = useMemo(() => groupMembers(owner, profiles), [owner, profiles])
  const { ranges, recipients } = useMemo(
    () => routeMessage(owner, people, text, reply),
    [owner, people, text, reply],
  )

  useLayoutEffect(() => {
    // Electron supports native highlights inside textareas. Keep editing, IME and scrolling native.
    const field = input.current as
      | (HTMLTextAreaElement & {
          createValueRange(start: number, end: number): AbstractRange & { disconnect(): void }
        })
      | null

    if (!field?.createValueRange || !ranges.length) {
      return
    }

    const highlight = new Highlight()
    const marks = ranges.map(({ start, end }) => field.createValueRange(start, end))

    for (const range of marks) {
      highlight.add(range)
    }

    CSS.highlights.set('member-mention', highlight)

    return () => {
      CSS.highlights.delete('member-mention')

      for (const range of marks) {
        range.disconnect()
      }
    }
  }, [ranges, input])

  return { people, recipients }
}

function ChatHeader({ active }: { active?: Task }) {
  const { data, owner, thread } = room()

  const sidebar = useApp((s) => s.sidebar)
  const detail = useApp((s) => s.detail)

  const group = owner.kind === 'group'

  function pickFolder() {
    return run(call('pick', 'folder'), ([folder]) => {
      if (folder) {
        run(call('profile', { ...owner, folder }))
      }
    })
  }

  const subtitle = group ? tr('{count} members', { count: owner.members.length }) : chatTitle(thread.title)

  return (
    <header className={cn(titleBar, 'gap-2 px-3', !sidebar && api.platform === 'darwin' && 'pl-6')}>
      {!sidebar && (
        <>
          <Icon
            size="icon-sm"
            label={tr('Show sidebar')}
            icon={PanelLeft}
            onClick={() => patch({ sidebar: true })}
          />
          <Navigation />
        </>
      )}
      <button
        className="flex min-w-0 items-center gap-2 text-left"
        onClick={() => patch({ detail: detail === 'info' ? undefined : 'info' })}
      >
        <ProfileFace profile={owner} profiles={data.profiles} size={24} mood={active?.status} />
        <span className="flex min-w-0 items-baseline gap-2">
          <strong className="min-w-0 truncate text-sm font-semibold">{owner.name}</strong>
          <span className="truncate text-xs text-muted-foreground">
            {active ? tr(active.status) : subtitle}
          </span>
        </span>
      </button>
      <div className="ml-auto flex shrink-0 items-center gap-[3px]">
        <Icon size="icon-sm" label={tr('New chat')} icon={Plus} onClick={newChat} />
        <Icon
          size="icon-sm"
          label={tr('Chat history')}
          icon={History}
          active={detail === 'sessions'}
          onClick={() => patch({ detail: detail === 'sessions' ? undefined : 'sessions' })}
        />
        <Icon
          size="icon-sm"
          label={tr('Project files')}
          icon={FolderOpen}
          active={detail === 'files'}
          onClick={() => patch({ detail: detail === 'files' ? undefined : 'files' })}
        />
        <Icon
          size="icon-sm"
          label={tr('Details')}
          icon={PanelRight}
          active={detail === 'info'}
          onClick={() => patch({ detail: detail === 'info' ? undefined : 'info' })}
        />
        <Menu
          items={[
            {
              label: group ? tr('Group settings') : tr('Bot settings'),
              icon: group ? Users : Pencil,
              action: () => edit(owner),
            },
            {
              label: tr('Change folder'),
              icon: Folder,
              action: pickFolder,
            },
            'line',
            {
              label: tr('Delete chat'),
              icon: Trash2,
              danger: true,
              action: () => {
                if (confirm(tr('Delete this chat and its history?'))) {
                  run(call('deleteThread', thread.id))
                }
              },
            },
          ]}
        >
          <Button
            variant="ghost"
            size="icon-sm"
            className="text-muted-foreground"
            aria-label={tr('Chat menu')}
          >
            <Ellipsis />
          </Button>
        </Menu>
      </div>
    </header>
  )
}

function ChatMessages({
  messages,
  people,
  reply,
}: {
  messages: ChatMessage[]
  people: Profile[]
  reply: (message: ChatMessage) => void
}) {
  const { scrollToEnd } = useMessageScroller()
  const previousCount = useRef(messages.length)

  useLayoutEffect(() => {
    const start = previousCount.current
    previousCount.current = messages.length

    // A send can arrive in the same render as the first bot update. Only a new
    // outgoing message should resume following after the reader scrolls away.
    if (messages.length > start && messages.slice(start).some((message) => !message.bot)) {
      scrollToEnd()
    }
  }, [messages, scrollToEnd])

  return (
    <MessageScroller className="flex-1">
      <MessageScrollerViewport className="scrollbar-gutter-both pt-2 pb-6">
        <MessageScrollerContent className="mx-auto w-full max-w-(--conversation-width) gap-0">
          {messages.map((message) => (
            <MessageScrollerItem
              key={message.id}
              id={'message-' + message.id}
              messageId={message.id}
              className="pt-3"
            >
              <MessageRow message={message} people={people} reply={reply} />
            </MessageScrollerItem>
          ))}
        </MessageScrollerContent>
      </MessageScrollerViewport>
      <MessageScrollerButton />
    </MessageScroller>
  )
}

function Chat({ docked }: { docked: boolean }) {
  const { data, owner, thread } = room()

  const messages = useApp((s) => s.messages)
  const sidebar = useApp((s) => s.sidebar)
  const draftId = useApp((s) => s.thread)

  const [draft, setDraft] = useState(() => readDraft(draftId))

  const { text, files } = draft
  const quote = messages.find((message) => message.id === draft.reply)

  const [wrapped, setWrapped] = useState(false)

  const expanded = wrapped || text.includes('\n') || files.length > 0

  const saveDraft = useCallback(
    (changes: Partial<Draft>) => {
      if (changes.text === '') {
        setWrapped(false)
      }

      setDraft(writeDraft(draftId, changes))
    },
    [draftId],
  )

  const [highlightIndex, setHighlightIndex] = useState(0)
  const [dismissed, setDismissed] = useState(false)
  const [caret, setCaret] = useState(text.length)
  const [drag, setDrag] = useState(false)
  const [busy, setBusy] = useState(false)

  const input = useRef<HTMLTextAreaElement>(null)
  const watchWrap = !expanded && text.length > 0

  useEffect(() => {
    if (!watchWrap || !input.current) {
      return
    }

    // Keep the expanded layout until the draft is cleared, even when the wider line fits again.
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.height > 20) {
        setWrapped(true)
      }
    })

    observer.observe(input.current)

    return () => observer.disconnect()
  }, [watchWrap])

  const replyTo = useCallback(
    (value: ChatMessage) => {
      saveDraft({ reply: value.id })
      input.current?.focus()
    },
    [saveDraft],
  )

  const running = data.tasks.filter(
    (task) => task.thread === thread.id && task.id === task.root && activeTask(task.status),
  )
  const active = running[0]

  const group = owner.kind === 'group'
  const { people, recipients } = useGroupMentions(owner, data.profiles, text, input, quote)
  const members = people.map((member) => member.name)
  const manual = group && owner.mode === 'Manual' && recipients.length === 0

  const signedIn = data.codex.status === 'ready'
  const catalogUnavailable = signedIn && !data.codex.models.length
  const unavailable =
    signedIn &&
    recipients.find((bot) => {
      const model = bot.model || data.prefs.model

      return catalogUnavailable || (model && !data.codex.models.some((item) => item.id === model))
    })

  const botWithMissingModel =
    !catalogUnavailable && unavailable && unavailable.model ? unavailable : undefined

  function change(v: string, cursor = v.length) {
    saveDraft({ text: v })
    setHighlightIndex(0)
    setDismissed(false)
    setCaret(cursor)
  }

  const shortcuts = [
    ...(group ? [...members, 'everyone'].map((x) => '@' + x) : []),
    ...data.skills.filter((skill) => skill.enabled).map((skill) => '/' + skill.name),
  ]

  const prefix = text.slice(0, caret)
  const skill = skillToken(people, prefix)
  const partial = skill?.end === caret ? '/' + skill.name : prefix.match(/(?:^|\s)(@[^@/\n]*)$/)?.[1]

  const matches =
    partial && !dismissed ? shortcuts.filter((x) => x.toLowerCase().startsWith(partial.toLowerCase())) : []

  const highlighted = matches[highlightIndex] ?? matches[0]

  useEffect(() => {
    if (highlighted) {
      document.getElementById('suggestion-' + highlightIndex)?.scrollIntoView({ block: 'nearest' })
    }
  }, [highlightIndex, highlighted])

  function complete(value: string) {
    if (!partial) {
      return
    }

    const completed = prefix.slice(0, -partial.length) + value + ' '

    change(completed + text.slice(caret), completed.length)
    input.current?.focus()
    requestAnimationFrame(() => input.current?.setSelectionRange(completed.length, completed.length))
  }

  function add(item: FileData) {
    const old = readDraft(thread.id)

    if (old.files.length >= maxAttachmentCount) {
      throw Error(tr('Up to 20 files per message.'))
    }

    saveDraft({ files: [...old.files, item] })
  }

  async function upload(list: FileList) {
    for (const f of Array.from(list)) {
      if (f.size > maxAttachmentBytes) {
        throw Error(tr('File exceeds 25 MB.'))
      }

      const value = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()

        reader.onload = () => resolve(String(reader.result).split(',')[1])
        reader.onerror = reject
        reader.readAsDataURL(f)
      })

      add(
        await call('attach', {
          data: value,
          mime: f.type,
          name: f.name,
          path: '',
        }),
      )
    }
  }

  async function send() {
    if (busy || empty || !signedIn) {
      return
    }
    if (draft.reply && !quote) {
      return
    }

    if (manual) {
      toast.message(tr('Mention a member or reply to their message.'))

      return
    }

    if (catalogUnavailable) {
      page('Account & model')

      return
    }
    if (unavailable) {
      toast.error(tr('Model unavailable. Choose another model before sending.'))

      return
    }

    setBusy(true)

    try {
      await call('send', {
        thread: thread.id,
        text,
        reply: quote?.id,
        files: files.map((f) => f.id),
      })

      const latest = readDraft(thread.id)

      // The user may have replaced an attachment while the request was in flight.
      const sameFiles =
        latest.files.length === files.length &&
        latest.files.every((file, index) => file.id === files[index].id)

      if (latest.text === text && latest.reply === draft.reply && sameFiles) {
        saveDraft({
          text: '',
          files: [],
          reply: undefined,
        })
        setCaret(0)
      }
    } finally {
      setBusy(false)
    }
  }

  const empty = !text.trim() && !files.length
  const cannotSend = !signedIn || manual || !!unavailable || (!!draft.reply && !quote)

  function stop() {
    run(Promise.all(running.map((task) => call('control', { id: task.id, op: 'stop' }))))
  }

  function handleKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.nativeEvent.isComposing) {
      return
    }

    if (
      matches.length &&
      !e.shiftKey &&
      ['ArrowUp', 'ArrowDown', 'Enter', 'Tab', 'Escape'].includes(e.key)
    ) {
      e.preventDefault()

      if (e.key === 'Escape') {
        setDismissed(true)
      } else if (e.key === 'Enter' || e.key === 'Tab') {
        complete(highlighted)
      } else {
        setHighlightIndex(
          (matches.indexOf(highlighted) + (e.key === 'ArrowUp' ? -1 : 1) + matches.length) % matches.length,
        )
      }

      return
    }

    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      run(send())
    }
  }

  async function pickFiles() {
    const paths = await call('pick', 'files')

    for (const path of paths) {
      add(
        await call('attach', {
          path,
          name: path.split(/[\\/]/).at(-1) ?? path,
          data: '',
          mime: '',
        }),
      )
    }
  }

  return (
    <main
      className={cn(
        'relative flex min-w-0 flex-1 flex-col bg-chrome',
        drag &&
          'z-10 after:pointer-events-none after:absolute after:inset-0 after:ring-2 after:ring-primary after:ring-inset',
      )}
      onDragOver={(e) => {
        e.preventDefault()

        if (e.dataTransfer.types.includes('Files')) {
          setDrag(true)
        }
      }}
      onDragLeave={() => setDrag(false)}
      onDrop={(e) => {
        e.preventDefault()
        setDrag(false)
        run(upload(e.dataTransfer.files))
      }}
    >
      <ChatHeader active={active} />
      <div
        className={cn(
          '@container flex min-h-0 flex-1 flex-col overflow-hidden bg-workspace [--face-edge:var(--workspace)]',
          '[--conversation-width:min(var(--container-4xl),100cqw_-_1.5rem)]',
          !sidebar && 'rounded-l-[14px]',
          !docked && 'rounded-r-[14px]',
        )}
      >
        {messages.length ? (
          <MessageScrollerProvider autoScroll>
            <ChatMessages messages={messages} people={people} reply={replyTo} />
          </MessageScrollerProvider>
        ) : (
          <EmptyChat />
        )}
        <div className="relative mx-auto w-full max-w-(--conversation-width) shrink-0 pb-1.5">
          {!!matches.length && (
            <div
              role="listbox"
              id="suggestions"
              aria-label={tr('Suggestions')}
              className="absolute bottom-full left-0 z-10 mb-1 flex max-h-[min(30vh,240px)] max-w-[90%] min-w-56 flex-col overflow-auto rounded-xl border bg-popover p-1 shadow-lg"
            >
              {matches.map((x, i) => (
                <button
                  key={x}
                  role="option"
                  id={'suggestion-' + i}
                  aria-selected={highlighted === x}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => complete(x)}
                  onMouseMove={() => setHighlightIndex(i)}
                  className={cn(
                    'shrink-0 truncate rounded-lg px-3 py-2 text-left',
                    highlighted === x && 'bg-accent',
                  )}
                >
                  {x}
                </button>
              ))}
            </div>
          )}
          {!signedIn && !!messages.length && (
            <div className="mb-2 flex flex-wrap items-center justify-center gap-2">
              <SignIn />
            </div>
          )}
          {unavailable && (
            <button
              className="mb-2 text-left text-xs text-destructive hover:underline"
              onClick={() => (botWithMissingModel ? edit(botWithMissingModel) : page('Account & model'))}
            >
              {botWithMissingModel
                ? tr('Model unavailable. Change the model for {name}.', { name: botWithMissingModel.name })
                : tr('Model unavailable. Check your account and default model.')}
            </button>
          )}
          {draft.reply && !quote && (
            <button
              className="mb-2 text-xs text-destructive"
              onClick={() => saveDraft({ reply: undefined })}
            >
              {tr('Original message unavailable · Remove reply')}
            </button>
          )}
          {quote && (
            <div className="mx-2.5 mb-1.5 flex items-center gap-2 rounded-xl border border-pane-divider bg-surface py-1.5 pr-2 pl-3 text-xs text-muted-foreground">
              <span className="flex-1 truncate">
                {quote.bot ? quote.name : tr('You')} — {quote.text}
              </span>
              <Icon icon={X} label={tr('Cancel reply')} onClick={() => saveDraft({ reply: undefined })} />
            </div>
          )}
          <InputGroup
            className={cn(
              'grid h-auto cursor-text border-composer-border bg-surface px-2.5 focus-within:border-muted-foreground/75! focus-within:ring-0! dark:bg-surface',
              expanded
                ? 'min-h-24 grid-cols-1 gap-1 rounded-[14px] py-2.5'
                : 'min-h-12 grid-cols-[1.75rem_minmax(0,1fr)_auto] gap-2 rounded-3xl py-2',
            )}
            onMouseDown={(e) => {
              if (e.target === e.currentTarget) {
                e.preventDefault()
                input.current?.focus()
              }
            }}
          >
            {!!files.length && (
              <div className="flex max-h-28 min-w-0 flex-wrap gap-2 overflow-auto">
                {files.map((f) => (
                  <FileChip
                    key={f.id}
                    item={f}
                    remove={() => saveDraft({ files: files.filter((v) => v.id !== f.id) })}
                  />
                ))}
              </div>
            )}
            <InputGroupTextarea
              readOnly={busy}
              ref={input}
              aria-label={tr('Message')}
              rows={1}
              className={cn(
                'max-h-[33dvh] min-w-0 overflow-y-auto overscroll-contain text-[15px] leading-5 md:text-[15px] [&::highlight(member-mention)]:text-blue-600 dark:[&::highlight(member-mention)]:text-blue-400',
                !expanded && 'col-start-2 row-start-1 min-h-7 px-0 py-1',
                expanded && (files.length ? 'min-h-7 p-1' : 'min-h-12 px-1 pt-0.5 pb-2'),
              )}
              aria-autocomplete="list"
              aria-controls={matches.length ? 'suggestions' : undefined}
              aria-activedescendant={
                matches.length ? 'suggestion-' + matches.indexOf(highlighted) : undefined
              }
              onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
              placeholder={
                manual
                  ? tr('Mention a member or reply to a message…')
                  : tr('Message {name}…', { name: owner.name })
              }
              value={text}
              onChange={(e) => change(e.target.value, e.target.selectionStart)}
              onPaste={(e) => {
                if (e.clipboardData.files.length) {
                  e.preventDefault()
                  run(upload(e.clipboardData.files))
                }
              }}
              onKeyDown={handleKeyDown}
            />
            <InputGroupAddon align="block-end" className={expanded ? 'justify-between p-0' : 'contents'}>
              <Icon
                label={tr('Attach files')}
                icon={Plus}
                size="icon-sm"
                className="col-start-1 row-start-1 rounded-full bg-foreground/5 hover:bg-foreground/10 hover:text-foreground dark:bg-foreground/[0.06] dark:hover:bg-foreground/10 [&_svg]:stroke-2"
                onClick={() => run(pickFiles())}
              />
              <div className="col-start-3 row-start-1 flex items-center gap-1">
                {active && (
                  <Button
                    aria-label={tr('Stop')}
                    className="rounded-full bg-foreground text-background hover:bg-foreground/85"
                    size="icon-sm"
                    onClick={stop}
                  >
                    <Square className="size-3.5" fill="currentColor" />
                  </Button>
                )}
                {(!active || !empty) && (
                  <Button
                    aria-label={tr('Send')}
                    disabled={busy || empty || cannotSend}
                    className="rounded-full bg-foreground text-background hover:bg-foreground/85 disabled:opacity-50 [&_svg]:stroke-2"
                    size="icon-sm"
                    onClick={() => run(send())}
                  >
                    <ArrowUp />
                  </Button>
                )}
              </div>
            </InputGroupAddon>
          </InputGroup>
        </div>
      </div>
    </main>
  )
}

export { Chat }

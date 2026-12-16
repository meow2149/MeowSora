import { tr, locale } from '@shared/i18n'
import { useState } from 'react'
import { motion } from 'motion/react'
import { cn } from 'cn'
import {
  Archive,
  ArchiveRestore,
  Bot,
  ChartNoAxesColumn,
  Copy,
  Ellipsis,
  ListChecks,
  PanelLeft,
  Pin,
  PinOff,
  Plus,
  Search,
  Settings2,
  Settings,
  Trash2,
  Users,
  Blocks,
  Brain,
  BookOpen,
  ChevronLeft,
  SquarePen,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Kbd } from '@/components/ui/kbd'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import type { Profile } from '@shared/schema'
import { Icon, Menu, Navigation, titleBar } from './controls'
import type { Choice } from './controls'
import {
  api,
  call,
  edit,
  key,
  newChat,
  openChat,
  page,
  patch,
  room,
  run,
  time,
  clock,
  useApp,
} from './state'
import { ProfileFace } from './face'
import { randomAvatar } from '@shared/avatar'
import { create } from './profiles'
import { CodexQuota } from './codex-quota'
import { activeTask } from '@shared/schema'

function actions(profile: Profile): Choice[] {
  return [
    {
      label: tr(profile.kind === 'bot' ? 'Edit bot' : 'Edit group'),
      icon: Settings2,
      action: () => edit(profile),
    },
    {
      label: profile.pinned ? tr('Unpin') : tr('Pin'),
      icon: profile.pinned ? PinOff : Pin,
      action: () => run(call('profile', { ...profile, pinned: !profile.pinned })),
    },
    {
      label: tr('Duplicate'),
      icon: Copy,
      action: () =>
        edit({
          ...profile,
          id: crypto.randomUUID(),
          name: tr('{name} copy', { name: profile.name }),
          avatar: randomAvatar(),
          pinned: false,
          archived: false,
          rank: Date.now(),
        }),
    },
    profile.id !== 'main' && {
      label: profile.archived ? tr('Unarchive') : tr('Archive'),
      icon: profile.archived ? ArchiveRestore : Archive,
      action: () => run(call('profile', { ...profile, archived: !profile.archived })),
    },
    profile.id !== 'main' && {
      label: tr('Delete'),
      icon: Trash2,
      danger: true,
      action: () => {
        if (confirm(tr('Delete {name} and its chats?', { name: profile.name }))) {
          run(call('remove', profile.id))
        }
      },
    },
  ]
}

function recent(stamp: number) {
  const date = new Date(stamp)

  return date.toDateString() === new Date().toDateString()
    ? clock(stamp)
    : date.toLocaleDateString(locale, { month: 'short', day: 'numeric' })
}

const railWidth = 52
const edge = 4
const minChatWidth = 460

const destinations = [
  ['Agents', Bot],
  ['Tasks', ListChecks],
  ['Skills', BookOpen],
  ['MCP', Blocks],
  ['Memory', Brain],
  ['Usage', ChartNoAxesColumn],
  ['General', Settings],
] as const

function ToolRail() {
  const current = useApp((s) => s.page)

  const settingsShortcut = key + ','
  const destination = destinations.find(([id]) => id === current)
  const active = current ? (destination?.[0] ?? 'General') : 'Agents'

  const running = useApp(
    (s) => s.data?.tasks.filter((task) => task.root === task.id && activeTask(task.status)).length ?? 0,
  )

  return (
    <nav
      aria-label="MeowSora"
      style={{ width: railWidth }}
      className="drag-bar flex h-full shrink-0 flex-col items-center gap-1.5 bg-chrome pb-3"
    >
      <div className={cn(titleBar, '-mb-0.5 w-full')} />
      {destinations.map(([id, Glyph]) => {
        const settings = id === 'General'
        const target = id === 'Agents' ? undefined : id
        const label = tr(settings ? 'Settings' : id)

        const button = (
          <Tooltip key={id}>
            <TooltipTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-lg"
                  aria-label={label}
                  aria-description={settings ? settingsShortcut : undefined}
                  aria-current={active === id ? 'page' : undefined}
                  onClick={() => {
                    if (target !== current) {
                      page(target)
                    }
                  }}
                  className="relative rounded-xl text-muted-foreground hover:bg-selected hover:text-foreground aria-[current=page]:bg-selected aria-[current=page]:text-foreground"
                />
              }
            >
              <Glyph className="size-5 stroke-[1.5]" />
              {id === 'Tasks' && running > 0 && (
                <span
                  aria-hidden
                  className="absolute -top-0.5 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] text-primary-foreground tabular-nums ring-2 ring-chrome"
                >
                  {running}
                </span>
              )}
            </TooltipTrigger>
            <TooltipContent side="right" className="flex items-center gap-2">
              {label}
              {settings && <Kbd>{settingsShortcut}</Kbd>}
            </TooltipContent>
          </Tooltip>
        )

        return settings ? (
          <div key={id} className="mt-auto flex flex-col items-center gap-1.5">
            <CodexQuota />
            {button}
          </div>
        ) : (
          button
        )
      })}
    </nav>
  )
}

function Sidebar({ width, resize }: { width: number; resize: (width: number) => void }) {
  const { owner, data, thread: current } = room()

  const [archived, setArchived] = useState(false)

  const list = data.profiles.filter((profile) => profile.archived === archived)
  const paused = new Set(data.tasks.filter((task) => task.status === 'Paused').map((t) => t.id))

  return (
    <motion.aside
      initial={{ width: 0 }}
      animate={{ width }}
      exit={{ width: 0 }}
      transition={{ duration: 0.14 }}
      className="relative flex h-full shrink-0 flex-col overflow-hidden bg-chrome"
    >
      <div className="flex h-full flex-col" style={{ width }}>
        <div className={cn(titleBar, 'justify-between gap-1 px-3', api.platform === 'darwin' && 'pl-6')}>
          <Icon
            size="icon-sm"
            label={tr('Hide sidebar')}
            icon={PanelLeft}
            onClick={() => patch({ sidebar: false })}
          />
          <Navigation />
        </div>
        <div className="flex min-h-0 flex-1 flex-col rounded-l-[14px] border-r border-pane-divider bg-workspace [--face-edge:var(--workspace)]">
          <div className="flex shrink-0 items-center gap-1.5 px-2 pt-3">
            {data.profiles.some((profile) => profile.archived) || archived ? (
              <Icon
                label={archived ? tr('Back to chats') : tr('Archived')}
                icon={archived ? ChevronLeft : Archive}
                onClick={() => setArchived(!archived)}
              />
            ) : null}
            <button
              aria-label={tr('Search')}
              className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-full bg-surface px-3 text-sm text-muted-foreground hover:text-foreground"
              onClick={() => patch({ search: true })}
            >
              <Search className="size-4 shrink-0" />
              <span className="truncate">{tr('Search')}</span>
              <Kbd className="ml-auto shrink-0 bg-foreground/5">{key}K</Kbd>
            </button>
            <Menu
              items={[
                {
                  icon: Plus,
                  label: tr('New bot'),
                  action: () => create('bot'),
                },
                {
                  icon: Users,
                  label: tr('New group'),
                  action: () => create('group'),
                },
                {
                  icon: SquarePen,
                  label: tr('New chat'),
                  action: newChat,
                },
              ]}
            >
              <Button
                variant="secondary"
                size="icon"
                className="rounded-full [--secondary:var(--surface)]"
                aria-label={tr('Create')}
              >
                <Plus />
              </Button>
            </Menu>
          </div>
          {archived && <h2 className="px-4 pt-3 font-medium">{tr('Archived')}</h2>}
          <div className="flex min-h-0 flex-1 scroll-fade-y flex-col gap-1 overflow-y-auto px-2 py-3 [scrollbar-width:none]">
            {list.map((p) => {
              const recentThread = data.threads.find((thread) => thread.owner === p.id)
              const thread = owner.id === p.id ? current : recentThread
              const stamp = recentThread?.latest?.time ?? recentThread?.time

              const task = data.tasks
                .filter(
                  (task) =>
                    activeTask(task.status) &&
                    (task.bot === p.id ||
                      (p.kind === 'group' &&
                        data.threads.some((thread) => thread.id === task.thread && thread.owner === p.id))),
                )
                .sort(
                  (a, b) =>
                    Number(a.status === 'Queued') - Number(b.status === 'Queued') ||
                    Number(a.root !== a.id) - Number(b.root !== b.id),
                )[0]

              const status = task && paused.has(task.root) ? 'Paused' : task?.status
              const unread = data.threads.some((thread) => thread.owner === p.id && thread.unread)

              return (
                <div
                  key={p.id}
                  className={cn(
                    'group relative flex h-[62px] shrink-0 items-center rounded-lg',
                    owner.id === p.id
                      ? 'bg-selected [--face-edge:var(--selected)]'
                      : 'hover:bg-accent hover:[--face-edge:var(--accent)]',
                  )}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    const from = e.dataTransfer.getData('application/x-meowsora')

                    if (!from || from === p.id) {
                      return
                    }

                    const ids = data.profiles.map((profile) => profile.id)

                    ids.splice(ids.indexOf(from), 1)
                    ids.splice(ids.indexOf(p.id), 0, from)
                    run(call('reorder', ids))
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault()

                    const btn = e.currentTarget.querySelector<HTMLButtonElement>('[aria-haspopup]')

                    btn?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
                  }}
                >
                  <button
                    draggable
                    onDragStart={(e) => e.dataTransfer.setData('application/x-meowsora', p.id)}
                    aria-label={
                      p.kind === 'group'
                        ? tr('{name}, {count} members', { name: p.name, count: p.members.length })
                        : p.name
                    }
                    className="flex h-full min-w-0 flex-1 items-center gap-2 p-2 text-left"
                    onClick={() => {
                      if (thread) {
                        run(openChat(thread.id))
                      }
                    }}
                  >
                    <ProfileFace
                      profile={p}
                      profiles={data.profiles}
                      size={46}
                      mood={status ?? (unread ? 'Completed' : undefined)}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex h-6 items-center gap-1 pr-1 text-sm font-medium">
                        <span className="truncate">{p.name}</span>
                        {p.pinned && <Pin className="size-3 shrink-0" />}
                        {stamp != null && (
                          <time
                            className="ml-auto hidden shrink-0 pr-6 text-xs font-normal whitespace-nowrap text-muted-foreground tabular-nums group-hover:inline group-has-focus-visible:inline group-has-aria-expanded:inline"
                            dateTime={new Date(stamp).toISOString()}
                            title={time(stamp)}
                          >
                            {recent(stamp)}
                          </time>
                        )}
                      </div>
                      <div className="flex h-[18px] items-center gap-1 pr-1 text-[13px] text-muted-foreground">
                        <span className="truncate">
                          {status ? tr(status) : recentThread?.latest?.preview || tr('No messages yet')}
                        </span>
                        {unread && <span className="ml-auto size-2 shrink-0 rounded-full bg-primary" />}
                      </div>
                    </div>
                  </button>
                  <Menu items={actions(p)}>
                    <Button
                      aria-label={tr('{name} options', { name: p.name })}
                      variant="ghost"
                      size="icon-xs"
                      className="absolute top-2.5 right-2 text-muted-foreground opacity-0 group-hover:opacity-100 group-has-focus-visible:opacity-100 aria-expanded:opacity-100"
                    >
                      <Ellipsis className="size-3.5" />
                    </Button>
                  </Menu>
                </div>
              )
            })}
          </div>
        </div>
      </div>
      <div
        className="absolute inset-y-0 right-0 w-1 cursor-col-resize hover:bg-primary/20"
        onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
        onPointerMove={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) {
            const nextWidth = Math.min(
              370,
              window.innerWidth - railWidth - edge - minChatWidth,
              Math.max(218, e.clientX - railWidth),
            )

            resize(nextWidth)
            localStorage.sidebarWidth = nextWidth
          }
        }}
      />
    </motion.aside>
  )
}

export { ToolRail, Sidebar, railWidth, edge, minChatWidth }

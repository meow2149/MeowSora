import { snapshot, call, run, useApp, openChat, time } from './state'
import { tr } from '@shared/i18n'
import { useState } from 'react'
import type { ReactNode } from 'react'
import { ChevronRight, Pause, Play, RotateCcw, Square } from 'lucide-react'
import { cn } from 'cn'
import type { Task } from '@shared/schema'
import { ProfileFace } from './face'
import { Badge } from '@/components/ui/badge'
import { Icon, Select, Blank } from './controls'
import { activeTask } from '@shared/schema'

function Tasks({ thread }: { thread?: string }) {
  const { tasks, profiles, threads } = useApp(snapshot)

  const [scope, setScope] = useState('')

  const byParent = Map.groupBy(tasks, (task) => task.parent)

  const roots = (byParent.get(undefined) ?? [])
    .filter(
      (task) =>
        task.root === task.id &&
        (activeTask(task.status) ||
          task.status === 'Failed' ||
          task.status === 'Interrupted' ||
          byParent.has(task.id)) &&
        (!thread || thread === task.thread) &&
        (!scope || threads.find((thread) => thread.id === task.thread)?.owner === scope),
    )
    .sort((a, b) => Number(activeTask(b.status)) - Number(activeTask(a.status)))

  if (thread && !roots.length) {
    return null
  }

  function render(task: Task, depth = 0): ReactNode {
    const chat = threads.find((thread) => thread.id === task.thread)
    const bot = profiles.find((profile) => profile.id === task.bot)
    const name = bot?.name ?? tr('Deleted bot')
    const owner = profiles.find((profile) => profile.id === chat?.owner)
    const assignee = !depth && owner?.kind === 'group' ? owner : bot

    const children = byParent.get(task.id) ?? []
    const completed = children.filter((child) => child.status === 'Completed').length

    const root = tasks.find((candidate) => candidate.id === task.root)
    const running = activeTask(task.status)
    const retry =
      !running &&
      (!root || !activeTask(root.status)) &&
      task.status !== 'Completed' &&
      (!children.length ||
        tasks.some(
          (step) => step.root === task.root && step.id !== task.root && step.status !== 'Completed',
        ))

    return (
      <section
        key={task.id}
        className={cn(
          'flex min-w-0 shrink-0 flex-col gap-2',
          depth ? 'border-l-2 pl-3' : 'rounded-xl border bg-surface p-4 [--face-edge:var(--surface)]',
          !depth && thread && 'gap-1.5 p-3',
        )}
      >
        <div className="flex min-w-0 items-center gap-1.5">
          {assignee && !depth && (
            <ProfileFace profile={assignee} profiles={profiles} size={thread ? 22 : 28} />
          )}
          <span className="min-w-0 flex-1 truncate text-sm font-semibold" title={name}>
            {task.from && (task.from === 'You' ? tr('You') : task.from) + ' → '}
            {!depth && owner?.kind === 'group' ? owner.name + (children.length ? '' : ' · ' + name) : name}
          </span>
          <Badge variant={task.status === 'Failed' ? 'destructive' : 'secondary'}>{tr(task.status)}</Badge>
          {running && task.root === task.id && task.status !== 'Queued' && (
            <Icon
              size="icon-sm"
              icon={task.status === 'Paused' ? Play : Pause}
              label={task.status === 'Paused' ? tr('Resume') : tr('Pause')}
              onClick={() =>
                run(
                  call('control', {
                    id: task.id,
                    op: task.status === 'Paused' ? 'resume' : 'pause',
                  }),
                )
              }
            />
          )}
          {running && (
            <Icon
              size="icon-sm"
              icon={Square}
              label={task.status === 'Queued' ? tr('Cancel queued task') : tr('Stop')}
              onClick={() => run(call('control', { id: task.id, op: 'stop' }))}
            />
          )}
          {retry && (
            <Icon
              size="icon-sm"
              icon={RotateCcw}
              label={children.length ? tr('Retry incomplete steps') : tr('Retry')}
              onClick={() => run(call('control', { id: task.id, op: 'retry' }))}
            />
          )}
        </div>
        <p className="line-clamp-3 text-sm wrap-anywhere select-text" title={task.title}>
          {task.title}
        </p>
        {!!task.depends?.length && (
          <span className="line-clamp-2 text-xs wrap-anywhere text-muted-foreground">
            {tr('After')} ·{' '}
            {task.depends.map((id) => tasks.find((task) => task.id === id)?.title).join(', ')}
          </span>
        )}
        {task.check && !thread && (
          <p className="text-xs wrap-anywhere text-muted-foreground">
            {tr('Check')} · {task.check}
          </p>
        )}
        {task.result && (
          <details className="text-xs">
            <summary className="cursor-pointer text-muted-foreground">{tr('Result')}</summary>
            <p className="mt-1 max-h-32 overflow-y-auto whitespace-pre-wrap wrap-anywhere select-text">
              {task.result}
            </p>
          </details>
        )}
        <button
          onClick={() =>
            run(call('thread', task.thread), (ms) =>
              run(
                openChat(task.thread, ms.findLast((m) => m.task === task.id && m.bot)?.id ?? task.request),
              ),
            )
          }
          className="flex min-w-0 items-center gap-1 text-left text-xs text-muted-foreground hover:text-foreground"
        >
          <span className="truncate">{tr('View in chat')}</span>
          <time className="order-last ml-auto truncate tabular-nums">{time(task.time)}</time>
          <ChevronRight className="size-3 shrink-0" />
        </button>
        {!!children.length && (
          <details
            className="group/steps"
            open={running || task.status === 'Failed' || task.status === 'Interrupted'}
          >
            <summary className="flex cursor-pointer list-none items-center gap-2 pt-1 text-xs font-medium">
              <ChevronRight className="size-3.5 transition-transform group-open/steps:rotate-90" />
              {tr('{done} of {all} steps completed', { done: completed, all: children.length })}
              <span className="ml-auto h-1.5 w-14 overflow-hidden rounded-full bg-muted">
                <span
                  className="block h-full rounded-full bg-foreground"
                  style={{ width: (completed / children.length) * 100 + '%' }}
                />
              </span>
            </summary>
            <div className="mt-3 flex flex-col gap-3">
              {children
                .slice()
                .reverse()
                .map((c) => render(c, depth + 1))}
            </div>
          </details>
        )}
      </section>
    )
  }

  return (
    <>
      {thread && <h3 className="border-t pt-3 font-semibold">{tr('Chat tasks')}</h3>}
      {!thread && (scope || roots.length > 0) && (
        <div className="w-full max-w-72">
          <Select
            label={tr('Filter tasks')}
            value={scope}
            onChange={setScope}
            options={[
              ['', tr('All bots and groups')],
              ...profiles.map((profile): [string, string] => [profile.id, profile.name]),
            ]}
          />
        </div>
      )}
      {roots.length ? (
        <div className="flex flex-col gap-3">{roots.map((task) => render(task))}</div>
      ) : (
        <Blank
          title={tr('No tasks to show')}
          detail={tr('Active tasks, failed or interrupted runs and group assignments appear here.')}
        />
      )}
    </>
  )
}

export { Tasks }

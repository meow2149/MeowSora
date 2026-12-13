import { snapshot, call, time, useApp } from './state'
import { useEffect, useId, useState } from 'react'
import { cn } from 'cn'
import openai from '@lobehub/icons-static-svg/icons/openai.svg'
import { isCodexSubscription } from '@shared/schema'
import type { CodexWindow } from '@shared/schema'
import { locale, tr } from '@shared/i18n'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

const quotaPollIntervalMs = 300_000
const focusRefreshIntervalMs = 60_000

const windowUnits: [string, number][] = [
  ['week', 604_800],
  ['day', 86_400],
  ['hour', 3600],
  ['minute', 60],
]

function quotaColor(remaining: number) {
  if (remaining <= 10) {
    return 'stroke-destructive'
  }

  return remaining <= 25 ? 'stroke-amber-500' : 'stroke-success'
}

function windowLabel(seconds?: number) {
  if (!seconds) {
    return tr('Quota')
  }

  const [unit, scale] = windowUnits.find(([, duration]) => seconds % duration === 0) ?? ['second', 1]

  return new Intl.NumberFormat(locale, {
    style: 'unit',
    unit,
    unitDisplay: 'long',
  }).format(seconds / scale)
}

function QuotaRing({ id, name }: { id: string; name: string }) {
  const tooltipId = useId()

  const [windows, setWindows] = useState<CodexWindow[]>([])
  const [revision, setRevision] = useState(0)
  const [loading, setLoading] = useState(false)

  useEffect(() => {
    let disposed = false
    let pending = false
    let next = 0
    let last = 0
    let timer: number

    async function read() {
      if (document.hidden || pending) {
        return
      }

      pending = true
      setLoading(true)

      const result = await call('codexQuota', id).catch(() => [])

      if (disposed) {
        return
      }

      pending = false
      last = Date.now()
      setLoading(false)
      setWindows(result)

      // A quota window can reset before the next poll. Refresh at the earliest reset.
      next = Math.min(last + quotaPollIntervalMs, ...result.map((w) => w.resetsAt ?? Infinity))
      window.clearTimeout(timer)
      timer = window.setTimeout(resume, Math.max(1000, next - last))
    }

    function resume() {
      const now = Date.now()

      if (now >= next) {
        setWindows((old) => old.filter((w) => !w.resetsAt || w.resetsAt > now))
      }
      if (now >= next || now - last >= focusRefreshIntervalMs) {
        void read()
      }
    }

    void read()
    window.addEventListener('focus', resume)
    document.addEventListener('visibilitychange', resume)

    return () => {
      disposed = true
      window.clearTimeout(timer)
      window.removeEventListener('focus', resume)
      document.removeEventListener('visibilitychange', resume)
    }
  }, [id, revision])

  if (!windows.length) {
    return null
  }

  const remaining = Math.min(...windows.map((w) => w.remaining))

  function percent(n: number) {
    return tr('{percent}% left', { percent: Number(n.toFixed(1)) })
  }

  const title = name ? 'Codex · ' + name : tr('Codex quota')

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="ghost"
            size="icon-lg"
            className="relative rounded-full hover:bg-selected"
            aria-label={title + ' · ' + percent(remaining) + ' · ' + tr('Refresh')}
            aria-describedby={tooltipId}
            aria-busy={loading}
            onClick={() => {
              if (!loading) {
                setRevision((v) => v + 1)
              }
            }}
          />
        }
      >
        <svg
          aria-hidden="true"
          viewBox="0 0 34 34"
          fill="none"
          strokeWidth="2.25"
          className="absolute size-[34px] -rotate-90"
        >
          <circle cx="17" cy="17" r="15.875" className="stroke-foreground/15" />
          {remaining > 0 && (
            <circle
              cx="17"
              cy="17"
              r="15.875"
              pathLength="100"
              strokeDasharray={remaining + ' 100'}
              strokeLinecap="round"
              className={cn('motion-safe:transition-[stroke-dasharray]', quotaColor(remaining))}
            />
          )}
        </svg>
        <img alt="" className={cn('size-3.5 dark:invert', !remaining && 'opacity-60')} src={openai} />
      </TooltipTrigger>
      <TooltipContent
        id={tooltipId}
        side="right"
        align="end"
        sideOffset={7}
        className="flex-col items-stretch gap-2 py-2.5 tabular-nums"
      >
        <span className="truncate font-semibold">{title}</span>
        {windows.map((w, index) => (
          <span key={index} className="flex min-w-40 flex-col gap-0.5">
            <span className="flex justify-between gap-4">
              <span>{windowLabel(w.seconds)}</span>
              <span className="font-medium">{percent(w.remaining)}</span>
            </span>
            {w.resetsAt && (
              <span className="text-background/75">{tr('Resets {time}', { time: time(w.resetsAt) })}</span>
            )}
          </span>
        ))}
      </TooltipContent>
    </Tooltip>
  )
}

function CodexQuota() {
  const { connections, prefs } = useApp(snapshot)
  const signingIn = useApp((s) => s.login?.id)

  const accounts = connections.filter(isCodexSubscription)
  const account = accounts.find((c) => prefs.model.startsWith(c.id + ':')) ?? accounts[0]

  if (!account || signingIn === account.id) {
    return null
  }

  return <QuotaRing key={account.id} id={account.id} name={accounts.length > 1 ? account.name : ''} />
}

export { CodexQuota }

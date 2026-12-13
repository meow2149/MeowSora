import { useMemo, useState } from 'react'
import type { KeyboardEvent } from 'react'
import { cn } from 'cn'
import { activityDays, dayKey } from '@shared/calendar'
import { tr, locale } from '@shared/i18n'
import type { UsageSummary } from '@shared/schema'

const shades = [
  'bg-foreground/[0.07]',
  'bg-foreground/20',
  'bg-foreground/40',
  'bg-foreground/65',
  'bg-foreground',
]

// Each column spans a week, so horizontal navigation keeps the same weekday.
const arrows: Record<string, number> = {
  ArrowUp: -1,
  ArrowDown: 1,
  ArrowLeft: -7,
  ArrowRight: 7,
}

function usageLabel(usage?: UsageSummary['daily'][string]) {
  if (!usage) {
    return tr('No calls')
  }
  if (usage.total === null) {
    return tr('Unavailable')
  }

  const amount = tr('{count} tokens', { count: usage.total.toLocaleString(locale) })

  return usage.missing ? amount + ' · ' + tr('Partial data') : amount
}

function UsageCalendar({ summary: { daily, asOf } }: { summary: UsageSummary }) {
  const days = useMemo(() => {
    const dates = activityDays(asOf)
    const offset = dates[0].getDay()

    return dates.map((date, i) => {
      const id = dayKey(date.getTime())

      return {
        id,
        date,
        usage: daily[id],
        column: Math.floor((offset + i) / 7) + 1,
      }
    })
  }, [asOf, daily])

  const weekCount = days[days.length - 1].column
  const peak = Math.max(1, ...days.map((d) => d.usage?.total ?? 0))
  const last = days.length - 1

  const [hover, setHover] = useState<number>()
  const [cursor, setCursor] = useState<number>()

  const selected = Math.min(last, hover ?? cursor ?? last)
  const { date, usage } = days[selected]
  const amount = usageLabel(usage)

  const label =
    date.toLocaleDateString(locale, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    }) +
    ' · ' +
    amount

  const columns = { gridTemplateColumns: 'repeat(' + weekCount + ', minmax(0,1fr))' }

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (!Object.hasOwn(arrows, event.key) && event.key !== 'Home' && event.key !== 'End') {
      return
    }

    event.preventDefault()
    setHover(undefined)

    if (event.key === 'Home' || event.key === 'End') {
      setCursor(event.key === 'Home' ? 0 : last)

      return
    }

    setCursor(Math.max(0, Math.min(last, selected + arrows[event.key])))
  }

  return (
    <section className="flex shrink-0 flex-col gap-4" aria-label={tr('Daily usage')}>
      <div className="flex items-center justify-between">
        <h3 className="font-medium">{tr('Daily usage')}</h3>
        <span className="text-xs text-muted-foreground">{tr('Past year')}</span>
      </div>
      <div className="flex gap-2">
        <div className="relative w-6 shrink-0" aria-hidden>
          <div className="absolute inset-x-0 top-5 bottom-0 grid grid-rows-7 gap-0.5 text-[11px] text-muted-foreground">
            {[1, 3, 5].map((i) => (
              <span className="self-center leading-none" key={i} style={{ gridRowStart: i + 1 }}>
                {days
                  .find((day) => day.date.getDay() === i)
                  ?.date.toLocaleDateString(locale, { weekday: 'short' })}
              </span>
            ))}
          </div>
        </div>
        <div className="min-w-0 flex-1">
          <div
            className="grid h-5 gap-0.5 text-[11px] whitespace-nowrap text-muted-foreground"
            style={columns}
            aria-hidden
          >
            {days.map(
              ({ date, id, column }) =>
                date.getDate() === 1 &&
                column <= weekCount - 2 && (
                  <span key={id} style={{ gridColumnStart: column }}>
                    {date.toLocaleDateString(locale, { month: 'short' })}
                  </span>
                ),
            )}
          </div>
          <div
            className="grid cursor-crosshair grid-rows-7 gap-0.5 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-workspace"
            style={columns}
            role="slider"
            aria-label={tr('Daily usage')}
            tabIndex={0}
            aria-valuenow={selected}
            aria-valuetext={label}
            aria-valuemin={0}
            aria-valuemax={last}
            onBlur={() => setCursor(undefined)}
            onPointerLeave={() => setHover(undefined)}
            onKeyDown={handleKeyDown}
          >
            {days.map(({ id, date, column, usage }, i) => {
              const value = usage?.total ?? 0
              const level = value > 0 ? Math.ceil(4 * Math.sqrt(value / peak)) : 0

              return (
                <span
                  key={id}
                  data-day={id}
                  style={{
                    gridColumnStart: column,
                    gridRowStart: date.getDay() + 1,
                  }}
                  data-level={level}
                  aria-hidden
                  className={cn(
                    'aspect-square rounded-[2px]',
                    shades[level],
                    usage?.missing && 'border border-dashed border-muted-foreground',
                    selected === i && 'ring-1 ring-foreground ring-offset-1 ring-offset-workspace',
                  )}
                  onPointerEnter={() => setHover(i)}
                  onClick={() => setCursor(i)}
                />
              )
            })}
          </div>
        </div>
      </div>
      <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <span className="tabular-nums">{label}</span>
        <span className="flex shrink-0 items-center gap-1">
          {tr('Less')}
          {shades.map((s) => (
            <span key={s} className={cn('size-2.5 rounded-[2px]', s)} />
          ))}
          {tr('More')}
        </span>
      </div>
    </section>
  )
}

export { UsageCalendar }

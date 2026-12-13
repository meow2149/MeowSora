import { snapshot, call, useApp } from './state'
import { tr, locale } from '@shared/i18n'
import { useEffect, useState } from 'react'
import type { Result } from '@shared/ipc'
import { activityStart } from '@shared/calendar'
import { UsageCalendar } from './usage-calendar'
import { Select, Blank } from './controls'

type UsageReportProps = {
  summary?: Result<'usage'>
  error: string
}

function startOfPeriod(period: string) {
  if (period === '0') {
    return 0
  }

  const start = new Date()

  start.setHours(0, 0, 0, 0)

  if (period === 'year') {
    return activityStart(start.getTime())
  }

  return start.setDate(start.getDate() + 1 - Number(period))
}

function UsageReport({ summary, error }: UsageReportProps) {
  if (error) {
    return <p className="text-destructive">{tr(error)}</p>
  }
  if (!summary) {
    return <p className="text-muted-foreground">{tr('Loading usage…')}</p>
  }

  if (!summary.calls) {
    return (
      <>
        <UsageCalendar summary={summary} />
        <Blank title={tr('No model calls')} detail={tr('Usage is recorded when a model responds.')} />
      </>
    )
  }

  function tokens(n: number | null) {
    return n?.toLocaleString(locale) ?? tr('Unavailable')
  }

  return (
    <>
      <div className="flex flex-col gap-1">
        <strong className="text-3xl font-semibold tracking-tight tabular-nums">
          {tokens(summary.total)}
        </strong>
        <span className="text-xs text-muted-foreground">
          {summary.calls === summary.reported
            ? tr(summary.calls === 1 ? '{count} model call' : '{count} model calls', {
                count: summary.calls.toLocaleString(locale),
              })
            : tr('{reported} of {calls} calls reported tokens', {
                reported: summary.reported,
                calls: summary.calls,
              })}
          {summary.cost != null &&
            ' · ' +
              tr('Estimated cost') +
              ' ' +
              summary.cost.toLocaleString(locale, {
                style: 'currency',
                currency: 'USD',
                maximumFractionDigits: 5,
              })}
        </span>
      </div>
      {summary.total != null && (
        <dl className="grid grid-cols-4 gap-3 border-y py-4">
          {(
            [
              ['Input', summary.input],
              ['Output', summary.output],
              ['Cache read', summary.cacheRead],
              ['Cache write', summary.cacheWrite],
            ] as const
          ).map(([label, value]) => (
            <div key={label} className="flex flex-col gap-1">
              <dt className="text-xs text-muted-foreground">{tr(label)}</dt>
              <dd className="font-medium tabular-nums">{tokens(value)}</dd>
            </div>
          ))}
        </dl>
      )}
      <UsageCalendar summary={summary} />
      <section className="flex flex-col gap-3">
        <h3 className="font-medium">{tr('By model')}</h3>
        {summary.models.map((item, index) => (
          <div className="flex items-center justify-between gap-4" key={index}>
            <div className="min-w-0">
              <p className="truncate" title={item.model}>
                {item.model}
              </p>
              <p className="truncate text-xs text-muted-foreground" title={item.provider}>
                {item.provider}
              </p>
            </div>
            <span className="shrink-0 tabular-nums">{tokens(item.total)}</span>
          </div>
        ))}
      </section>
    </>
  )
}

function Meter() {
  const [period, setPeriod] = useState('year')
  const [summary, setSummary] = useState<Result<'usage'>>()
  const [error, setError] = useState('')

  const tasks = useApp((s) => snapshot(s).tasks)

  useEffect(() => {
    const since = startOfPeriod(period)
    let current = true

    void call('usage', since).then(
      (value) => {
        if (current) {
          setSummary(value)
          setError('')
        }
      },
      (error: Error) => {
        if (current) {
          setError(error.message)
        }
      },
    )

    return () => {
      current = false
    }
  }, [period, tasks])

  return (
    <>
      <div className="flex items-center justify-between gap-3">
        <h3 className="font-medium">{tr('Total tokens')}</h3>
        <div className="w-36">
          <Select
            label={tr('Usage period')}
            value={period}
            options={[
              ['1', tr('Today')],
              ['7', tr('Last 7 days')],
              ['30', tr('Last 30 days')],
              ['year', tr('Past year')],
              ['0', tr('All time')],
            ]}
            onChange={setPeriod}
          />
        </div>
      </div>
      <UsageReport summary={summary} error={error} />
    </>
  )
}

export { Meter }

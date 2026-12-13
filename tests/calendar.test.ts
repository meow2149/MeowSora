import { expect, it } from 'vitest'
import { activityDays, dayKey } from '../src/shared/calendar'

it.each([
  [2024, 1, 29, '2023-03-01', '2024-02-29', 366],
  [2025, 1, 28, '2024-02-29', '2025-02-28', 366],
  [2025, 2, 1, '2024-03-02', '2025-03-01', 365],
  [2026, 11, 13, '2025-12-14', '2026-12-13', 365],
] as const)('shows a full year through %i-%i-%i in local time', (year, month, date, start, end, length) => {
  const days = activityDays(new Date(year, month, date, 0, 1).getTime()).map((d) => dayKey(d.getTime()))

  expect(days[0]).toBe(start)
  expect(days.at(-1)).toBe(end)
  expect(days).toHaveLength(length)
  expect(new Set(days).size).toBe(length)
})

// Use local calendar arithmetic so midnight and DST boundaries match the user's clock.
function dayKey(time: number) {
  const date = new Date(time)

  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
  ].join('-')
}

// Include today, excluding the anniversary a year ago. Feb 29 follows Feb 28 in common years.
function activityStart(now: number) {
  const today = new Date(now)
  const year = today.getFullYear() - 1
  const month = today.getMonth()
  const lastDay = new Date(year, month + 1, 0).getDate()

  return new Date(year, month, Math.min(today.getDate(), lastDay) + 1).getTime()
}

function activityDays(now: number) {
  const date = new Date(activityStart(now))
  const days: Date[] = []

  while (date.getTime() <= now) {
    days.push(new Date(date))
    date.setDate(date.getDate() + 1)
  }

  return days
}

export { dayKey, activityStart, activityDays }

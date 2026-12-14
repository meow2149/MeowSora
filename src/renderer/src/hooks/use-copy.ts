import { useEffect, useState } from 'react'
import { Check, CircleAlert, Copy } from 'lucide-react'
import { tr } from '@shared/i18n'

type CopyResult = {
  value: string
  status: 'Copied' | 'Copy failed'
}

const feedbackDurationMs = 2000
const icons = {
  Copy,
  Copied: Check,
  'Copy failed': CircleAlert,
}

function useCopy(value: string) {
  const [result, setResult] = useState<CopyResult>()

  useEffect(() => {
    if (!result) {
      return
    }

    const timeout = setTimeout(() => setResult(undefined), feedbackDurationMs)

    return () => clearTimeout(timeout)
  }, [result])

  async function copy() {
    try {
      await navigator.clipboard.writeText(value)
      setResult({ value, status: 'Copied' })
    } catch {
      setResult({ value, status: 'Copy failed' })
    }
  }

  // A streaming code block can change while the confirmation is visible.
  const status = result?.value === value ? result.status : 'Copy'
  const label = tr(status)

  return {
    copy,
    copied: status === 'Copied',
    label,
    icon: icons[status],
    announcement: status === 'Copy' ? '' : label,
  }
}

export { useCopy }

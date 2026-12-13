import { useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { loadHighlighter } from '@/lib/highlighter'

type Highlighter = Awaited<ReturnType<typeof loadHighlighter>>

type LoadedLanguage = {
  language: string
  highlighter: Highlighter
}

type HighlightedLines = {
  highlighter: Highlighter
  text: string
  lines: ReactNode[]
  state?: Parameters<NonNullable<Highlighter>['highlight']>[1]
}

function useHighlightedCode(value: string, language: string) {
  // A trailing newline would render as an extra empty line.
  const code = value.endsWith('\n') ? value.slice(0, -1) : value

  const [loaded, setLoaded] = useState<LoadedLanguage | null>(null)
  const highlighter = loaded?.language === language ? loaded.highlighter : null

  useEffect(() => {
    // A previous language can finish loading after the user switches to a different one.
    let cancelled = false

    void loadHighlighter(language)
      .then((next) => {
        if (!cancelled) {
          setLoaded({ language, highlighter: next })
        }
      })
      .catch(() => {
        if (!cancelled) {
          // Keep the full text readable when a grammar chunk fails to load.
          setLoaded({ language, highlighter: null })
          console.warn('Syntax highlighting is unavailable. Displaying plain text.')
        }
      })

    return () => {
      cancelled = true
    }
  }, [language])

  // Cache complete lines and their grammar state so each streamed chunk only tokenizes new text.
  const [done, setDone] = useState<HighlightedLines>({
    highlighter: null,
    text: '',
    lines: [],
  })

  let next = done

  if (next.highlighter !== highlighter || !code.startsWith(next.text)) {
    next = {
      highlighter,
      text: '',
      lines: [],
    }
  }

  const end = code.lastIndexOf('\n') + 1

  if (highlighter && end > next.text.length) {
    const result = highlighter.highlight(code.slice(next.text.length, end - 1), next.state)

    next = {
      highlighter,
      text: code.slice(0, end),
      lines: [...next.lines, ...result.lines],
      state: result.state,
    }
  }

  if (next !== done) {
    setDone(next)
  }

  // The last line is still being written, so it is tokenized on every render.
  const tail = code.slice(end)

  return useMemo(() => {
    if (!highlighter) {
      return code.split('\n')
    }

    return [...next.lines, highlighter.highlight(tail, next.state).lines[0]]
  }, [code, highlighter, next, tail])
}

export { useHighlightedCode }

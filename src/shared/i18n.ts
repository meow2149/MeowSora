import chinese from './zh-CN.json'

type Locale = 'en' | 'zh-CN'

type Language = Locale | 'system'

function resolveLanguage(preference: Language = 'system', system = 'en'): Locale {
  if (preference !== 'system') {
    return preference
  }

  return /^zh(?:[-_]|$)/i.test(system) ? 'zh-CN' : 'en'
}

// The Electron main process and renderer each keep their own locale.
let locale: Locale = 'en'

function setLanguage(preference: Language, system: string) {
  locale = resolveLanguage(preference, system)
}

function tr(message: string, values?: Record<string, number | string>): string {
  if (locale === 'zh-CN' && !values) {
    const http = /^(Model discovery failed|Cannot download skill) \(HTTP (\d+)\)\.$/.exec(message)

    if (http) {
      return tr(http[1] + ' (HTTP {status}).', { status: http[2] })
    }
    if (/^This [a-z]+ no longer exists\.$/.test(message)) {
      return chinese['This item no longer exists.']
    }
  }

  const text =
    locale === 'zh-CN' && Object.hasOwn(chinese, message)
      ? chinese[message as keyof typeof chinese]
      : message

  if (!values) {
    return text
  }

  return text.replace(/\{(\w+)\}/g, (match, key: string) => String(values[key] ?? match))
}

export { resolveLanguage, locale, setLanguage, tr }

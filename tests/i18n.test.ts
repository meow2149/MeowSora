import { expect, it } from 'vitest'
import { resolveLanguage, setLanguage, tr } from '../src/shared/i18n'
import { prefs } from '../src/shared/schema'
import chinese from '../src/shared/zh-CN.json'

it('resolves the system locale and honors an explicit language', () => {
  expect(resolveLanguage('system', 'zh-Hans-CN')).toBe('zh-CN')
  expect(resolveLanguage('system', 'zh_CN')).toBe('zh-CN')
  expect(resolveLanguage('system', 'en-GB')).toBe('en')
  expect(resolveLanguage('system', 'de-DE')).toBe('en')
  expect(resolveLanguage('en', 'zh-CN')).toBe('en')
  expect(resolveLanguage('zh-CN', 'en-US')).toBe('zh-CN')
  expect(prefs.shape.language.safeParse('de').success).toBe(false)
})

it('preserves interpolation variables and keeps unknown engine messages intact', () => {
  function keys(s: string) {
    return s.match(/\{\w+\}/g)?.sort() ?? []
  }

  for (const [source, translated] of Object.entries(chinese)) {
    expect(translated.length).toBeGreaterThan(0)
    expect(keys(translated), source).toEqual(keys(source))
  }

  setLanguage('zh-CN', 'en-US')

  try {
    expect(tr('Message {name}…', { name: 'Team $& {name}' })).toBe('给 Team $& {name} 发消息…')
    expect(tr('HTTP 400 from Localhost')).toBe('HTTP 400 from Localhost')
    expect(tr('Cannot download skill (HTTP 403).')).toContain('403')
    expect(tr('Account & model')).toBe('账号与模型')
    expect(tr('Sign in with ChatGPT')).toBe('使用 ChatGPT 登录')
    expect(tr('Default · {name}', { name: 'GPT Test' })).toBe('默认 · GPT Test')
  } finally {
    setLanguage('en', 'en-US')
  }
})

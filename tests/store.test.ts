import { join } from 'node:path'
import { readFileSync, writeFileSync } from 'node:fs'
import { it, expect, onTestFinished } from 'vitest'
import { Store, uid } from '../src/main/store'
import { newProfile } from '../src/shared/schema'
import { createStore } from './fixtures'

it('summarizes metering across chats without sending per-message data to the UI', () => {
  const { db } = createStore()

  const usage = {
    id: 'first',
    time: 1,
    model: 'demo',
    thread: 'private',
    bot: 'main',
    owner: 'main',
    task: 'task',
    message: 'message',
    input: 8,
    output: 4,
    cacheRead: 1,
    cacheWrite: 2,
    total: 15,
  }

  expect(db.usage(0).total).toBeNull()
  db.put('usage', usage)

  db.put('usage', {
    ...usage,
    id: 'second',
    thread: 'team',
    time: 2,
  })

  expect(db.usage(0)).toMatchObject({
    calls: 2,
    reported: 2,
    total: 30,
    input: 16,
    output: 8,
    cacheRead: 2,
    cacheWrite: 4,
    models: [
      {
        model: 'demo',
        total: 30,
      },
    ],
  })

  db.put('usage', {
    ...usage,
    id: 'missing',
    time: 3,
    model: 'other',
    total: null,
  })

  expect(db.usage(2)).toMatchObject({
    calls: 2,
    reported: 1,
    total: 15,
    input: 8,
  })

  expect(db.usage(3)).toMatchObject({
    calls: 1,
    reported: 0,
    total: null,
  })

  expect(db.snapshot()).not.toHaveProperty('usage')

  const now = new Date(2026, 2, 10, 0, 5).getTime()

  db.put('usage', {
    ...usage,
    id: 'outside',
    time: new Date(2025, 2, 10, 23, 59).getTime(),
  })
  db.put('usage', {
    ...usage,
    id: 'first-day',
    time: new Date(2025, 2, 11).getTime(),
  })
  db.put('usage', {
    ...usage,
    id: 'previous',
    time: new Date(2026, 2, 9, 23, 59).getTime(),
  })
  db.put('usage', {
    ...usage,
    id: 'today',
    time: now,
  })

  db.put('usage', {
    ...usage,
    id: 'partial',
    time: now,
    total: null,
  })

  db.put('usage', {
    ...usage,
    id: 'unknown',
    time: new Date(2026, 2, 8, 20).getTime(),
    total: null,
  })

  const stats = db.usage(new Date(2026, 2, 10).getTime(), now)

  expect(stats.calls).toBe(2)

  expect(stats.daily).toEqual({
    '2025-03-11': { total: 15, missing: 0 },
    '2026-03-08': { total: null, missing: 1 },
    '2026-03-09': { total: 15, missing: 0 },
    '2026-03-10': { total: 15, missing: 1 },
  })
})

it('keeps a bot’s private memories out of its group chats', () => {
  const { db } = createStore()
  const sora = db.get('profile', 'main')
  const b = { ...newProfile(), name: 'Nova' }

  db.saveProfile(b)

  const g = {
    ...newProfile('group'),
    name: 'Team',
    members: ['main', b.id],
    lead: b.id,
  }

  db.saveProfile(g)

  db.remember('owner', {
    id: uid(),
    scope: 'Bot',
    target: 'main',
    text: 'Private detail',
    time: 0,
    source: '',
  })

  expect(db.formatMemories(db.relevant('owner', g, 'Private'))).toBe('')
  expect(db.formatMemories(db.relevant('owner', sora, 'Private'))).toContain('Private detail')
})

it('deduplicates project memories and only recalls them in the linked folder', () => {
  const { db, base } = createStore()

  const m = {
    scope: 'Project' as const,
    target: base,
    id: uid(),
    text: 'Run pnpm test',
    source: '',
    time: 1,
  }

  db.remember('owner', m)
  db.remember('owner', { ...m, id: uid() })

  const bot = db.get('profile', 'main')

  expect(db.formatMemories(db.relevant('owner', bot, 'run'))).toBe('')
  expect(db.formatMemories(db.relevant('owner', { ...bot, folder: base }, 'run'))).toContain(m.text)
  expect(db.memories('owner')).toHaveLength(1)
})

it('marks running tasks and tool traces as interrupted after a restart', () => {
  const { db, base } = createStore()
  const thread = db.all('thread')[0].id

  db.put('task', {
    id: 'job',
    started: true,
    bindings: { main: 'local:local' },
    recipients: ['main'],
    thread,
    root: 'job',
    bot: 'main',
    status: 'Running',
    time: 1,
    request: 'q',
    title: 'Run',
    folder: base,
  })

  db.put('message', {
    id: 'm',
    thread,
    task: 'job',
    name: 'Sora',
    bot: 'main',
    time: 1,
    text: 'In progress',
    status: 'bash',
    trace: [
      {
        id: 'b',
        tool: 'bash',
        state: 'Running',
        input: '',
        output: 'partial',
      },
    ],
  })

  const restarted = new Store(base)

  onTestFinished(() => restarted.db.close())
  expect(restarted.get('task', 'job').status).toBe('Interrupted')
  expect(restarted.get('message', 'm').status).toBeUndefined()
  expect(restarted.get('message', 'm').trace?.[0].state).toBe('Interrupted')
})

it('filters off-topic facts, respects pinned preferences and scopes', () => {
  const { db } = createStore()
  const p = db.get('profile', 'main')

  const fact = {
    id: uid(),
    scope: 'Bot' as const,
    target: p.id,
    text: 'Budget identifier Maple-293',
    time: 1,
    source: 'Manual',
  }

  db.remember('owner', fact)

  db.remember('owner', {
    ...fact,
    id: uid(),
    text: 'Prefer English',
    always: true,
  })

  db.remember('owner', {
    ...fact,
    id: uid(),
    text: 'Other team',
    scope: 'Group',
    always: true,
  })

  const prompt = db.formatMemories(db.relevant('owner', p, 'Review the button label'))

  expect(prompt).toContain('Prefer English')
  expect(prompt).not.toContain('Maple')
  expect(prompt).not.toContain('Other team')
  expect(db.formatMemories(db.relevant('owner', p, 'What is the budget?'))).toContain('Maple')
})

it('opens a fresh workspace without changing other databases in the same directory', () => {
  const { base } = createStore()
  const previous = join(base, 'workspace.sqlite')
  writeFileSync(previous, 'untouched')
  const db = new Store(base)

  try {
    expect(db.all('profile').map((p) => p.name)).toEqual(['Sora'])
    expect(readFileSync(previous, 'utf8')).toBe('untouched')
  } finally {
    db.db.close()
  }
})

it.each(['Bot', 'Group', 'Project', 'Global'] as const)(
  'isolates %s memories across workspaces even when IDs or contents match',
  (scope) => {
    const { db, base } = createStore()
    const profile = { ...newProfile(scope === 'Group' ? 'group' : 'bot'), folder: base }
    const target = scope === 'Global' ? '' : scope === 'Project' ? base : profile.id
    const memory = { id: uid(), scope, target, text: 'Personal preference', time: 0, source: 'Manual' }
    const saved = db.remember('personal', memory)

    expect(db.snapshot().memories).toEqual([])
    expect(() => db.remember('', memory)).toThrow(/Sign in/)
    expect(db.snapshot('team').memories).toEqual([])
    expect(db.relevant('team', profile, 'preference')).toEqual([])
    const teamId = uid()

    expect(db.remember('team', { ...memory, id: teamId }).id).toBe(teamId)
    db.forget('team', teamId)
    db.remember('team', { ...memory, text: 'Team preference' })
    expect(db.findMemory('personal', memory.id)).toEqual(saved)
    db.forget('team', memory.id)
    expect(db.findMemory('personal', memory.id)).toEqual(saved)
    db.remember('team', memory)
    db.clearMemories('team', scope, target)
    const reopened = new Store(base)

    onTestFinished(() => reopened.db.close())
    expect(reopened.memories('team')).toEqual([])
    expect(reopened.relevant('personal', profile, 'preference')).toEqual([saved])
  },
)

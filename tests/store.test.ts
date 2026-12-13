import { Workspace } from '../src/main/workspace'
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
    provider: 'Local',
    connection: 'primary',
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
    cost: 0.01,
  }

  expect(db.usage(0).total).toBeNull()
  db.put('usage', usage)

  db.put('usage', {
    ...usage,
    id: 'second',
    thread: 'team',
    time: 2,
    provider: 'Renamed',
  })

  expect(db.usage(0)).toMatchObject({
    calls: 2,
    reported: 2,
    total: 30,
    cost: 0.02,
    input: 16,
    output: 8,
    cacheRead: 2,
    cacheWrite: 4,
    models: [
      {
        provider: 'Renamed',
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
    cost: null,
  })

  expect(db.usage(2)).toMatchObject({
    calls: 2,
    reported: 1,
    total: 15,
    input: 8,
    cost: null,
  })

  expect(db.usage(3)).toMatchObject({
    calls: 1,
    reported: 0,
    total: null,
    cost: null,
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

  db.remember({
    id: uid(),
    scope: 'Bot',
    target: 'main',
    text: 'Private detail',
    time: 0,
    source: '',
  })

  expect(db.recall(g, 'Private')).toBe('')
  expect(db.recall(sora, 'Private')).toContain('Private detail')
})

it('keeps credentials encrypted and out of snapshots', () => {
  const { db, vault } = createStore()

  vault.set('provider', { key: 'secret-credential' })
  expect(db.get('secret', 'provider')).not.toContain('secret-credential')
  expect(vault.get('provider')).toEqual({ key: 'secret-credential' })
  expect(JSON.stringify(db.snapshot())).not.toContain('secret-credential')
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

  db.remember(m)
  db.remember({ ...m, id: uid() })

  const bot = db.get('profile', 'main')

  expect(db.recall(bot, 'run')).toBe('')
  expect(db.recall({ ...bot, folder: base }, 'run')).toContain(m.text)
  expect(db.all('memory')).toHaveLength(1)
})

it('marks running tasks and tool traces as interrupted after a restart', () => {
  const { db, base } = createStore()
  const thread = db.all('thread')[0].id

  db.put('task', {
    id: 'job',
    started: true,
    automatic: false,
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

  db.remember(fact)

  db.remember({
    ...fact,
    id: uid(),
    text: 'Prefer English',
    always: true,
  })

  db.remember({
    ...fact,
    id: uid(),
    text: 'Other team',
    scope: 'Group',
    always: true,
  })

  const prompt = db.recall(p, 'Review the button label')

  expect(prompt).toContain('Prefer English')
  expect(prompt).not.toContain('Maple')
  expect(prompt).not.toContain('Other team')
  expect(db.recall(p, 'What is the budget?')).toContain('Maple')
})

it('rejects stale writes and restores only the last version saved by the task', async () => {
  const { db } = createStore()
  const workspace = new Workspace(db)
  const path = join(db.workspace, 'test.txt')
  let change = ''

  const files = workspace.trackEdits(db.workspace, 'task', (id) => {
    change = id
  })

  writeFileSync(path, 'start')
  await files.read(path)
  writeFileSync(path, 'outside')
  await expect(files.write(path, 'changed')).rejects.toThrow(/Read the current/)
  await expect(files.readForEdit(path)).rejects.toThrow(/File changed/)
  expect(readFileSync(path, 'utf8')).toBe('outside')

  await files.read(path)
  await files.write(path, 'changed')
  expect(readFileSync(path, 'utf8')).toBe('changed')

  writeFileSync(path, 'external edit')
  expect(() => workspace.restore(change)).toThrow(/File has changed/)
  expect(readFileSync(path, 'utf8')).toBe('external edit')

  writeFileSync(path, 'changed')
  workspace.restore(change)
  expect(readFileSync(path, 'utf8')).toBe('outside')
})

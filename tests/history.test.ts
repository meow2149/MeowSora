import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { createChatTransfer } from '../src/main/chat-transfer'
import { History } from '../src/main/codex/history'
import { Workspace } from '../src/main/workspace'
import { newProfile } from '../src/shared/schema'
import { createStore } from './fixtures'

function historyFixture() {
  const { db, base } = createStore()
  const request = vi.fn<(method: string, params?: unknown) => Promise<unknown>>()
  const client = { request, generation: 1 }
  const history = new History(db, client)
  const thread = db.all('thread')[0].id
  const session = db.put('session', {
    id: 'session',
    codexId: 'private',
    thread,
    bot: 'main',
    account: 'account',
    folder: db.workspace,
    contextKey: '',
    active: true,
    through: 1,
  })
  const message = db.put('message', {
    id: 'reply',
    task: 'task',
    thread,
    turnId: 'turn',
    codexThread: 'private',
    name: 'Sora',
    bot: 'main',
    time: 2,
    text: 'partial',
  })

  return { base, db, client, history, thread, message, session }
}

it('reads private turns through Codex, keeps local references and refreshes the search index', async () => {
  const { db, client, history, thread, message } = historyFixture()

  db.put('message', { ...message, bot: '', id: 'question', text: 'Question', name: 'You', time: 1 })
  client.request
    .mockRejectedValueOnce(Error('disconnected'))
    .mockResolvedValueOnce({
      data: [
        {
          turnId: 'turn',
          item: {
            type: 'userMessage',
            clientId: 'question',
            content: [{ type: 'text', text: 'Original' }],
          },
        },
        { turnId: 'turn', item: { type: 'agentMessage', text: 'Commentary' } },
      ],
      nextCursor: 'more',
    })
    .mockResolvedValueOnce({
      data: [
        { turnId: 'turn', item: { type: 'reasoning', content: ['private'] } },
        { turnId: 'turn', item: { type: 'agentMessage', text: 'Final answer' } },
      ],
      nextCursor: null,
    })

  expect((await history.messages(thread)).map((item) => item.text)).toEqual(['Question', 'partial'])
  const updated = await history.messages(thread)

  expect(updated.map((item) => item.text)).toEqual(['Original', 'Commentary\n\nFinal answer'])
  expect(client.request).toHaveBeenLastCalledWith(
    'thread/items/list',
    expect.objectContaining({ threadId: 'private', cursor: 'more' }),
  )
  expect(db.search('Final answer')).toMatchObject([{ id: 'reply', task: 'task' }])
  expect(db.search('partial')).toEqual([])
  expect(db.snapshot().threads[0].latest?.preview).toBe('Commentary Final answer')
  await history.messages(thread)
  expect(client.request).toHaveBeenCalledTimes(3)
})

it('displays only published group messages and deletes every member session even after a failed cleanup', async () => {
  const { db, history, client, message, session } = historyFixture()
  const nova = newProfile()

  db.saveProfile({ ...nova, name: 'Nova' })
  const team = newProfile('group')

  db.saveProfile({ ...team, name: 'Team', members: ['main', nova.id], lead: 'main' })
  const thread = db.all('thread', team.id)[0].id

  for (const bot of ['main', nova.id]) {
    db.put('session', { ...session, id: bot, bot, thread, codexId: bot })
  }

  db.put('message', { ...message, id: 'published', thread, codexThread: 'main', text: 'Group answer' })
  expect(await history.messages(thread)).toMatchObject([{ text: 'Group answer' }])
  expect(client.request).not.toHaveBeenCalled()

  db.deleteProfile(team.id, 'account')
  client.request.mockRejectedValueOnce(Error('offline')).mockResolvedValue({})
  await expect(history.flushDeletes()).rejects.toThrow(/retry/)
  expect(db.all('pendingDelete')).toHaveLength(1)
  await new History(db, client).flushDeletes()
  expect(client.request).toHaveBeenCalledWith('thread/delete', { threadId: 'main' })
  expect(client.request).toHaveBeenCalledWith('thread/delete', { threadId: nova.id })
  expect(client.request).not.toHaveBeenCalledWith('thread/delete', { threadId: 'private' })
  expect(db.all('pendingDelete')).toEqual([])
  expect(db.search('Group answer')).toEqual([])
  expect(db.get('message', 'reply')).toEqual(message)
})

it('deletes an attachment copy only when its final chat is removed and leaves the original intact', async () => {
  const { db, base, history, thread, message } = historyFixture()
  const original = join(base, 'project.txt')

  writeFileSync(original, 'example')
  const file = new Workspace(db).attach({
    data: '',
    path: original,
    name: 'project.txt',
    mime: 'text/plain',
  })
  const next = db.createThread('main')

  db.put('message', { ...message, attachments: [file] })
  db.put('message', { ...message, id: 'another', thread: next, attachments: [file] })
  db.batch(() => db.deleteThread(thread))
  await history.flushDeletes()
  expect(existsSync(file.path)).toBe(true)
  db.batch(() => db.deleteThread(next))
  await history.flushDeletes()
  expect(existsSync(file.path)).toBe(false)
  expect(readFileSync(original, 'utf8')).toBe('example')
})

it('exports only visible chat data and imports it without attaching a foreign Codex session', async () => {
  const { db, base, message } = historyFixture()
  const path = join(base, 'archive.json')

  db.put('message', {
    ...message,
    text: 'Token sk-0123456789abcdef',
    trace: [{ id: 'secret', tool: 'test', state: 'Done', input: 'confidential', output: '' }],
  })
  await createChatTransfer(db, () => 'account').transfer('export', path)
  const archive = readFileSync(path, 'utf8')

  expect(archive).not.toMatch(/confidential|0123456789abcdef|codexThread|turnId|contextKey/)
  const other = createStore()
  const { transfer, applyImport } = createChatTransfer(other.db, () => 'account')
  const preview = await transfer('import', path)

  if (!preview || typeof preview === 'string') {
    throw Error('Missing import preview')
  }

  applyImport(preview.id)
  expect(other.db.all('session')).toEqual([])
  expect(other.db.all('message')).toMatchObject([{ text: 'Token [redacted]', task: '' }])
})

it('does not splice imported messages into an existing Codex conversation', async () => {
  const { db, base, message } = historyFixture()
  const path = join(base, 'archive.json')
  const { transfer, applyImport } = createChatTransfer(db, () => 'account')

  writeFileSync(
    path,
    JSON.stringify({
      version: 1,
      profiles: db.all('profile'),
      threads: db.all('thread'),
      messages: [{ ...message, id: 'foreign', text: 'different conversation' }],
      memories: [],
    }),
  )
  const preview = await transfer('import', path)

  if (!preview || typeof preview === 'string') {
    throw Error('Missing import preview')
  }

  expect(preview.counts).toContainEqual({ label: 'messages', add: 0, skip: 1 })
  applyImport(preview.id)
  expect(db.all('message')).toEqual([message])
})

it('exports only current memories and binds the import preview to the selected workspace', async () => {
  const { db, base } = createStore()
  const path = join(base, 'archive.json')
  let workspace = 'workspace-personal'
  const { transfer, applyImport } = createChatTransfer(db, () => workspace)
  const memory = {
    id: 'same-id',
    scope: 'Global' as const,
    target: '',
    text: 'Private preference',
    time: 0,
    source: 'Manual',
  }

  db.remember(workspace, memory)
  db.remember('workspace-team', { ...memory, text: 'Team preference' })
  await transfer('export', path)
  const archive = readFileSync(path, 'utf8')

  expect(archive).toContain(memory.text)
  expect(archive).not.toMatch(/workspace-personal|workspace-team|Team preference/)
  workspace = ''
  await expect(transfer('import', path)).rejects.toThrow(/Sign in/)
  workspace = 'destination'
  const preview = await transfer('import', path)

  if (!preview || typeof preview === 'string') {
    throw Error('Missing import preview')
  }

  expect(preview.counts).toContainEqual({ label: 'memories', add: 1, skip: 0 })
  workspace = 'another'
  expect(() => applyImport(preview.id)).toThrow(/again/)
  expect(db.memories(workspace)).toEqual([])
  workspace = 'destination'
  const confirmed = await transfer('import', path)

  if (!confirmed || typeof confirmed === 'string') {
    throw Error('Missing import preview')
  }

  applyImport(confirmed.id)
  expect(db.memories(workspace)).toMatchObject([{ text: memory.text }])
  expect(db.memories('workspace-team')).toMatchObject([{ text: 'Team preference' }])
})

it('keeps pinned memories when an archive repeats their contents with different IDs', async () => {
  const { db, base } = createStore()
  const path = join(base, 'archive.json')
  const { transfer, applyImport } = createChatTransfer(db, () => 'owner')
  const saved = db.remember('owner', {
    id: 'local',
    scope: 'Global',
    target: '',
    text: 'Always format code',
    always: true,
    time: 1,
    source: 'Manual',
  })
  const repeated = { ...saved, id: 'other', text: '  always FORMAT code ', always: false }
  const added = { ...repeated, id: 'added', text: 'Use TypeScript' }

  writeFileSync(
    path,
    JSON.stringify({
      version: 1,
      profiles: [],
      messages: [],
      threads: [],
      memories: [repeated, added, { ...added, id: 'again' }],
    }),
  )

  const preview = await transfer('import', path)

  if (!preview || typeof preview === 'string') {
    throw Error('Missing import preview')
  }

  expect(preview.counts).toContainEqual({ label: 'memories', add: 1, skip: 2 })
  const recent = db.remember('owner', { ...added, id: 'recent', always: true })

  applyImport(preview.id)
  expect(db.memories('owner')).toEqual([recent, saved])
})

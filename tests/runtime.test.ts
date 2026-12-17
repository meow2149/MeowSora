import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { z } from 'zod'
import { Agents } from '../src/main/agents'
import { createChatTransfer } from '../src/main/chat-transfer'
import { Workspace } from '../src/main/workspace'
import { activeTask, newProfile } from '../src/shared/schema'
import type { Model, Profile } from '../src/shared/schema'
import { createStore } from './fixtures'

type Turn = z.infer<typeof turnParams> & { turnId: string }
type Notice = (method: string, params: unknown) => void

const turnParams = z.object({
  threadId: z.string(),
  clientUserMessageId: z.string(),
  input: z.array(z.looseObject({ type: z.string(), text: z.string().optional() })),
  model: z.string(),
  effort: z.string(),
  additionalContext: z.object({
    meowsora: z.object({ value: z.string(), kind: z.literal('untrusted') }).optional(),
  }),
})

const models: Model[] = [
  {
    id: 'default',
    name: 'Default',
    efforts: ['medium', 'high'],
    defaultEffort: 'medium',
    isDefault: true,
    vision: true,
  },
  {
    id: 'small',
    name: 'Small',
    efforts: ['low'],
    defaultEffort: 'low',
    isDefault: false,
    vision: false,
  },
]

class Server {
  generation = 1
  notices = new Set<Notice>()
  disconnects = new Set<(error: Error) => void>()
  calls: { method: string; params: unknown }[] = []
  turns: Turn[] = []
  resumes = ''
  steerError = ''
  beforeOpen?: () => Promise<void>
  tool?: (params: unknown) => Promise<unknown>
  onStart?: (turn: Turn) => void

  onToolCall(listener: (params: unknown) => Promise<unknown>) {
    this.tool = listener
  }

  onNotification(listener: Notice) {
    this.notices.add(listener)

    return () => this.notices.delete(listener)
  }

  onDisconnect(listener: (error: Error) => void) {
    this.disconnects.add(listener)

    return () => this.disconnects.delete(listener)
  }

  emit(method: string, params: unknown) {
    for (const listener of this.notices) {
      listener(method, params)
    }
  }

  async request(method: string, params?: unknown) {
    this.calls.push({ method, params })

    if (method === 'thread/start' || method === 'thread/resume') {
      await this.beforeOpen?.()

      const { threadId, cwd } = z.object({ threadId: z.string().optional(), cwd: z.string() }).parse(params)

      if (threadId && this.resumes) {
        throw Error(this.resumes)
      }

      return {
        thread: { id: threadId ?? crypto.randomUUID() },
        cwd,
        modelProvider: 'openai',
      }
    }

    if (method === 'turn/start') {
      const turn = { ...turnParams.parse(params), turnId: crypto.randomUUID() }

      this.turns.push(turn)
      this.onStart?.(turn)

      return { turn: { id: turn.turnId } }
    }

    if (method === 'turn/steer') {
      if (this.steerError) {
        throw Error(this.steerError)
      }

      return { turnId: z.object({ expectedTurnId: z.string() }).parse(params).expectedTurnId }
    }

    if (method === 'turn/interrupt') {
      const { threadId, turnId } = z.object({ threadId: z.string(), turnId: z.string() }).parse(params)

      this.emit('turn/completed', { threadId, turn: { id: turnId, status: 'interrupted' } })

      return {}
    }

    if (method === 'thread/unsubscribe') {
      return {}
    }

    throw Error('Unexpected RPC ' + method)
  }

  report(turn: Turn, total: number) {
    this.emit('thread/tokenUsage/updated', {
      ...turn,
      tokenUsage: {
        total: {
          inputTokens: total - 10,
          outputTokens: 10,
          cachedInputTokens: 0,
          cacheWriteInputTokens: 0,
          totalTokens: total,
        },
      },
    })
  }

  reply(turn: Turn, text: string) {
    this.emit('item/agentMessage/delta', { ...turn, itemId: 'answer', delta: text })
    this.emit('turn/completed', {
      threadId: turn.threadId,
      turn: {
        id: turn.turnId,
        status: 'completed',
        items: [{ id: 'answer', type: 'agentMessage', text }],
      },
    })
  }

  async next(index: number) {
    await vi.waitFor(() => expect(this.turns[index]).toBeDefined())

    return this.turns[index]
  }
}

function fixture() {
  const { db } = createStore()
  const identity = { id: 'account', models }
  const server = new Server()
  const files = new Workspace(db)
  const thread = db.all('thread', 'main')[0].id

  function start() {
    const agents = new Agents(db, server, { require: async () => identity }, files, vi.fn(), vi.fn())

    onTestFinished(() => agents.shutdown())

    return agents
  }

  function group(mode: Profile['mode'] = 'Manual') {
    db.saveProfile({ ...newProfile('bot', 'b'), name: 'Bee', model: 'small' })
    db.saveProfile({ ...newProfile('bot', 'c'), name: 'Cee' })
    db.saveProfile({
      ...newProfile('group', 'group'),
      name: 'Team',
      members: ['main', 'b', 'c'],
      lead: 'main',
      mode,
    })

    return db.all('thread', 'group')[0].id
  }

  async function wait(id: string) {
    await vi.waitFor(() => expect(activeTask(db.get('task', id).status)).toBe(false))

    return db.get('task', id).status
  }

  return {
    agents: start(),
    start,
    db,
    files,
    thread,
    identity,
    server,
    group,
    wait,
  }
}

it('resumes private threads after restart without replaying messages or counting cumulative usage twice', async () => {
  const { agents, db, start, thread, server, wait } = fixture()

  server.onStart = (turn) => {
    server.report(turn, server.turns.length * 100 - 10)
    server.report(turn, server.turns.length * 100)
    server.reply(turn, 'Answer')
  }

  expect(await wait(await agents.send(thread, 'First question'))).toBe('Completed')
  await agents.shutdown()

  const restarted = start()

  expect(await wait(await restarted.send(thread, 'Follow-up'))).toBe('Completed')
  expect(server.turns[1].threadId).toBe(server.turns[0].threadId)
  expect(server.turns[1].additionalContext).toEqual({})
  expect(server.calls[0].params).toMatchObject({
    modelProvider: 'openai',
    ephemeral: false,
    sandbox: 'danger-full-access',
    approvalPolicy: 'never',
  })
  expect(server.calls.filter(({ method }) => method === 'thread/resume')).toHaveLength(1)
  expect(db.all('usage').map((usage) => usage.total)).toEqual([100, 100])
  expect(db.all('message', thread).map((message) => message.text)).toEqual([
    'First question',
    'Answer',
    'Follow-up',
    'Answer',
  ])
  expect(db.get('message', server.turns[1].clientUserMessageId).turnId).toBe(server.turns[1].turnId)
  expect(server.notices.size + server.disconnects.size).toBe(0)
})

it('does not switch accounts, replay an ambiguous failure, or silently fork a healthy thread', async () => {
  const { agents, server, identity, thread, wait } = fixture()

  server.onStart = (turn) => server.reply(turn, 'Previous result')
  await wait(await agents.send(thread, 'First'))
  identity.id = 'different'
  await expect(agents.send(thread, 'Wrong account')).rejects.toThrow('another account')

  identity.id = 'account'
  server.resumes = 'Network error'
  expect(await wait(await agents.send(thread, 'Ambiguous request'))).toBe('Failed')
  expect(server.turns).toHaveLength(1)

  server.resumes = 'no rollout found for thread id 1'
  expect(await wait(await agents.send(thread, 'Continue'))).toBe('Completed')
  expect(server.turns[1].threadId).not.toBe(server.turns[0].threadId)

  const history = server.turns[1].additionalContext.meowsora?.value

  expect(history).toContain('Previous result')
  expect(history).not.toContain('Ambiguous request')
})

it('isolates pinned memories when another account opens a fresh chat with the same bot', async () => {
  const { agents, db, identity, server, thread, wait } = fixture()
  const personal = db.remember(identity.id, {
    id: 'preference',
    scope: 'Bot',
    target: 'main',
    text: 'Private preference',
    source: 'Manual',
    always: true,
    time: 1,
  })

  server.onStart = (turn) => server.reply(turn, 'Answer')
  await wait(await agents.send(thread, 'Hello'))
  expect(server.turns[0].additionalContext.meowsora?.value).toContain(personal.text)

  identity.id = 'different'
  server.onStart = undefined
  const root = await agents.send(db.createThread('main'), 'Hello')
  const other = await server.next(1)

  expect(other.additionalContext).toEqual({})
  await expect(
    server.tool?.({
      ...other,
      tool: 'remember',
      arguments: { text: 'Other preference', scope: 'personal', replaceId: personal.id },
    }),
  ).resolves.toMatchObject({ success: true })
  server.reply(other, 'Saved')
  expect(await wait(root)).toBe('Completed')
  expect(db.findMemory('account', personal.id)).toEqual(personal)
  expect(db.findMemory(identity.id, personal.id)).toBeUndefined()
})

it('steers live turns once, ignores stale events and interrupts the shared turn', async () => {
  const { agents, db, server, thread, wait } = fixture()
  const first = await agents.send(thread, 'Question')
  const turn = await server.next(0)
  const second = await agents.send(thread, 'Correction')

  await vi.waitFor(() => expect(db.get('task', second).started).toBe(true))
  expect(server.calls.find(({ method }) => method === 'turn/steer')?.params).toMatchObject({
    expectedTurnId: turn.turnId,
    clientUserMessageId: db.get('task', second).request,
  })

  server.reply({ ...turn, turnId: 'stale' }, 'Unrelated')
  server.emit('item/agentMessage/delta', { ...turn, itemId: 'partial', delta: 'Partial' })
  agents.control(second, 'stop')

  expect(await wait(first)).toBe('Cancelled')
  expect(await wait(second)).toBe('Cancelled')
  expect(server.turns).toHaveLength(1)
  expect(db.all('message', thread).filter((message) => message.bot)).toMatchObject([
    { text: 'Partial', error: 'Stopped', folder: db.workspace },
  ])
  expect(server.calls.filter(({ method }) => method === 'turn/interrupt')).toHaveLength(1)
})

it('starts a fresh turn only when the previous turn explicitly rejected a late steer', async () => {
  const { agents, server, thread, wait } = fixture()
  const first = await agents.send(thread, 'First')
  const initial = await server.next(0)

  server.steerError = 'no active turn to steer'

  const second = await agents.send(thread, 'Late')

  await vi.waitFor(() => expect(server.calls.some((call) => call.method === 'turn/steer')).toBe(true))
  server.reply(initial, 'Done')

  const next = await server.next(1)

  expect(next.threadId).toBe(initial.threadId)
  server.reply(next, 'Fresh')
  expect(await wait(first)).toBe('Completed')
  expect(await wait(second)).toBe('Completed')
})

it('isolates private and group participants and supplies only missed public messages on manual replies', async () => {
  const { agents, db, group, server, thread, wait } = fixture()
  const chat = group()

  db.put('settings', { ...db.prefs, thinking: 'high' }, 'app')
  server.onStart = (turn) => server.reply(turn, 'Response ' + server.turns.length)
  await expect(agents.send(chat, 'No recipient')).rejects.toThrow('Mention')
  await wait(await agents.send(thread, 'Private detail'))
  await wait(await agents.send(chat, '@Sora First'))
  await wait(await agents.send(chat, '@Bee Second'))

  const quoted = db.all('message', chat).find((message) => message.bot === 'main')

  await wait(await agents.send(chat, 'Follow-up', quoted?.id))
  await wait(await agents.send(chat, '@Sora Last'))

  const [privateTurn, sora, bee, followUp, last] = server.turns

  expect(new Set([privateTurn.threadId, sora.threadId, bee.threadId]).size).toBe(3)
  expect(bee.model).toBe('small')
  expect(bee.effort).toBe('low')
  expect(sora.effort).toBe('high')
  expect(bee.additionalContext.meowsora?.value).toContain('Response 2')
  expect(bee.additionalContext.meowsora?.value).not.toContain('Private detail')
  expect(followUp.threadId).toBe(sora.threadId)
  expect(followUp.additionalContext.meowsora?.value).toContain('Response 3')
  expect(followUp.additionalContext.meowsora?.value).not.toContain('@Sora First')
  expect(last.additionalContext).toEqual({})
})

it.each(['Completed', 'Cancelled'])(
  'rechecks earlier group requests skipped before acceptance until they resolve as %s',
  async (status) => {
    const { agents, db, server, group, wait, start } = fixture()
    const chat = group()
    const gate = Promise.withResolvers<void>()

    server.beforeOpen = () => {
      server.beforeOpen = undefined

      return gate.promise
    }

    const first = await agents.send(chat, '@Sora First')

    try {
      const second = await agents.send(chat, '@Bee Second')
      const bee = await server.next(0)

      expect(bee.additionalContext).toEqual({})
      server.reply(bee, 'Answered second')
      expect(await wait(second)).toBe('Completed')

      if (status === 'Cancelled') {
        agents.control(first, 'stop')
      }
    } finally {
      gate.resolve()
    }

    if (status === 'Completed') {
      server.reply(await server.next(1), 'Answered first')
    }

    expect(await wait(first)).toBe(status)
    await agents.shutdown()

    const restarted = start()

    server.onStart = (turn) => server.reply(turn, 'Followed up')
    await wait(await restarted.send(chat, '@Bee Third'))
    const history = server.turns.at(-1)?.additionalContext.meowsora?.value ?? ''

    if (status === 'Completed') {
      expect(history).toContain('@Sora First')
      expect(history).toContain('Answered first')
    } else {
      expect(history).not.toContain('@Sora First')
    }

    expect(db.all('session', chat).find((session) => session.bot === 'b')?.pending).toBeUndefined()
    await wait(await restarted.send(chat, '@Bee Fourth'))
    expect(server.turns.at(-1)?.additionalContext).toEqual({})
  },
)

it('invokes a skill after a manual group mention and rejects the same syntax when disabled', async () => {
  const { agents, db, server, group, wait } = fixture()
  const chat = group()
  const skill = db.put('skill', {
    id: 'skill',
    name: 'proof',
    enabled: true,
    source: '',
    path: db.workspace,
    description: '',
  })

  server.onStart = (turn) => server.reply(turn, 'Proofread')
  expect(await wait(await agents.send(chat, '@Bee /proof check'))).toBe('Completed')
  expect(server.turns[0].input).toContainEqual({
    type: 'skill',
    name: skill.name,
    path: join(skill.path, 'SKILL.md'),
  })

  db.put('skill', { ...skill, enabled: false })
  await expect(agents.send(chat, '@Bee /proof check')).rejects.toThrow('Enable this skill')
  expect(server.turns).toHaveLength(1)
})

it.each(['Cancelled', 'Failed'])(
  'excludes a broadcast from later prompts when it was %s before any member accepted it',
  async (status) => {
    const { agents, db, identity, server, group, wait } = fixture()
    const chat = group()
    const gate = Promise.withResolvers<void>()
    const path = join(db.workspace, 'private.txt')

    writeFileSync(path, 'fixture')
    db.put('attachment', { id: 'file', path, name: 'private.txt', mime: 'text/plain', size: 7 })
    server.beforeOpen = () => gate.promise
    const root = await agents.send(chat, '@everyone Private draft', undefined, ['file'])

    if (status === 'Cancelled') {
      agents.control(root, 'stop')
      gate.resolve()
    } else {
      gate.reject(Error('Unavailable'))
    }

    expect(await wait(root)).toBe(status)
    expect(server.turns).toHaveLength(0)

    if (status === 'Failed') {
      // No Codex session was created to bind the chat to the first account.
      identity.id = 'different'
    }

    server.beforeOpen = undefined
    server.onStart = (turn) => server.reply(turn, 'Answered')
    expect(await wait(await agents.send(chat, '@Bee Hello'))).toBe('Completed')
    expect(server.turns[0].additionalContext).toEqual({})
  },
)

it('keeps parallel replies delivered after another participant has started and preserves partial success', async () => {
  const { agents, db, server, group, wait } = fixture()
  const chat = group()
  const root = await agents.send(chat, '@everyone Help')
  const turns = await Promise.all([server.next(0), server.next(1), server.next(2)])
  const sessions = db.all('session', chat)

  function turnFor(bot: string) {
    const thread = sessions.find((session) => session.bot === bot)
    const turn = turns.find((entry) => entry.threadId === thread?.codexId)

    if (!turn) {
      throw Error('Missing member turn')
    }

    return turn
  }

  server.reply(turnFor('main'), 'First result')
  server.reply(turnFor('b'), 'Late result')
  const failed = turnFor('c')

  server.emit('turn/completed', {
    threadId: failed.threadId,
    turn: { id: failed.turnId, status: 'failed', error: { message: 'Unavailable' } },
  })

  expect(await wait(root)).toBe('Failed')
  const follow = await agents.send(chat, '@Sora Review')
  const next = await server.next(3)

  expect(next.additionalContext.meowsora?.value).toContain('Late result')
  expect(next.additionalContext.meowsora?.value).not.toContain('Unavailable')
  expect(next.additionalContext.meowsora?.value).not.toContain('First result')
  server.reply(next, 'Reviewed')
  expect(await wait(follow)).toBe('Completed')
})

it.each([
  { text: '@everyone Review', count: 3, steer: false },
  { text: '@Sora @Bee Review', count: 2, steer: false },
  { text: '@Sora @Bee Review', count: 2, steer: true },
])('blocks duplicate delegation for $text (steer = $steer)', async ({ text, count, steer }) => {
  const { agents, db, server, group, wait } = fixture()
  const chat = group('Coordinator')
  const initial = steer ? await agents.send(chat, 'Plan') : undefined

  if (initial) {
    await server.next(0)
  }

  const root = await agents.send(chat, text)

  await server.next(count - 1)

  const coordinator = db.all('session', chat).find((entry) => entry.bot === 'main')
  const lead = server.turns.find((turn) => turn.threadId === coordinator?.codexId)

  if (!lead) {
    throw Error('Missing coordinator turn')
  }

  for (const turn of server.turns) {
    if (turn !== lead) {
      server.reply(turn, 'Reviewed')
    }
  }

  server.onStart = (turn) => server.reply(turn, 'Duplicate')
  const steps = [{ bot: 'Bee', request: 'Review', check: '', stage: 1 }]

  await expect(server.tool?.({ ...lead, tool: 'delegate', arguments: { steps } })).resolves.toMatchObject({
    success: false,
  })
  server.reply(lead, 'Done')
  expect(await wait(root)).toBe('Completed')
  expect(server.turns).toHaveLength(count)
  expect(db.all('task', chat)).toHaveLength(count + (initial ? 2 : 1))
  if (initial) {
    expect(await wait(initial)).toBe('Completed')
  }
})

it.each(['@everyone Review', '@Sora @Bee Review'])(
  'does not replay a directly routed update (%s) as an instruction in a later stage',
  async (text) => {
    const { agents, server, group, wait } = fixture()
    const chat = group('Coordinator')
    const root = await agents.send(chat, 'Plan')
    const lead = await server.next(0)
    const steps = [
      { bot: 'Bee', request: 'Research', check: '', stage: 1 },
      { bot: 'Cee', request: 'Design', check: '', stage: 2 },
    ]
    const assignment = server.tool?.({ ...lead, tool: 'delegate', arguments: { steps } })
    const first = await server.next(1)

    server.onStart = (turn) => server.reply(turn, 'Done')
    const update = await agents.send(chat, text)

    await vi.waitFor(() =>
      expect(server.calls.filter(({ method }) => method === 'turn/steer')).toHaveLength(2),
    )
    server.reply(first, 'Researched')
    await expect(assignment).resolves.toMatchObject({ success: true })
    server.reply(lead, 'Finished')
    expect(await Promise.all([root, update].map(wait))).toEqual(['Completed', 'Completed'])

    const later = server.turns.at(-1)?.input[0].text

    expect(later).toContain('Design')
    expect(later).not.toContain(text)

    expect(await wait(await agents.send(chat, '@Cee Next'))).toBe('Completed')
    const history = server.turns.at(-1)?.additionalContext.meowsora?.value ?? ''

    if (text.startsWith('@everyone')) {
      expect(history).not.toContain(text)
    } else {
      expect(history).toContain(text)
    }
  },
)

it('passes accepted coordinator corrections and only the latest files to delegated work', async () => {
  const { agents, db, server, group, wait } = fixture()
  const chat = group('Coordinator')

  for (const id of ['old', 'new']) {
    const name = id + '.png'
    const path = join(db.workspace, name)

    writeFileSync(path, 'fixture')
    db.put('attachment', { id, path, name, mime: 'image/png', size: 7 })
  }

  const root = await agents.send(chat, 'Edit this image', undefined, ['old'])
  const lead = await server.next(0)
  const correction = await agents.send(chat, 'Review the replacement instead', undefined, ['new'])
  const final = await agents.send(chat, 'No edits')
  const steps = [{ bot: 'Cee', request: 'Check the image', check: 'Report issues', stage: 1 }]
  const assignment = server.tool?.({ ...lead, tool: 'delegate', arguments: { steps } })
  const worker = await server.next(1)

  expect(worker.input[0].text).toMatch(/Edit this image.*Review the replacement instead.*No edits/s)
  expect(worker.input.filter((item) => item.type === 'localImage')).toEqual([
    { type: 'localImage', path: join(db.workspace, 'new.png') },
  ])
  expect(JSON.stringify(worker)).not.toContain('old.png')
  expect(worker.additionalContext.meowsora?.value).not.toContain('Edit this image')
  server.reply(worker, 'Reviewed')
  await expect(assignment).resolves.toMatchObject({ success: true })
  server.reply(lead, 'Done')
  expect(await Promise.all([root, correction, final].map(wait))).toEqual([
    'Completed',
    'Completed',
    'Completed',
  ])
})

it('allows only the coordinator to delegate and blocks dependent steps after a failed stage', async () => {
  const { agents, db, server, group, wait } = fixture()
  const chat = group('Coordinator')
  const root = await agents.send(chat, 'Plan')
  const lead = await server.next(0)
  const steps = [
    { bot: 'Bee', request: 'Research', check: 'Accurate', stage: 1 },
    { bot: 'Cee', request: 'Design', check: 'Simple', stage: 1 },
    { bot: 'Bee', request: 'Verify', check: 'Complete', stage: 2 },
  ]
  const assignment = server.tool?.({ ...lead, tool: 'delegate', arguments: { steps } })
  const [one, two] = await Promise.all([server.next(1), server.next(2)])

  await expect(server.tool?.({ ...one, tool: 'delegate', arguments: { steps } })).resolves.toMatchObject({
    success: false,
  })

  server.reply(one, 'Study complete')
  server.emit('turn/completed', {
    threadId: two.threadId,
    turn: { id: two.turnId, status: 'failed', error: { message: 'Failed design' } },
  })

  expect(JSON.stringify(await assignment)).toContain('Study complete')
  expect(db.all('task', chat).find((task) => task.title === 'Verify')?.status).toBe('Cancelled')
  server.reply(lead, 'Partial result')
  expect(await wait(root)).toBe('Failed')
  expect(server.turns).toHaveLength(3)
})

it('loads explicit skills and attachments and limits memory and bot tools to the current turn', async () => {
  const { agents, db, server, thread, wait } = fixture()
  const path = join(db.workspace, 'image.png')

  writeFileSync(path, 'fixture')
  db.put('attachment', { id: 'img', path, name: 'image.png', mime: 'image/png', size: 7 })
  db.put('skill', {
    id: 'skill',
    name: 'proof',
    enabled: true,
    source: '',
    path: db.workspace,
    description: '',
  })
  db.saveProfile({ ...db.get('profile', 'main'), folder: db.workspace })
  const root = await agents.send(thread, '/proof', undefined, ['img'])
  const turn = await server.next(0)

  expect(turn.input).toContainEqual({ type: 'localImage', path })
  expect(turn.input).toContainEqual({ type: 'skill', name: 'proof', path: join(db.workspace, 'SKILL.md') })

  const request = {
    ...turn,
    tool: 'remember',
    arguments: { text: 'Preferred package manager', scope: 'project' },
  }

  await expect(server.tool?.(request)).resolves.toMatchObject({ success: true })
  await expect(
    server.tool?.({
      ...turn,
      tool: 'create_bot',
      arguments: { name: 'Writer', instructions: 'Write', description: 'Editor' },
    }),
  ).resolves.toMatchObject({ success: true })
  server.reply(turn, 'Created')
  expect(await wait(root)).toBe('Completed')
  expect(db.all('profile').some((profile) => profile.name === 'Writer')).toBe(true)
  await expect(server.tool?.(request)).resolves.toMatchObject({ success: false })

  const next = await agents.send(thread, 'Package manager')
  const recalled = await server.next(1)

  expect(recalled.additionalContext.meowsora?.value).toContain('Preferred package manager')
  server.reply(recalled, 'Recalled')
  expect(await wait(next)).toBe('Completed')
})

it('never offers to restore a user edit made during a read-only command', async () => {
  const { agents, db, server, thread, wait } = fixture()
  const path = join(db.workspace, 'notes.md')

  writeFileSync(path, 'before')
  const root = await agents.send(thread, 'Show the working directory')
  const turn = await server.next(0)
  const command = { type: 'commandExecution', id: 'pwd', command: 'pwd' }

  server.emit('item/started', { ...turn, item: { ...command, status: 'inProgress' } })
  writeFileSync(path, 'my manual edit')
  server.emit('item/completed', { ...turn, item: { ...command, status: 'completed', exitCode: 0 } })
  server.reply(turn, 'Done')

  expect(await wait(root)).toBe('Completed')
  const shell = db.all('message', thread).at(-1)?.trace?.[0]

  expect(shell?.tool).toBe('shell')
  expect(shell?.changes).toBeUndefined()
  expect(db.all('change')).toEqual([])
  expect(readFileSync(path, 'utf8')).toBe('my manual edit')
})

it('ignores unfinished, failed and declined patches even if matching files appear', async () => {
  const { agents, db, server, thread, wait } = fixture()
  const root = await agents.send(thread, 'Try editing')
  const turn = await server.next(0)

  for (const status of ['inProgress', 'failed', 'declined']) {
    const path = join(db.workspace, status + '.txt')
    const changes = [{ path, kind: { type: 'add' }, diff: 'text' }]

    server.emit(status === 'inProgress' ? 'item/started' : 'item/completed', {
      ...turn,
      item: { type: 'fileChange', id: status, status, changes },
    })
    writeFileSync(path, 'text')
  }

  server.reply(turn, 'Done')
  expect(await wait(root)).toBe('Completed')
  expect(db.all('change')).toEqual([])
})

it('verifies repeated edits in order and counts duplicate completion events only once', async () => {
  const { agents, db, files, server, thread, wait } = fixture()
  const path = join(db.workspace, 'notes.md')
  const root = await agents.send(thread, 'Make two edits')
  const turn = await server.next(0)
  const create = {
    type: 'fileChange',
    status: 'completed',
    id: 'one',
    changes: [{ path, kind: { type: 'add' }, diff: 'created\n' }],
  }
  const update = {
    ...create,
    id: 'two',
    changes: [
      { path, kind: { type: 'update', move_path: null }, diff: '@@ -1 +1 @@\n-created\n+updated\n' },
    ],
  }

  writeFileSync(path, 'created\n')
  server.emit('item/completed', { ...turn, item: create })
  writeFileSync(path, 'updated\n')
  server.emit('item/completed', { ...turn, item: update })
  server.emit('turn/completed', {
    threadId: turn.threadId,
    turn: { id: turn.turnId, status: 'completed', items: [create, update] },
  })

  expect(await wait(root)).toBe('Completed')
  const trace = db.all('message', thread).at(-1)?.trace
  const changes = db.all('change')

  expect(changes).toHaveLength(1)
  expect(trace?.[0].changes).toBeUndefined()
  expect(trace?.[1].changes).toEqual([{ path: 'notes.md', id: changes[0].id }])
  files.restore(changes[0].id)
  expect(existsSync(path)).toBe(false)
})

it('keeps verified edits and public summaries after a disconnect without replaying the turn', async () => {
  const { agents, db, files, server, thread, wait } = fixture()
  const path = join(db.workspace, 'result.txt')
  const other = join(db.workspace, 'manual.txt')

  writeFileSync(path, 'before')
  const root = await agents.send(thread, 'Edit')
  const turn = await server.next(0)

  writeFileSync(path, 'after')
  writeFileSync(other, 'user notes')
  server.emit('item/completed', {
    ...turn,
    item: { type: 'reasoning', id: 'summary', summary: ['Public'], content: ['Hidden'] },
  })
  server.emit('item/completed', {
    ...turn,
    item: {
      type: 'fileChange',
      id: 'edit',
      status: 'completed',
      changes: [
        {
          path,
          kind: { type: 'update', move_path: null },
          diff: '@@ -1 +1 @@\n-before\n\\ No newline at end of file\n+after\n\\ No newline at end of file\n',
        },
      ],
    },
  })
  server.emit('item/completed', {
    ...turn,
    item: {
      type: 'commandExecution',
      id: 'check',
      command: 'check',
      aggregatedOutput: 'Failed',
      status: 'failed',
      exitCode: 3,
    },
  })

  for (const listener of server.disconnects) {
    listener(Error('Lost connection'))
  }

  expect(await wait(root)).toBe('Failed')
  const reply = db.all('message', thread).at(-1)
  const shell = reply?.trace?.at(-1)
  const change = reply?.trace?.[1].changes?.[0]

  expect(reply?.error).toBe('Lost connection')
  expect(reply?.trace?.[0].output).toBe('Public')
  expect(shell?.exitCode).toBe(3)
  expect(shell?.changes).toBeUndefined()
  expect(server.turns).toHaveLength(1)
  expect(db.all('change')).toHaveLength(1)

  if (!change) {
    throw Error('Expected a restorable change')
  }

  files.restore(change.id)
  expect(readFileSync(path, 'utf8')).toBe('before')
  expect(readFileSync(other, 'utf8')).toBe('user notes')
})

it('discards uncommitted partial text when Codex replaces a response after steering', async () => {
  const { agents, db, server, thread, wait } = fixture()
  const first = await agents.send(thread, 'Initial')
  const turn = await server.next(0)

  server.emit('item/agentMessage/delta', { ...turn, itemId: 'discarded', delta: 'Superseded' })

  const second = await agents.send(thread, 'Correction')

  await vi.waitFor(() => expect(db.get('task', second).started).toBe(true))
  server.reply(turn, 'Final')
  expect(await wait(first)).toBe('Completed')
  expect(await wait(second)).toBe('Completed')
  expect(
    db
      .all('message', thread)
      .filter((entry) => entry.bot)
      .map((entry) => entry.text),
  ).toEqual(['Final'])
})

it('stops delegates during shutdown without starting later work or leaving active tasks', async () => {
  const { agents, db, server, group } = fixture()
  const chat = group('Coordinator')

  await agents.send(chat, 'Plan')

  const lead = await server.next(0)
  const steps = [
    { bot: 'Bee', request: 'Research', check: '', stage: 1 },
    { bot: 'Cee', request: 'Review', check: '', stage: 2 },
  ]

  const assignment = server.tool?.({ ...lead, tool: 'delegate', arguments: { steps } })

  await server.next(1)
  await agents.shutdown()
  await assignment

  expect(db.activeTasks()).toEqual([])
  expect(server.turns).toHaveLength(2)
  expect(server.calls.filter(({ method }) => method === 'turn/interrupt')).toHaveLength(2)
  expect(server.notices.size + server.disconnects.size).toBe(0)
})

it('omits remember arguments from tool traces and scopes chat references to their account', async () => {
  const { agents, db, server, thread, wait } = fixture()
  const memory = db.remember('account', {
    id: 'shared-id',
    scope: 'Global',
    target: '',
    text: 'Private note',
    always: true,
    time: 1,
    source: 'Manual',
  })

  db.remember('other', { ...memory, text: 'Different note' })
  const task = await agents.send(thread, 'Hello')
  const turn = await server.next(0)

  server.emit('item/completed', {
    ...turn,
    item: {
      type: 'dynamicToolCall',
      id: 'private',
      status: 'completed',
      tool: 'remember',
      arguments: { text: 'Updated private note', scope: 'global', replaceId: memory.id },
      contentItems: [{ text: 'Saved to Global memory.' }],
      success: true,
    },
  })
  server.reply(turn, 'Saved')
  expect(await wait(task)).toBe('Completed')
  const reply = db.all('message', thread).at(-1)

  expect(reply?.trace).toMatchObject([{ tool: 'remember', input: '', output: 'Saved to Global memory.' }])
  expect(reply?.memories).toEqual([db.snapshot('account').memories[0].reference])
  expect(reply?.memories).not.toContain(db.snapshot('other').memories[0].reference)
  expect(JSON.stringify(db.search('Saved'))).not.toContain('Updated private note')
})

it('keeps deleted secrets and database credentials out of edit traces and restore snapshots', async () => {
  const { agents, db, server, thread, wait } = fixture()
  const task = await agents.send(thread, 'Update local settings')
  const turn = await server.next(0)
  const path = join(db.workspace, 'connection.txt')
  const uri = 'postgres://example:private-value@localhost/store'

  writeFileSync(path, uri)
  server.emit('item/completed', {
    ...turn,
    item: {
      type: 'fileChange',
      id: 'edit',
      status: 'completed',
      changes: [
        { path: join(db.workspace, 'private.pem'), kind: { type: 'delete' }, diff: 'private-key-material' },
        { path, kind: { type: 'add' }, diff: uri },
      ],
    },
  })
  server.reply(turn, 'Updated')
  expect(await wait(task)).toBe('Completed')
  const trace = db.all('message', thread).at(-1)?.trace

  expect(trace).toMatchObject([{ tool: 'edit', output: '' }])
  expect(JSON.stringify(trace)).not.toMatch(/private-value|private-key-material/)
  expect(db.all('change')).toEqual([])
})

it('keeps undelivered group messages visible but out of model context after an archive round trip', async () => {
  const source = fixture()
  const chat = source.group()
  const archive = join(source.db.dir, 'history.json')

  source.server.beforeOpen = async () => {
    throw Error('Unavailable')
  }

  expect(await source.wait(await source.agents.send(chat, '@everyone Unsent draft'))).toBe('Failed')
  source.server.beforeOpen = undefined
  source.server.onStart = (turn) => source.server.reply(turn, 'Public reply')
  await source.wait(await source.agents.send(chat, '@Bee Accepted'))
  await createChatTransfer(source.db, () => 'account').transfer('export', archive)

  const { db, agents, server, wait } = fixture()
  const { transfer, applyImport } = createChatTransfer(db, () => 'account')
  const preview = await transfer('import', archive)

  if (!preview || typeof preview === 'string') {
    throw Error('Missing import preview')
  }

  applyImport(preview.id)
  expect(db.all('message', chat).map((item) => item.text)).toContain('@everyone Unsent draft')
  server.onStart = (turn) => server.reply(turn, 'Done')
  await wait(await agents.send(chat, '@Sora Continue'))
  const context = server.turns[0].additionalContext.meowsora?.value

  expect(context).toContain('@Bee Accepted')
  expect(context).toContain('Public reply')
  expect(context).not.toContain('Unsent draft')
})

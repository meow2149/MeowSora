import { assert, it, expect, onTestFinished, vi } from 'vitest'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Agents } from '../src/main/agents'
import type { Store } from '../src/main/store'
import { Providers } from '../src/main/providers'
import { Extensions } from '../src/main/extensions'
import { Workspace } from '../src/main/workspace'
import { newProfile } from '../src/shared/schema'
import { createStore } from './fixtures'
import { serveModel } from './local-api'
import type { Responder } from './local-api'

const windows = process.platform === 'win32'
const shellTool = windows ? 'powershell' : 'bash'

function useEmptyPath(directory: string) {
  vi.stubEnv('PATH', directory)
  onTestFinished(() => {
    vi.unstubAllEnvs()
  })
}

function fixture() {
  const { base, db, vault } = createStore()
  const providers = new Providers(vault, () => {})
  const ext = new Extensions(vault, () => {})

  onTestFinished(() => ext.close())

  const files = new Workspace(db)

  const agents = new Agents(
    db,
    providers,
    ext,
    files,
    () => {},
    () => {},
  )

  onTestFinished(() => agents.shutdown())

  return {
    base,
    db,
    providers,
    agents,
    files,
    ext,
  }
}

async function localApi(providers: Providers, respond: Responder) {
  const server = await serveModel(respond)

  onTestFinished(server.close)

  providers.connect(
    {
      id: 'local',
      auth: 'local',
      provider: 'custom',
      models: ['local'],
      name: 'Test',
      vision: false,
      baseUrl: server.baseUrl,
      window: 32000,
    },
    '',
  )
}

async function finish(db: Store, key: string) {
  const task = await vi.waitUntil(
    () => {
      const current = db.get('task', key)

      return ['Failed', 'Completed', 'Cancelled'].includes(current.status) && current
    },
    { timeout: 6500, interval: 25 },
  )

  expect(task.status, task.result).toBe('Completed')
}

it('connects stdio MCP, uses its tool in Pi and includes a manually assigned skill', async () => {
  const { db, base, providers, agents, ext } = fixture()
  const folder = join(base, 'proof')

  mkdirSync(folder)
  writeFileSync(
    join(folder, 'SKILL.md'),
    '---\nname: proof\ndescription: Check a proof\n---\nInspect the evidence first.',
  )
  await ext.install(folder)

  const lifecycle = join(base, 'mcp-lifecycle.txt')

  await ext.server({
    id: '',
    name: 'fixture',
    config: JSON.stringify({
      command: process.execPath,
      args: [join(import.meta.dirname, 'mcp-fixture.mjs'), lifecycle],
    }),
  })

  const server = db.all('server')[0]

  await ext.test(server.id)
  expect(db.get('server', server.id).tools).toEqual(['echo'])
  await ext.stop(server.id)
  expect(db.get('server', server.id).status).toBe('Disconnected')
  db.saveProfile({
    ...db.get('profile', 'main'),
    servers: [server.id],
    skills: [db.all('skill')[0].id],
  })

  let list: string[] = []
  let prompt = ''
  let result = ''

  await localApi(providers, (n, message, tools) => {
    if (n === 1) {
      list = tools
      prompt = message

      const tool = tools.find((t) => t.includes('echo'))

      if (tool) {
        return {
          tool,
          args: {},
        }
      }
    }

    result = message

    return 'Done.'
  })

  await finish(db, agents.send(db.all('thread')[0].id, '/proof check'))
  expect(prompt).toContain('Inspect the evidence first.')
  expect(list).toContainEqual(expect.stringContaining('echo'))
  expect(result).toContain('Echo confirmed')
  // Both the connection test and the agent turn must close their own stdio server.
  expect(readFileSync(lifecycle, 'utf8')).toBe('start\nstop\nstart\nstop\n')
}, 15000)

it('creates a bot from a Pi tool call and assigns parallel tasks before a dependent handoff', async () => {
  const { db, providers, agents } = fixture()

  const steps = [
    {
      bot: 'Writer',
      request: 'Write notes',
      check: 'Describe decisions',
      stage: 1,
    },
    {
      bot: 'Reader',
      request: 'Read source',
      check: 'Find details',
      stage: 1,
    },
    {
      bot: 'Reader',
      request: 'Review notes',
      check: 'Verify notes',
      stage: 2,
    },
  ]

  const bothStarted = Promise.withResolvers<void>()
  let handoff = ''

  await localApi(providers, async (n, message) => {
    if (n === 1) {
      return {
        tool: 'create_bot',
        args: {
          name: 'Writer',
          description: 'Technical writer',
          instructions: 'Take notes',
        },
      }
    }

    if (n === 3) {
      return {
        tool: 'delegate',
        args: { steps },
      }
    }

    if (n === 4 || n === 5) {
      // The first branch must still be running when the second request arrives.
      if (n === 5) {
        bothStarted.resolve()
      }

      await bothStarted.promise

      return 'Report number ' + n
    }

    if (n === 6) {
      handoff = message
    }

    return 'Done.'
  })

  await finish(db, agents.send(db.all('thread')[0].id, 'Create a technical writer.'))

  const writer = db.all('profile').find((profile) => profile.name === 'Writer')

  assert.isDefined(writer)

  const reader = { ...newProfile(), name: 'Reader' }

  db.saveProfile(reader)

  const group = {
    ...newProfile('group'),
    name: 'Team',
    members: ['main', writer.id, reader.id],
    lead: 'main',
  }

  db.saveProfile(group)
  await finish(db, agents.send(db.all('thread', group.id)[0].id, 'Prepare a report together.'))
  expect(handoff).toContain('Report number 4')
  expect(handoff).toContain('Report number 5')
  expect(db.all('usage')).toHaveLength(7)
}, 15000)

it('refreshes the summary when older messages are added and meters the extra calls', async () => {
  const { db, providers, agents } = fixture()
  const thread = db.all('thread')[0].id
  const inputs: string[] = []

  await localApi(providers, (n, body) => {
    inputs.push(body)

    if (n === 1) {
      return 'Previously discussed: frontend.'
    }

    return n === 3 ? 'Previously discussed: server.' : 'OK'
  })

  const earlier = {
    id: 'old',
    thread,
    bot: '',
    name: 'You',
    time: 1,
    task: '',
    text: 'frontend' + 'a'.repeat(42000),
  }

  db.put('message', earlier)
  await finish(db, agents.send(thread, 'Continue'))
  expect(inputs[1]).toContain('Previously discussed: frontend.')
  expect(db.get('message', 'old').text).toHaveLength(42008)
  db.put('message', {
    ...earlier,
    id: 'oldest',
    time: 0,
    text: 'server',
  })
  await finish(db, agents.send(thread, 'Continue again'))
  expect(inputs[2]).toContain('server')
  expect(inputs[3]).toContain('Previously discussed: server.')
  expect(db.all('usage')).toHaveLength(4)
})

it('pauses before a tool, resumes, then stops queued requests without executing them', async () => {
  const { db, providers, agents } = fixture()
  const thread = db.all('thread')[0].id
  const response = Promise.withResolvers<void>()
  let calls = 0

  await localApi(providers, async (n) => {
    calls++

    if (n === 1) {
      await response.promise

      return {
        tool: 'write',
        args: { path: 'paused.txt', content: 'resumed' },
      }
    }

    return 'Done'
  })

  const root = agents.send(thread, 'Create a file')
  const next = agents.send(thread, 'Skip me')

  agents.control(next, 'stop')
  await expect.poll(() => calls).toBe(1)
  agents.control(root, 'pause')
  response.resolve()
  await expect.poll(() => db.all('usage')).toHaveLength(1)
  expect(db.get('task', root).status).toBe('Paused')
  expect(db.all('change')).toHaveLength(0)
  agents.control(root, 'resume')
  await finish(db, root)
  expect(readFileSync(join(db.workspace, 'paused.txt'), 'utf8')).toBe('resumed')
  expect(db.get('task', next).status).toBe('Cancelled')
  expect(calls).toBe(2)
  expect(db.all('usage')).toHaveLength(2)
  expect(db.all('change')).toHaveLength(1)
  expect(db.all('message').at(-1)?.text).toBe('Done')
})

it('selects a specialist in Auto, routes a Manual reply and accounts for routing separately', async () => {
  const { db, providers, agents } = fixture()

  const expert = {
    ...newProfile(),
    name: 'Nova',
    description: 'Reviews documents',
  }

  db.saveProfile(expert)

  const g = {
    ...newProfile('group'),
    name: 'Editorial',
    lead: 'main',
    members: ['main', expert.id],
    mode: 'Auto' as const,
  }

  db.saveProfile(g)

  const thread = db.all('thread', g.id)[0].id

  await localApi(providers, (n) => (n === 1 ? '1' : 'Reviewed.'))

  const id = agents.send(thread, 'Review this document')

  await finish(db, id)

  const answer = db.all('message', thread).at(-1)

  assert.isDefined(answer)

  expect(answer.bot).toBe(expert.id)
  expect(db.all('usage').map((u) => u.bot)).toEqual(['main', expert.id])

  db.saveProfile({ ...newProfile(), name: 'Mio' })
  db.saveProfile({ ...g, mode: 'Manual' })
  expect(() => agents.send(thread, '@Mio Check once more')).toThrow(/Mention a member/)
  expect(() => agents.send(thread, 'Check once more')).toThrow(/Mention a member/)
  await finish(db, agents.send(thread, 'Check once more', answer.id))
  expect(db.all('message', thread).at(-1)?.bot).toBe(expert.id)
  expect(db.all('usage')).toHaveLength(3)
})

it('reports missing Git for Git changes and GitHub skills while local skills still install', async () => {
  const { base, files, ext } = fixture()
  const folder = join(base, 'example')

  mkdirSync(folder)
  useEmptyPath(folder)
  writeFileSync(
    join(folder, 'SKILL.md'),
    '---\nname: example\ndescription: Local example\n---\nCheck files.',
  )

  await expect(files.git('main')).rejects.toThrow(/Git is installed/)
  await expect(ext.install('https://github.com/example/skill')).rejects.toThrow(/Install Git/)
  await expect(ext.install(folder)).resolves.toBe('example')
})

it('runs the platform shell without Git in the assigned project and recalls project memory', async () => {
  const { base, db, providers, agents } = fixture()
  const folder = join(base, 'Sample project')

  mkdirSync(folder)
  db.saveProfile({ ...db.get('profile', 'main'), folder })

  useEmptyPath(folder)

  const command = windows
    ? 'Set-Content -LiteralPath marker.txt -Value workdir-ok -Encoding ascii -NoNewline; Get-Content marker.txt'
    : 'printf workdir-ok > marker.txt && echo "$(<marker.txt)"'
  let offeredTools: string[] = []
  let commandResult = ''
  let secondChat = ''

  await localApi(providers, (n, body, tools) => {
    if (n === 1) {
      offeredTools = tools

      return {
        tool: shellTool,
        args: { command },
      }
    }

    if (n === 2) {
      commandResult = JSON.parse(body).messages.at(-1).content

      return {
        tool: 'remember',
        args: {
          scope: 'project',
          text: 'Run tests with pnpm test',
        },
      }
    }

    if (n === 4) {
      secondChat = body
    }

    return 'Done'
  })

  await finish(db, agents.send(db.all('thread')[0].id, 'Run the check and save a project preference'))
  expect(offeredTools.filter((name) => name === 'bash' || name === 'powershell')).toEqual([shellTool])
  expect(readFileSync(join(folder, 'marker.txt'), 'utf8')).toBe('workdir-ok')
  expect(JSON.stringify(commandResult)).toContain('workdir-ok')

  const second = db.createThread('main')

  await finish(db, agents.send(second, 'How do I run tests?'))
  expect(secondChat).toContain('Run tests with pnpm test')
  expect(secondChat).not.toContain('save a project preference')
  expect(db.search('project preference')).toHaveLength(1)
}, 15000)

it('keeps invalid bindings on model removal and never falls through to another connection', async () => {
  const { db, providers, agents } = fixture()
  let calls = 0

  await localApi(providers, () => {
    calls++

    return 'OK'
  })

  const privateConn = {
    ...db.get('connection', 'local'),
    id: 'private',
    models: ['private-model', 'replacement'],
  }

  providers.connect(privateConn, '')

  const bot = db.get('profile', 'main')
  const thread = db.all('thread')[0]
  const binding = 'private:private-model'

  db.saveProfile({ ...bot, model: binding })
  providers.connect({ ...privateConn, models: ['replacement'] }, '')
  expect(db.get('profile', bot.id).model).toBe(binding)
  expect(() => agents.send(thread.id, 'Private note')).toThrow(/unavailable/)
  providers.remove('private')
  expect(() => agents.send(thread.id, 'Private note')).toThrow(/unavailable/)
  providers.remove('local')
  providers.connect(privateConn, '')
  expect(db.prefs.model).toBe('local:local')
  expect(calls).toBe(0)
})

it('binds direct and group requests to each bot’s selected model', async () => {
  const { db, providers, agents } = fixture()

  await localApi(providers, () => 'OK')

  providers.connect(
    {
      ...db.get('connection', 'local'),
      models: ['local', 'specialist'],
    },
    '',
  )

  const expert = {
    ...newProfile(),
    name: 'Expert',
    model: 'local:specialist',
  }

  db.saveProfile(expert)

  const group = {
    ...newProfile('group'),
    name: 'Team',
    members: ['main', expert.id],
    lead: 'main',
  }

  db.saveProfile(group)

  for (const owner of [expert, group]) {
    const thread = db.all('thread', owner.id)[0]
    const task = agents.send(thread.id, '@everyone Check this')

    expect(db.get('task', task).bindings).toEqual(
      owner === expert ? { [expert.id]: expert.model } : { main: 'local:local', [expert.id]: expert.model },
    )
    await finish(db, task)
  }
})

it('pins queued requests to their original model and drops cancelled messages from later prompts', async () => {
  const { db, providers, agents } = fixture()
  const thread = db.all('thread')[0]
  const inputs: string[] = []

  await localApi(providers, (_, body) => {
    inputs.push(body)

    return 'Done'
  })

  const first = agents.send(thread.id, 'First')
  const skipped = agents.send(thread.id, 'NEVER-SEND-622')
  const next = agents.send(thread.id, 'Last')

  expect(() => agents.control(skipped, 'pause')).toThrow()
  agents.control(skipped, 'stop')
  db.saveProfile({
    ...db.get('profile', 'main'),
    model: 'other:other',
  })
  await finish(db, first)
  await finish(db, next)
  expect(inputs).toHaveLength(2)
  expect(inputs[1]).not.toContain('NEVER-SEND-622')
  expect(inputs[1]).toContain('First')
})

it('keeps the exit code and restorable edits when a shell command fails', async () => {
  const { db, providers, agents, files } = fixture()
  const thread = db.all('thread')[0].id
  const command = windows
    ? 'Set-Content -LiteralPath partial.txt -Value changed -Encoding ascii; exit 7'
    : 'printf changed > partial.txt; exit 7'

  await localApi(providers, (n) => {
    if (n === 1) {
      return {
        tool: shellTool,
        args: { command },
      }
    }

    return 'The check failed.'
  })

  await finish(db, agents.send(thread, 'Run the check'))

  const step = db
    .all('message', thread)
    .at(-1)
    ?.trace?.find((entry) => entry.tool === shellTool)

  expect(step).toMatchObject({
    state: 'Failed',
    exitCode: 7,
    changes: [{ path: 'partial.txt' }],
  })

  assert.isDefined(step?.changes?.[0])
  files.restore(step.changes[0].id)
  expect(existsSync(join(db.workspace, 'partial.txt'))).toBe(false)
})

it('reports one failure after automatic retries and preserves work by other members', async () => {
  const { db, providers, agents, files } = fixture()
  const bot = { ...newProfile(), name: 'Nova' }

  db.saveProfile(bot)

  const group = {
    ...newProfile('group'),
    name: 'Group',
    members: ['main', bot.id],
    lead: 'main',
  }

  db.saveProfile(group)

  let attempts = 0
  let commands = 0

  await localApi(providers, (_, body) => {
    if (body.includes('You are Nova in MeowSora')) {
      attempts++

      return { status: 503, error: 'Service unavailable' }
    }
    if (body.includes('tool_calls')) {
      return 'Checked.'
    }

    commands++

    return {
      tool: shellTool,
      args: {
        command: windows
          ? 'Add-Content -LiteralPath run.txt -Value "checked`n" -Encoding ascii -NoNewline'
          : 'printf "checked\\n" >> run.txt',
      },
    }
  })

  const thread = db.all('thread', group.id)[0]
  const key = agents.send(thread.id, '@everyone do one check')

  await expect.poll(() => db.get('task', key).status, { timeout: 10000 }).toBe('Failed')
  expect(attempts).toBe(3)
  expect(commands).toBe(1)

  const replies = db.all('message', thread.id).filter((message) => message.bot)

  expect(replies).toHaveLength(2)
  expect(replies.find((message) => message.bot === bot.id)?.error).toContain('Service unavailable')
  expect(replies.find((message) => message.bot === 'main')?.text).toContain('Checked.')

  const result = db
    .all('message')
    .flatMap((m) => m.trace ?? [])
    .find((step) => step.tool === shellTool)

  assert.isDefined(result)
  assert.isDefined(result.changes?.[0])

  expect(result.exitCode).toBe(0)
  expect(result.changes?.[0].path).toBe('run.txt')

  const path = join(db.workspace, 'run.txt')

  expect(readFileSync(path, 'utf8')).toBe('checked\n')
  files.restore(result.changes[0].id)
  expect(() => readFileSync(path)).toThrow()
}, 15000)

it('preserves protected MCP fields without returning the values to the editor', async () => {
  const { db, providers, ext } = fixture()

  const config = {
    command: 'node',
    args: ['server.js', '--token', 'protected-value'],
    env: { API_KEY: 'hidden-token' },
  }

  await ext.server({
    id: '',
    name: 'test',
    config: JSON.stringify(config),
  })

  const id = db.all('server')[0].id
  const visible = ext.serverConfig(id)

  expect(visible).toContain('server.js')
  expect(visible).not.toContain('protected-value')
  expect(visible).not.toContain('hidden-token')
  await ext.server({
    id,
    name: 'changed',
    config: visible,
  })
  expect(providers.vault.get('server:' + id)).toEqual(config)
})

it('leaves existing MCP servers unchanged when one entry in an import is invalid', async () => {
  const { db, ext } = fixture()

  const existing = {
    id: '',
    name: 'existing',
    config: JSON.stringify({ command: 'node' }),
  }

  await ext.server(existing)

  const before = db.all('server')

  const config = JSON.stringify({
    mcpServers: {
      first: { command: 'node' },
      invalid: null,
    },
  })

  await expect(
    ext.server({
      id: '',
      name: '',
      config,
    }),
  ).rejects.toThrow(/valid MCP server configuration/)

  expect(db.all('server')).toEqual(before)
})

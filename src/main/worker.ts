import { open, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Store } from './store'
import { Vault, Providers } from './providers'
import { Extensions } from './extensions'
import { Workspace } from './workspace'
import { createChatTransfer } from './chat-transfer'
import { activeTask } from '../shared/schema'
import { Agents } from './agents'
import { errorText } from './agent-sessions'
import type { Event, Method, Request, Result, WorkerCommand, WorkerMessage } from '../shared/ipc'

type Handlers = {
  [K in Method]?: (data: Request<K>['data']) => Promise<Result<K>> | Result<K>
}

const port = process.parentPort

function post(payload: WorkerMessage) {
  return port.postMessage(payload)
}

function emit(event: Event) {
  return post({ event })
}

const db = new Store(process.argv[2])
const files = new Workspace(db)
const { transfer, applyImport } = createChatTransfer(db)

let providers: Providers
let ext: Extensions
let agents: Agents

function refresh() {
  return emit({ kind: 'change' })
}

const handlers: Handlers = {
  snapshot: () => db.snapshot(),

  usage: (since) => db.usage(since),

  codexQuota: (id) => providers.codexQuota(id),

  active: (id) => {
    agents.active = id
  },

  thread: (id) => db.all('message', id),

  sourceThread: (id) => db.get('message', id).thread,

  skillText: (id) => readFile(join(db.get('skill', id).path, 'SKILL.md'), 'utf8'),

  search: (text) => db.search(text),

  read: (id) => {
    const thread = db.get('thread', id)

    if (thread.unread) {
      db.put('thread', { ...thread, unread: false })
    }
  },

  profile: (p) => db.saveProfile(p),

  serverConfig: (id) => ext.serverConfig(id),

  assign: ({ kind, id, bots }) => {
    db.get(kind === 'skills' ? 'skill' : 'server', id)

    db.batch(() => {
      for (const p of db.all('profile').filter((p) => p.kind === 'bot')) {
        if (bots.includes(p.id) !== p[kind].includes(id)) {
          db.put('profile', {
            ...p,
            [kind]: bots.includes(p.id) ? [...p[kind], id] : p[kind].filter((k) => k !== id),
          })
        }
      }
    })
  },

  confirmImport: (id) => applyImport(id),

  remove: (id) => db.deleteProfile(id),

  reorder: (ids) =>
    db.batch(() => ids.forEach((id, rank) => db.put('profile', { ...db.get('profile', id), rank }))),

  newThread: (owner) => db.createThread(owner),

  rename: ({ id, title }) => {
    db.put('thread', { ...db.get('thread', id), title })
  },

  deleteThread: (id) => db.batch(() => db.deleteThread(id)),

  send: (input) => agents.send(input.thread, input.text, input.reply, input.files),

  retry: (id) => agents.retry(id),

  deleteMessage: (id) => {
    const message = db.get('message', id)

    if (message.task && activeTask(db.get('task', message.task).status)) {
      throw Error('Stop the task before deleting this message.')
    }

    db.remove('message', id)
  },

  editMessage: ({ id, text }) => {
    const message = db.get('message', id)

    if (message.bot) {
      throw Error('Only your own messages can be edited.')
    }

    db.put('message', { ...message, text })
  },

  control: (input) => agents.control(input.id, input.op),

  stopAll: (thread) => agents.stopAll(thread),

  settings: (preferences) => {
    db.put('settings', preferences, 'app')
    post({ prefs: preferences })
  },

  catalog: () => providers.catalog(),

  models: ({ value, key }) => providers.models(value, key),

  connect: ({ value, key }) => providers.connect(value, key),

  test: ({ value, key }) => providers.test(value, key),

  disconnect: (id) => providers.remove(id),

  login: (input) => providers.login(input.id, input.provider),

  answer: (input) => providers.answer(input.id, input.value),

  saveMemory: (m) => {
    db.remember(m)
  },

  forget: (id) => db.remove('memory', id),

  clearMemory: (input) =>
    db.batch(() => {
      for (const memory of db.all('memory')) {
        if (memory.scope === input.scope && memory.target === input.target) {
          db.remove('memory', memory.id)
        }
      }
    }),

  skill: (input) => ext.install(input.source, input.id),

  toggleSkill: (id) => {
    const skill = db.get('skill', id)

    db.put('skill', { ...skill, enabled: !skill.enabled })
  },

  deleteSkill: (id) => ext.removeSkill(id),

  server: (input) => ext.server(input),

  testServer: (id) => ext.test(id),

  toggleServer: async (id) => {
    const server = db.get('server', id)

    if (server.enabled) {
      await ext.stop(id)
    }

    db.put('server', {
      ...server,
      status: 'Disconnected',
      enabled: !server.enabled,
    })
  },

  deleteServer: async (id) => {
    await ext.stop(id)
    db.remove('server', id)
    db.remove('secret', 'server:' + id)
    db.remove('secret', 'oauth:' + id)
  },

  attach: (input) => files.attach(input),

  files: (input) => files.files(input.id, input.dir),

  git: (id) => files.git(id),

  preview: async (input) => {
    const path = files.within(input.id, input.path)
    const file = await open(path, 'r')

    try {
      const { buffer, bytesRead } = await file.read(Buffer.alloc(200001))
      const data = buffer.subarray(0, bytesRead)

      if (data.includes(0)) {
        throw Error('Binary file. Open it externally.')
      }

      return data.toString('utf8', 0, 200000) + (bytesRead > 200000 ? '\n[Preview truncated]' : '')
    } finally {
      await file.close()
    }
  },

  change: (id) => {
    const { path, diff, task, restored } = db.get('change', id)

    return {
      id,
      path,
      diff,
      task,
      restored,
    }
  },

  restore: (id) => files.restore(id),
}

const reads = new Set<Method>([
  'snapshot',
  'usage',
  'codexQuota',
  'serverConfig',
  'import',
  'thread',
  'catalog',
  'search',
  'models',
  'preview',
  'change',
  'git',
  'files',
  'active',
  'test',
  'attach',
  'answer',
])

async function dispatch<K extends Method>({ method, data }: Request<K>, path?: string) {
  if (method === 'import' || method === 'export') {
    return transfer(method, path)
  }

  const handler = handlers[method]

  if (!handler) {
    throw Error('Unknown request')
  }

  return handler(data)
}

async function handleCommand(data: WorkerCommand) {
  if ('init' in data) {
    const vault = new Vault(db, Buffer.from(data.init, 'base64'))

    providers = new Providers(vault, emit)
    ext = new Extensions(vault, (url) => post({ open: url }))
    agents = new Agents(db, providers, ext, files, emit, (title, body) =>
      post({ notification: { title, body } }),
    )
    post({ prefs: db.prefs, ready: true })

    return
  }

  if ('shutdown' in data) {
    await agents.shutdown()
    await ext.close()
    db.db.close()
    process.exit(0)
  }

  const { id, method } = data

  try {
    const value = await dispatch(data, data.path)

    post({ id, value })
  } catch (error) {
    post({
      id,
      error: errorText(error),
    })
  } finally {
    if (!reads.has(method)) {
      refresh()
    }
  }
}

port.on('message', ({ data }) => {
  void handleCommand(data).catch((error: unknown) => {
    // Request errors already have a reply. On a worker failure, exit so the main process
    // can reject pending requests instead of leaving the renderer waiting.
    console.error(errorText(error))
    process.exit(1)
  })
})

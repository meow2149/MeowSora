import { open } from 'node:fs/promises'
import { Store } from './store'
import { CodexClient } from './codex/client'
import { CodexAccount } from './codex/account'
import { History } from './codex/history'
import { Extensions } from './extensions'
import { Workspace } from './workspace'
import { createChatTransfer } from './chat-transfer'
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

const client = new CodexClient({
  dir: db.dir,
  engine: process.argv[3],
  version: process.argv[4],
  fixture: process.argv[5],
})
const account = new CodexAccount(client, openBrowser, refresh)
const { transfer, applyImport } = createChatTransfer(db, () => account.identity)
const history = new History(db, client)
const ext = new Extensions(db, client, openBrowser)
const agents = new Agents(db, client, account, files, emit, (title, body) =>
  post({ notification: { title, body } }),
)

let closing = false
let connecting = false

function openBrowser(url: string) {
  post({ open: url })
}

function alert(error: unknown) {
  emit({ kind: 'alert', text: errorText(error) })
}

async function connect() {
  if (connecting || closing) {
    return
  }

  connecting = true
  try {
    await account.refresh()
    if (account.state.status !== 'error' && !closing) {
      await Promise.all([ext.refresh(), history.flushDeletes()])
      refresh()
    }
  } finally {
    connecting = false
  }
}

function refresh() {
  return emit({ kind: 'change' })
}

const handlers: Handlers = {
  snapshot: () => ({ ...db.snapshot(account.identity), codex: account.state }),

  usage: (since) => db.usage(since),

  codexQuota: () => account.quota(),

  active: (id) => {
    agents.active = id
  },

  thread: (id) => history.messages(id),

  sourceThread: (id) => db.get('message', id).thread,

  skillText: (id) => ext.skillText(id),

  search: (text) => db.search(text),

  read: (id) => {
    const thread = db.get('thread', id)

    if (thread.unread) {
      db.put('thread', { ...thread, unread: false })
    }
  },

  profile: (p) => db.saveProfile(p),

  serverConfig: (id) => ext.serverConfig(id),

  confirmImport: (id) => applyImport(id),

  remove: async (id) => {
    db.deleteProfile(id, account.identity)
    await history.flushDeletes()
  },

  reorder: (ids) =>
    db.batch(() => ids.forEach((id, rank) => db.put('profile', { ...db.get('profile', id), rank }))),

  newThread: (owner) => db.createThread(owner),

  rename: ({ id, title }) => {
    db.put('thread', { ...db.get('thread', id), title })
  },

  deleteThread: async (id) => {
    db.batch(() => db.deleteThread(id))
    await history.flushDeletes()
  },

  send: (input) => agents.send(input.thread, input.text, input.reply, input.files),

  control: (input) => agents.control(input.id, input.op),

  settings: (preferences) => {
    db.put('settings', preferences, 'app')
    post({ prefs: preferences })
  },

  login: () => account.login(),

  cancelLogin: () => account.cancelLogin(),

  logout: () => {
    if (db.activeTasks().length) {
      throw Error('Stop active replies before signing out.')
    }

    return account.logout()
  },

  refreshCodex: () => connect(),

  refreshExtensions: () => ext.refresh(),

  saveMemory: ({ accountEpoch, memory }) => {
    db.remember(account.memoryOwner(accountEpoch), memory)
  },

  forget: ({ accountEpoch, id }) => db.forget(account.memoryOwner(accountEpoch), id),

  clearMemory: ({ accountEpoch, scope, target }) =>
    db.clearMemories(account.memoryOwner(accountEpoch), scope, target),

  skill: (input) => ext.install(input.source, input.id),

  toggleSkill: (id) => ext.toggleSkill(id),

  deleteSkill: (id) => ext.removeSkill(id),

  server: (input) => ext.server(input),

  testServer: (id) => ext.test(id),

  toggleServer: (id) => ext.toggleServer(id),

  loginServer: (id) => ext.loginServer(id),

  deleteServer: (id) => ext.deleteServer(id),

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
    const { path, diff, task, verified, restored } = db.get('change', id)

    return {
      id,
      path,
      diff,
      task,
      verified,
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
  'skillText',
  'sourceThread',
  'import',
  'thread',
  'search',
  'preview',
  'change',
  'git',
  'files',
  'active',
  'attach',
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
  if ('shutdown' in data) {
    closing = true
    ext.dispose()
    await agents.shutdown()
    await client.close()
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

client.onDisconnect(() => {
  // A failed startup stays on the Retry screen. Only reconnect an established server.
  if (!connecting && !closing) {
    void connect().catch(alert)
  }
})

post({ prefs: db.prefs, ready: true })
void connect().catch(alert)

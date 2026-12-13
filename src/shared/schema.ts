import { z } from 'zod'

type Avatar = z.infer<typeof avatar>

type Profile = z.infer<typeof profile>

type Connection = z.infer<typeof connection>

type CodexWindow = {
  remaining: number
  seconds?: number
  resetsAt?: number
}

type Memory = z.infer<typeof memory>

type Prefs = z.infer<typeof prefs>

type Thread = {
  id: string
  owner: string
  title: string
  time: number
  unread: boolean
  latest?: { time: number; preview: string }
}

type Attachment = {
  id: string
  name: string
  path: string
  mime: string
  size: number
  preview?: string
}

type Trace = {
  id: string
  kind?: 'tool' | 'reasoning'
  durationMs?: number
  tool: string
  input: string
  output: string
  state: string
  change?: string
  changes?: { id: string; path: string }[]
  exitCode?: number | null
  tracking?: string
}

type Message = {
  id: string
  thread: string
  bot: string
  name: string
  text: string
  time: number
  task: string
  reply?: string
  attachments?: Attachment[]
  trace?: Trace[]
  error?: string
  model?: string
  context?: number
  memories?: string[]
  conclusion?: boolean
  status?: string
}

type Task = {
  id: string
  thread: string
  bot: string
  root: string
  title: string
  time: number
  status: 'Queued' | 'Running' | 'Paused' | 'Completed' | 'Cancelled' | 'Failed' | 'Interrupted' | 'Waiting'
  parent?: string
  from?: string
  result?: string
  request: string
  folder: string
  depends?: string[]
  recovery?: string[]
  started: boolean
  automatic: boolean
  recipients: string[]
  bindings: Record<string, string>
  check?: string
}

type Usage = {
  id: string
  thread: string
  bot: string
  owner: string
  task: string
  message: string
  provider: string
  connection: string
  model: string
  time: number
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  total: number | null
  cost: number | null
}

type UsageDay = { total: number | null; missing: number }

type UsageSummary = {
  daily: Record<string, UsageDay>
  asOf: number
  calls: number
  reported: number
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  total: number | null
  cost: number | null
  models: {
    provider: string
    model: string
    total: number | null
  }[]
}

type Skill = {
  id: string
  name: string
  description: string
  path: string
  source: string
  enabled: boolean
}

type Server = {
  id: string
  name: string
  enabled: boolean
  transport: string
  tools: string[]
  resources: string[]
  status: string
}

type Snapshot = {
  profiles: Profile[]
  threads: Thread[]
  tasks: Task[]
  connections: Connection[]
  skills: Skill[]
  servers: Server[]
  memories: Memory[]
  prefs: Prefs
  workspace: string
}

type Login = {
  id: string
  text: string
  url?: string
  ask?: boolean
  options?: { id: string; label: string }[]
}

type Change = {
  id: string
  path: string
  diff: string
  task: string
  restored?: boolean
}

type Catalog = {
  id: string
  name: string
  oauth: boolean
  models: string[]
}

type UpdateState =
  | { status: 'disabled' | 'idle' | 'checking' | 'current' | 'failed' }
  | {
      status: 'downloading'
      version: string
      percent: number
    }
  | { status: 'ready'; version: string }

const id = z.string().min(1).max(128)
const ids = z.array(id)
const name = z.string().trim().min(1).max(100)

const avatar = z.object({
  shape: id,
  color: z.string().regex(/^#[0-9a-f]{6}$/i),
  flat: z.boolean(),
  face: id,
  photo: z.string().startsWith('data:image/').max(1000000).optional(),
})

const profile = z.object({
  id,
  kind: z.enum(['bot', 'group']),
  name,
  avatar,
  description: z.string(),
  instructions: z.string(),
  model: z.string(),
  thinking: z.enum(['off', 'minimal', 'low', 'medium', 'high', 'xhigh']),
  folder: z.string(),
  skills: ids,
  servers: ids,
  members: ids,
  lead: z.string(),
  mode: z.enum(['Coordinator', 'Auto', 'Manual']),
  pinned: z.boolean(),
  archived: z.boolean(),
  rank: z.number(),
})

function newProfile(kind: Profile['kind'] = 'bot', key: string = crypto.randomUUID()): Profile {
  return {
    id: key,
    kind,
    name: '',
    avatar: {
      shape: 'galet',
      color: '#4385fe',
      flat: false,
      face: 'curieux',
    },
    description: '',
    instructions: '',
    model: '',
    thinking: 'medium',
    folder: '',
    skills: [],
    servers: [],
    members: [],
    lead: '',
    mode: 'Coordinator',
    pinned: false,
    archived: false,
    rank: Date.now(),
  }
}

const connection = z.object({
  id,
  name,
  provider: id,
  baseUrl: z.string(),
  models: ids,
  auth: z.enum(['key', 'oauth', 'local']),
  vision: z.boolean(),
  window: z.number().int().min(2048).max(4000000),
})

function isCodexSubscription(connection: Connection) {
  return connection.provider === 'openai-codex' && connection.auth === 'oauth' && !connection.baseUrl
}

const memory = z.object({
  id,
  scope: z.enum(['Global', 'Bot', 'Group', 'Project']),
  target: z.string(),
  text: z.string().trim().min(1).max(4000),
  source: z.string(),
  always: z.boolean().optional(),
  time: z.number(),
})

const prefs = z.object({
  language: z.enum(['system', 'en', 'zh-CN']),
  theme: z.enum(['system', 'light', 'dark']),
  model: z.string(),
  notify: z.boolean(),
  launch: z.boolean(),
  background: z.boolean(),
  updates: z.boolean(),
})

const maxAttachmentCount = 20
const maxAttachmentBytes = 25 * 1024 * 1024

function activeTask(status: Task['status']) {
  return status === 'Running' || status === 'Queued' || status === 'Paused' || status === 'Waiting'
}

function modelKey(id: string, model: string) {
  return id + ':' + model
}

function selectedModel(connections: Connection[], key: string) {
  const conn = connections.find((connection) => key.startsWith(connection.id + ':'))
  const model = key.slice(key.indexOf(':') + 1)

  if (!conn || !conn.models.includes(model)) {
    throw Error(
      key
        ? 'Model unavailable. Choose a replacement before sending.'
        : 'Connect a model in Settings to continue.',
    )
  }

  return { conn, model }
}

export {
  profile,
  newProfile,
  connection,
  isCodexSubscription,
  memory,
  prefs,
  maxAttachmentCount,
  maxAttachmentBytes,
  activeTask,
  modelKey,
  selectedModel,
  id,
  ids,
  name,
}
export type {
  Avatar,
  Profile,
  Connection,
  CodexWindow,
  Memory,
  Prefs,
  Thread,
  Attachment,
  Trace,
  Message,
  Task,
  Usage,
  UsageSummary,
  Skill,
  Server,
  Snapshot,
  Login,
  Change,
  Catalog,
  UpdateState,
}

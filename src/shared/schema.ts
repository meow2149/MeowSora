import { z } from 'zod'
import { avatar, randomAvatar } from './avatar'

type Profile = z.infer<typeof profile>

type Model = {
  id: string
  name: string
  efforts: string[]
  defaultEffort: string
  vision: boolean
  isDefault: boolean
}

type CodexState = {
  accountEpoch: number
  status: 'connecting' | 'signedOut' | 'signingIn' | 'ready' | 'error'
  email: string
  plan: string
  version: string
  error: string
  models: Model[]
}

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
  codexThread?: string
  localOnly?: true
  folder?: string
  turnId?: string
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
  status: 'Queued' | 'Running' | 'Completed' | 'Cancelled' | 'Failed' | 'Interrupted'
  parent?: string
  from?: string
  request: string
  folder: string
  started: boolean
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
  model: string
  time: number
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  total: number | null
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
  models: {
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
  codex: CodexState
  skills: Skill[]
  servers: Server[]
  memories: (Memory & { reference: string })[]
  prefs: Prefs
  workspace: string
}

type Change = {
  id: string
  path: string
  diff: string
  task: string
  verified?: boolean
  restored?: boolean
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

const profile = z.object({
  id,
  kind: z.enum(['bot', 'group']),
  name,
  avatar,
  description: z.string(),
  instructions: z.string(),
  model: z.string(),
  thinking: z.string().max(64),
  folder: z.string(),
  members: ids,
  lead: z.string(),
  mode: z.enum(['Coordinator', 'Manual']),
  pinned: z.boolean(),
  archived: z.boolean(),
  rank: z.number(),
})

function newProfile(kind: Profile['kind'] = 'bot', key: string = crypto.randomUUID()): Profile {
  return {
    id: key,
    kind,
    name: '',
    avatar:
      key === 'main'
        ? {
            shape: 'pebble',
            color: '#4385fe',
            flat: false,
            face: 'curious',
          }
        : randomAvatar(),
    description: '',
    instructions: '',
    model: '',
    thinking: '',
    folder: '',
    members: [],
    lead: '',
    mode: 'Coordinator',
    pinned: false,
    archived: false,
    rank: Date.now(),
  }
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
  thinking: z.string().max(64),
  notify: z.boolean(),
  launch: z.boolean(),
  background: z.boolean(),
  updates: z.boolean(),
})

const maxAttachmentCount = 20
const maxAttachmentBytes = 25 * 1024 * 1024

function activeTask(status: Task['status']) {
  return status === 'Running' || status === 'Queued'
}

export {
  profile,
  newProfile,
  memory,
  prefs,
  maxAttachmentCount,
  maxAttachmentBytes,
  activeTask,
  id,
  ids,
  name,
}
export type {
  Profile,
  CodexState,
  Model,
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
  Change,
  UpdateState,
}

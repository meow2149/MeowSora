import { z } from 'zod'
import { id, ids, name, profile, prefs, memory, maxAttachmentCount } from './schema'
import type {
  UpdateState,
  Prefs,
  Message,
  Snapshot,
  UsageSummary,
  CodexWindow,
  Change,
  Attachment,
} from './schema'

type Event =
  | { kind: 'update'; value: UpdateState }
  | { kind: 'change' }
  | { kind: 'message'; message: Message }
  | { kind: 'alert'; text: string }
  | { kind: 'shortcut'; key: string }

type Method = keyof typeof commands

type Request<K extends Method = Method> = {
  [M in K]: {
    method: M
    data: z.infer<(typeof commands)[M]>
  }
}[K]

type WorkerRequest = Request & { id: string; path?: string }

type WorkerCommand = WorkerRequest | { shutdown: true }

type WorkerReply = { value: unknown } | { error: string }

type WorkerMessage =
  | { prefs: Prefs; ready?: boolean }
  | { event: Event }
  | { open: string }
  | { notification: { title: string; body: string } }
  | ({ id: string } & WorkerReply)

type Results = {
  snapshot: Snapshot
  usage: UsageSummary
  codexQuota: CodexWindow[]
  sourceThread: string
  skillText: string
  serverConfig: string
  thread: Message[]
  newThread: string
  send: string
  change: Change
  files: {
    name: string
    dir: boolean
    path: string
  }[]
  preview: string
  git: string
  pick: string[]
  attach: Attachment
  search: Message[]
  testServer: string
  update: UpdateState
  skill: string
  export: string
  import: {
    id: string
    counts: {
      label: string
      add: number
      skip: number
    }[]
  } | null
  confirmImport: string
}

type Result<K extends Method> = K extends keyof Results ? Results[K] : void

type Bridge = {
  systemLanguage: string
  platform: string
  version: string
  call: <K extends Method>(method: K, data: Request<K>['data']) => Promise<Result<K>>
  listen: (handler: (event: Event) => void) => () => void
}

const accountEpoch = z.int().nonnegative()

const commands = {
  snapshot: z.null(),
  usage: z.number().int().nonnegative(),
  codexQuota: z.null(),

  thread: id,
  sourceThread: id,
  read: id,

  profile,
  remove: id,
  reorder: ids,

  newThread: id,
  rename: z.object({ id, title: name }),
  deleteThread: id,

  send: z.object({
    thread: id,
    text: z.string().max(500000),
    reply: id.optional(),
    files: ids.max(maxAttachmentCount),
  }),
  control: z.object({
    id,
    op: z.literal('stop'),
  }),

  settings: prefs,
  login: z.null(),
  cancelLogin: z.null(),
  logout: z.null(),
  refreshCodex: z.null(),
  refreshExtensions: z.null(),
  loginServer: id,

  saveMemory: z.object({ accountEpoch, memory }),
  forget: z.object({ accountEpoch, id }),
  clearMemory: z.object({
    accountEpoch,
    scope: memory.shape.scope,
    target: z.string(),
  }),

  skill: z.object({
    source: z.string().min(1),
    id: z.string().optional(),
  }),
  skillText: id,
  toggleSkill: id,
  serverConfig: id,
  deleteSkill: id,
  server: z.object({
    id: z.string(),
    name: z.string(),
    config: z.string().min(2),
  }),
  toggleServer: id,
  testServer: id,
  deleteServer: id,

  change: id,
  restore: id,
  files: z.object({ id, dir: z.string() }),
  preview: z.object({ id, path: z.string() }),
  git: id,
  pick: z.enum(['folder', 'files', 'photo', 'skill']),
  attach: z.object({
    name,
    path: z.string(),
    data: z.string(),
    mime: z.string(),
  }),
  open: z.object({
    target: z.string(),
    action: z.enum(['reveal', 'file', 'url']),
  }),

  export: z.null(),
  import: z.null(),
  confirmImport: id,
  update: z.enum(['status', 'check', 'install']),
  search: z.string(),
  active: z.string(),
}

function validate(method: unknown, data: unknown): Request {
  if (typeof method !== 'string' || !Object.hasOwn(commands, method)) {
    throw Error('Unknown request')
  }

  const key = method as Method

  // The schema is indexed by the same key that discriminates the request.
  return {
    method: key,
    data: commands[key].parse(data),
  } as Request
}

export { validate }
export type {
  Event,
  Method,
  Request,
  Result,
  Bridge,
  WorkerCommand,
  WorkerRequest,
  WorkerReply,
  WorkerMessage,
}

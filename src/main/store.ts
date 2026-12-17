import { activeTask, newProfile, profile } from '../shared/schema'
import { activityStart, dayKey } from '../shared/calendar'
import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { mkdirSync } from 'node:fs'
import type {
  Attachment,
  Change,
  Memory,
  Message,
  Prefs,
  Profile,
  Server,
  Skill,
  Snapshot,
  Task,
  Thread,
  Usage,
  UsageSummary,
} from '../shared/schema'

type Session = {
  id: string
  thread: string
  bot: string
  codexId: string
  account: string
  folder: string
  contextKey: string
  through: number
  pending?: string[]
  active: boolean
  tokens?: Pick<Usage, 'input' | 'output' | 'cacheRead' | 'cacheWrite' | 'total'>
}

type Records = {
  pendingDelete: { id: string }
  pendingAttachment: { id: string; name: string }
  session: Session
  profile: Profile
  thread: Thread
  message: Message
  task: Task
  usage: Usage
  skill: Skill
  server: Server
  settings: Prefs
  attachment: Attachment
  change: Change & {
    before: string | null
    after: string | null
  }
}

type Kind = keyof Records

function uid() {
  return crypto.randomUUID()
}

const defaults: Prefs = {
  language: 'system',
  theme: 'system',
  notify: true,
  launch: false,
  model: '',
  thinking: '',
  background: true,
  updates: true,
}

function memoryKey(memory: Memory) {
  return JSON.stringify([memory.scope, memory.target, memory.text.trim().toLowerCase()])
}

// Imported IDs can repeat across workspaces. A chat reference must only resolve
// to the memory that was available to the account that generated the reply.
function memoryReference(account: string, id: string) {
  return createHash('sha256')
    .update(JSON.stringify([account, id]))
    .digest('hex')
}

function scrub(text: string) {
  return text
    .replace(/(\b[a-z][\w+.-]*:\/\/)[^/?#@\s]*:[^/?#@\r\n]*@/gi, '$1[redacted]@')
    .replace(
      /-----BEGIN (?:[\w-]+ )*PRIVATE KEY-----[\s\S]*?(?:-----END (?:[\w-]+ )*PRIVATE KEY-----|$)/g,
      '[redacted]',
    )
    .replace(/\b(sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[\w-]{15,}|github_pat_[\w-]+)\b/g, '[redacted]')
    .replace(
      /((?:authorization|[\w-]*(?:api[_-]?key|token|password|secret))["']?\s*[:=]\s*["']?(?:bearer )?)[^"';,\s}]+/gi,
      '$1[redacted]',
    )
}

class Store {
  readonly db: DatabaseSync
  readonly workspace: string

  constructor(readonly dir: string) {
    this.workspace = join(dir, 'workspace')
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    mkdirSync(this.workspace, { recursive: true })
    this.db = new DatabaseSync(join(dir, 'meowsora.sqlite'))
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS records (position INTEGER PRIMARY KEY,kind TEXT NOT NULL,id TEXT NOT NULL,owner TEXT,stamp INTEGER,body TEXT NOT NULL,UNIQUE(kind,id));
    CREATE INDEX IF NOT EXISTS record_owner ON records(kind,owner,stamp);
    CREATE TABLE IF NOT EXISTS memories (
      account TEXT NOT NULL CHECK (length(account)>0),
      id TEXT NOT NULL,
      body TEXT NOT NULL,
      PRIMARY KEY(account,id)
    );
    CREATE VIRTUAL TABLE IF NOT EXISTS lookup USING fts5(kind UNINDEXED,id UNINDEXED,text,tokenize='trigram');
    CREATE VIEW IF NOT EXISTS entries AS
      SELECT r.position, r.kind, r.id, r.stamp, r.owner,
        CASE WHEN r.kind='message' THEN json_set(r.body,'$.text',l.text) ELSE r.body END AS body
      FROM records r LEFT JOIN lookup l ON r.position=l.rowid;
    PRAGMA user_version=1;`)

    this.batch(() => {
      if (!this.find('profile', 'main')) {
        this.put('profile', {
          ...newProfile('bot', 'main'),
          name: 'Sora',
          description: 'Personal assistant',
          instructions: 'Help the user with everyday tasks, software projects and building their team.',
        })
      }

      this.ensureThreads()

      // A task may have changed files before the process stopped. Mark it interrupted
      // so the user can review any changes without repeating completed actions.
      const interrupted = new Set<string>()

      for (const task of this.all('task')) {
        if (activeTask(task.status)) {
          this.put('task', { ...task, status: 'Interrupted' })
          interrupted.add(task.thread)
        }
      }

      for (const thread of interrupted) {
        for (const message of this.all('message', thread)) {
          if (message.status) {
            const trace = message.trace?.map((t) =>
              t.state === 'Running' ? { ...t, state: 'Interrupted' as const } : t,
            )

            this.put('message', {
              ...message,
              trace,
              status: undefined,
              error: 'Interrupted when the app closed. Review the completed actions.',
            })
          }
        }
      }

      this.resetServerConnections()
    })
  }

  resetServerConnections() {
    for (const server of this.all('server')) {
      if (server.status !== 'Disconnected' || server.tools.length || server.resources.length) {
        this.put('server', { ...server, status: 'Disconnected', tools: [], resources: [] })
      }
    }
  }

  batch<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE')

    try {
      const val = fn()

      this.db.exec('COMMIT')

      return val
    } catch (error) {
      this.db.exec('ROLLBACK')

      throw error
    }
  }

  put<K extends Kind>(kind: K, value: Records[K], key?: string) {
    // Settings use an explicit key. All other records own their ID.
    const data = value
    const id = 'id' in data ? data.id : key

    if (!id) {
      throw Error('A record key is required.')
    }

    let owner = ''

    if ('thread' in data) {
      owner = data.thread
    } else if ('owner' in data) {
      owner = data.owner
    }

    const stamp = 'time' in data ? data.time : 0

    // Keep message text in one searchable projection. Codex owns private turns.
    // The group timeline also uses this index, with its ordering and authors in records.
    const message =
      kind === 'message' && 'text' in data && typeof data.text === 'string' ? data.text : undefined
    const body = JSON.stringify(message !== undefined ? { ...data, text: undefined } : data)
    const save = () => {
      const row = this.db
        .prepare(`INSERT INTO records(kind,id,owner,stamp,body) VALUES(?,?,?,?,?)
        ON CONFLICT(kind,id) DO UPDATE SET owner=excluded.owner,stamp=excluded.stamp,body=excluded.body
        RETURNING position`)
        .get(kind, id, owner, stamp, body)

      if (message !== undefined && row) {
        this.db
          .prepare('INSERT OR REPLACE INTO lookup(rowid,kind,id,text) VALUES(?,?,?,?)')
          .run(Number(row.position), kind, id, message)
      }
    }

    if (message !== undefined && !this.db.isTransaction) {
      this.batch(save)
    } else {
      save()
    }

    return value
  }

  find<K extends Kind>(kind: K, id: string): Records[K] | undefined {
    const row = this.db.prepare('SELECT body FROM entries WHERE kind=? AND id=?').get(kind, id)

    return row ? JSON.parse(String(row.body)) : undefined
  }

  get<K extends Kind>(kind: K, id: string): Records[K] {
    const record = this.find(kind, id)

    if (record === undefined) {
      throw Error('This ' + kind + ' no longer exists.')
    }

    return record
  }

  all<K extends Kind>(kind: K, owner?: string): Records[K][] {
    const rows =
      owner === undefined
        ? this.db.prepare('SELECT body FROM entries WHERE kind=? ORDER BY stamp,position').all(kind)
        : this.db
            .prepare('SELECT body FROM entries WHERE kind=? AND owner=? ORDER BY stamp,position')
            .all(kind, owner)

    return rows.map((r) => JSON.parse(String(r.body)))
  }

  remove(kind: Kind, id: string) {
    if (kind === 'message') {
      this.db
        .prepare('DELETE FROM lookup WHERE rowid=(SELECT rowid FROM records WHERE kind=? AND id=?)')
        .run(kind, id)
    }

    this.db.prepare('DELETE FROM records WHERE kind=? AND id=?').run(kind, id)
  }

  // Imported history has no local tasks. Keep unsent requests and unfinished
  // replies visible without promoting them to conversation context on import.
  historyStatus(message: Message) {
    if (message.localOnly || message.status || message.error) {
      return 'excluded'
    }

    if (!message.bot && message.task) {
      const task = this.find('task', message.task)

      if (!task?.started) {
        return task && activeTask(task.status) ? 'pending' : 'excluded'
      }
    }

    return 'published'
  }

  latestMessageTime(thread: string) {
    const latest = this.db
      .prepare("SELECT MAX(stamp) AS time FROM records WHERE kind='message' AND owner=?")
      .get(thread)

    return Number(latest?.time ?? 0)
  }

  activeTasks(): Task[] {
    const rows = this.db
      .prepare(`SELECT body FROM records WHERE kind='task'
      AND json_extract(body,'$.status') IN ('Queued','Running') ORDER BY stamp DESC,position DESC`)
      .all()

    return rows.map((row) => JSON.parse(String(row.body)))
  }

  search(text: string) {
    const query = text.trim()

    if (!query) {
      return []
    }

    const rows =
      query.length >= 3
        ? this.db
            .prepare("SELECT id FROM lookup WHERE lookup MATCH ? AND kind='message' ORDER BY rank LIMIT 60")
            .all('"' + query.replaceAll('"', '""') + '"')
        : this.db
            .prepare(
              "SELECT id FROM lookup WHERE kind='message' AND instr(lower(text),lower(?))>0 LIMIT 60",
            )
            .all(query)

    return rows.map((r) => this.get('message', String(r.id)))
  }

  // Every scope, including Global, belongs to one ChatGPT user and workspace.
  // Keep this identity out of the editable memory payload and portable archives.
  memories(account: string): Memory[] {
    const rows = this.db
      .prepare('SELECT body FROM memories WHERE account=? ORDER BY rowid DESC')
      .all(account)

    return rows.map((row) => JSON.parse(String(row.body)))
  }

  findMemory(account: string, id: string): Memory | undefined {
    const row = this.db.prepare('SELECT body FROM memories WHERE account=? AND id=?').get(account, id)

    return row ? JSON.parse(String(row.body)) : undefined
  }

  forget(account: string, id: string) {
    this.db.prepare('DELETE FROM memories WHERE account=? AND id=?').run(account, id)
  }

  clearMemories(account: string, scope: Memory['scope'], target: string) {
    this.db
      .prepare(`DELETE FROM memories WHERE account=? AND json_extract(body,'$.scope')=?
      AND json_extract(body,'$.target')=?`)
      .run(account, scope, target)
  }

  remember(account: string, m: Memory) {
    if (!account) {
      throw Error('Sign in with ChatGPT to manage memories.')
    }

    const text = scrub(m.text.trim())

    if (!text) {
      throw Error('Enter a memory.')
    }
    if (text.includes('[redacted]')) {
      throw Error('Credentials cannot be saved as memories.')
    }

    const key = memoryKey(m)
    const same = this.memories(account).find((entry) => memoryKey(entry) === key)

    const memory = {
      ...m,
      id: same?.id ?? m.id,
      time: Date.now(),
      text,
    }

    this.db
      .prepare('INSERT OR REPLACE INTO memories(account,id,body) VALUES(?,?,?)')
      .run(account, memory.id, JSON.stringify(memory))

    return memory
  }

  relevant(account: string, profile: Profile, query: string) {
    function words(input: string) {
      const raw = input.toLowerCase().match(/[\p{L}\d]+/gu) ?? []

      return new Set(
        raw.flatMap((w) => {
          if (/[\p{Script=Han}]/u.test(w)) {
            return Array.from(w.slice(1), (_, i) => w.slice(i, i + 2))
          }

          if (
            w.length < 2 ||
            /^(a|an|the|that|with|for|and|from|this|what|when|which|why|your|you|my|our|are|can|will|have|should|how|about|use|please|to|as|do|it|is|in|of|on|at|or|me|be|by|we)$/i.test(
              w,
            )
          ) {
            return []
          }

          return [w.length > 4 ? w.replace(/s$/, '') : w]
        }),
      )
    }

    const terms = words(query)

    function score(memory: Memory) {
      return Array.from(words(memory.text)).reduce((s, w) => s + Number(terms.has(w)), 0)
    }

    return this.memories(account)
      .filter(
        (m) =>
          m.scope === 'Global' ||
          (m.scope === 'Project'
            ? !!profile.folder && profile.folder === m.target
            : m.target === profile.id && m.scope === (profile.kind === 'bot' ? 'Bot' : 'Group')),
      )
      .map((m) => ({ m, score: score(m) }))
      .filter((x) => x.m.always || x.score > 0)
      .sort((a, b) => Number(!!b.m.always) - Number(!!a.m.always) || b.score - a.score)
      .slice(0, 16)
      .map((x) => x.m)
  }

  formatMemories(memories: Memory[]) {
    return memories
      .map((memory) => memory.scope + ' [' + memory.id + ']: ' + memory.text)
      .join('\n')
      .slice(0, 8000)
  }

  get prefs() {
    return this.find('settings', 'app') ?? defaults
  }

  ensureThreads() {
    const owners = new Set(this.all('thread').map((t) => t.owner))

    for (const profile of this.all('profile')) {
      if (!owners.has(profile.id)) {
        this.createThread(profile.id)
      }
    }
  }

  createThread(owner: string) {
    this.get('profile', owner)

    return this.put('thread', {
      owner,
      id: uid(),
      title: 'New chat',
      time: Date.now(),
      unread: false,
    }).id
  }

  saveProfile(input: Profile) {
    const parsed = profile.parse(input)

    if (
      this.all('profile').some(
        (b) => b.id !== parsed.id && b.name.toLowerCase() === parsed.name.toLowerCase(),
      )
    ) {
      throw Error('Choose a unique name.')
    }

    if (parsed.name.toLowerCase() === 'everyone' || parsed.name.includes('@')) {
      throw Error('This name is reserved for mentions.')
    }

    if (
      parsed.kind === 'group' &&
      (new Set(parsed.members).size !== parsed.members.length ||
        new Set(parsed.members).size < 2 ||
        !parsed.members.includes(parsed.lead) ||
        parsed.members.some((id) => this.get('profile', id).kind !== 'bot'))
    ) {
      throw Error('Select at least two bots and a coordinator.')
    }

    const existing = this.find('profile', parsed.id)

    if (
      existing &&
      this.activeTasks().some(
        (task) =>
          this.get('thread', task.thread).owner === existing.id ||
          Object.hasOwn(task.bindings, existing.id),
      )
    ) {
      throw Error('Stop the current reply before editing this contact.')
    }

    if (existing && existing.kind !== parsed.kind) {
      throw Error('Invalid profile type.')
    }
    if (parsed.id === 'main' && parsed.archived) {
      throw Error('The main bot must remain available.')
    }

    this.batch(() => {
      if (existing && (parsed.folder !== existing.folder || existing.kind === 'group')) {
        for (const thread of this.all('thread', parsed.id)) {
          for (const session of this.all('session', thread.id)) {
            if (parsed.folder !== existing.folder || !parsed.members.includes(session.bot)) {
              this.put('session', { ...session, active: false })
            }
          }
        }
      }

      this.put('profile', parsed)

      if (!existing) {
        this.createThread(parsed.id)
      }
    })
  }

  deleteThread(id: string, replace = true) {
    const thread = this.get('thread', id)

    if (this.all('task', id).some((x) => activeTask(x.status))) {
      throw Error('Stop the current reply before deleting this chat.')
    }

    const tasks = new Set(this.all('task', id).map((task) => task.id))
    const files = new Set(
      this.all('message', id).flatMap((m) => m.attachments?.map((file) => file.id) ?? []),
    )

    if (files.size) {
      for (const row of this.db
        .prepare(`SELECT json_extract(f.value,'$.id') AS id
        FROM records r, json_each(r.body,'$.attachments') f WHERE r.kind='message' AND r.owner<>?`)
        .iterate(id)) {
        files.delete(String(row.id))
      }

      for (const fileId of files) {
        const file = this.find('attachment', fileId)

        if (file) {
          this.put('pendingAttachment', { id: file.id, name: file.name })
          this.remove('attachment', file.id)
        }
      }
    }

    for (const change of this.all('change')) {
      if (tasks.has(change.task)) {
        this.remove('change', change.id)
      }
    }

    // Commit the deletion intent with the local rows. A crash between calls must
    // not lose the link to the Codex data that still needs to be removed.
    for (const session of this.all('session', id)) {
      this.put('pendingDelete', { id: session.codexId })
    }

    for (const k of ['message', 'task', 'session'] as const) {
      for (const record of this.all(k, id)) {
        this.remove(k, record.id)
      }
    }

    this.remove('thread', id)

    if (replace && !this.all('thread', thread.owner).length) {
      this.createThread(thread.owner)
    }
  }

  deleteProfile(id: string, account: string) {
    if (id === 'main') {
      throw Error('The main bot cannot be removed.')
    }
    if (this.all('profile').some((p) => p.members.includes(id))) {
      throw Error('Remove this bot from its groups first.')
    }

    this.batch(() => {
      for (const thread of this.all('thread', id)) {
        this.deleteThread(thread.id, false)
      }

      const profile = this.get('profile', id)

      this.clearMemories(account, profile.kind === 'bot' ? 'Bot' : 'Group', id)
      this.remove('profile', id)
    })
  }

  private recentThreads() {
    const query = this.db.prepare(
      "SELECT stamp,substr(json_extract(body,'$.text'),1,200) AS preview,json_extract(body,'$.attachments[0].name') AS file,json_extract(body,'$.error') AS error FROM entries WHERE kind='message' AND owner=? ORDER BY stamp DESC,position DESC LIMIT 1",
    )

    return this.all('thread')
      .reverse()
      .map((t) => {
        const row = query.get(t.id)

        if (!row) {
          return t
        }

        const preview = String(row.preview || row.file || (row.error ? 'Request failed' : ''))
          .replace(/(\*\*|__|\x60+|^#+\s)/gm, '')
          .replace(/\s+/g, ' ')
          .trim()

        return {
          ...t,
          latest: { time: Number(row.stamp), preview },
        }
      })
  }

  usage(since: number, asOf = Date.now()): UsageSummary {
    const firstDay = activityStart(asOf)

    const summary: UsageSummary = {
      daily: {},
      asOf,
      calls: 0,
      reported: 0,
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      total: null,
      models: [],
    }

    const models = new Map<string, UsageSummary['models'][number]>()
    const rows = this.db.prepare("SELECT body FROM records WHERE kind='usage' AND stamp>=? ORDER BY stamp")

    for (const row of rows.iterate(Math.min(since, firstDay))) {
      const usage: Usage = JSON.parse(String(row.body))

      // The calendar always covers the past year. The period picker only narrows the totals.
      if (usage.time > asOf) {
        continue
      }

      if (usage.time >= firstDay) {
        const day = (summary.daily[dayKey(usage.time)] ??= { total: null, missing: 0 })

        if (usage.total == null) {
          day.missing++
        } else {
          day.total = (day.total ?? 0) + usage.total
        }
      }

      if (usage.time < since) {
        continue
      }

      const key = usage.model
      const entry = models.get(key) ?? {
        model: key,
        total: null,
      }

      models.set(key, entry)
      summary.calls++

      if (usage.total == null) {
        continue
      }

      summary.reported++
      summary.input += usage.input
      summary.output += usage.output
      summary.cacheRead += usage.cacheRead
      summary.cacheWrite += usage.cacheWrite
      summary.total = (summary.total ?? 0) + usage.total
      entry.total = (entry.total ?? 0) + usage.total
    }

    summary.models = [...models.values()].sort((a, b) => (b.total ?? -1) - (a.total ?? -1))

    return summary
  }

  snapshot(account?: string): Omit<Snapshot, 'codex'> {
    return {
      profiles: this.all('profile').sort((a, b) => Number(b.pinned) - Number(a.pinned) || a.rank - b.rank),
      threads: this.recentThreads(),
      tasks: this.activeTasks(),
      servers: this.all('server'),
      skills: this.all('skill'),
      memories: account
        ? this.memories(account).map((memory) => ({
            ...memory,
            reference: memoryReference(account, memory.id),
          }))
        : [],
      prefs: this.prefs,
      workspace: this.workspace,
    }
  }
}

export { uid, scrub, memoryKey, memoryReference, Store }
export type { Session }

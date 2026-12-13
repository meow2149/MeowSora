import { activeTask, newProfile, profile } from '../shared/schema'
import { activityStart, dayKey } from '../shared/calendar'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { mkdirSync } from 'node:fs'
import type {
  Attachment,
  Change,
  Connection,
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

type Records = {
  summary: {
    id: string
    offset: number
    hash: string
    text: string
  }
  profile: Profile
  thread: Thread
  message: Message
  task: Task
  usage: Usage
  connection: Connection
  skill: Skill
  server: Server
  memory: Memory
  settings: Prefs
  attachment: Attachment
  change: Change & {
    before: string | null
    after: string | null
  }
  secret: string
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
  background: true,
  updates: true,
}

function scrub(text: string) {
  return text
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
    this.workspace = join(dir, 'Workspace')
    mkdirSync(this.workspace, { recursive: true })
    this.db = new DatabaseSync(join(dir, 'workspace.sqlite'))
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS records (kind TEXT NOT NULL,id TEXT NOT NULL,owner TEXT,stamp INTEGER,body TEXT NOT NULL,PRIMARY KEY(kind,id));
    CREATE INDEX IF NOT EXISTS record_owner ON records(kind,owner,stamp);
    CREATE VIRTUAL TABLE IF NOT EXISTS lookup USING fts5(kind UNINDEXED,id UNINDEXED,text,tokenize='trigram');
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
      // so the user can review those changes before deciding whether to retry.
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
              error: 'Interrupted when the app closed. Check completed actions before retrying.',
            })
          }
        }
      }

      for (const server of this.all('server')) {
        if (server.status === 'Connected') {
          this.put('server', { ...server, status: 'Disconnected' })
        }
      }
    })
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
    // Settings and encrypted secrets use an explicit key. All other records own their ID.
    const data = typeof value === 'object' ? value : undefined
    const id = data && 'id' in data ? data.id : key

    if (!id) {
      throw Error('A record key is required.')
    }

    let owner = ''

    if (data && 'thread' in data) {
      owner = data.thread
    } else if (data && 'owner' in data) {
      owner = data.owner
    }

    const stamp = data && 'time' in data ? data.time : 0

    this.db
      .prepare('INSERT OR REPLACE INTO records(kind,id,owner,stamp,body) VALUES(?,?,?,?,?)')
      .run(kind, id, owner, stamp, JSON.stringify(value))

    if ((kind === 'memory' || kind === 'message') && data && 'text' in data) {
      this.db.prepare('DELETE FROM lookup WHERE kind=? AND id=?').run(kind, id)
      this.db.prepare('INSERT INTO lookup VALUES(?,?,?)').run(kind, id, data.text)
    }

    return value
  }

  find<K extends Kind>(kind: K, id: string): Records[K] | undefined {
    const row = this.db.prepare('SELECT body FROM records WHERE kind=? AND id=?').get(kind, id)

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
        ? this.db.prepare('SELECT body FROM records WHERE kind=? ORDER BY stamp,rowid').all(kind)
        : this.db
            .prepare('SELECT body FROM records WHERE kind=? AND owner=? ORDER BY stamp,rowid')
            .all(kind, owner)

    return rows.map((r) => JSON.parse(String(r.body)))
  }

  remove(kind: Kind, id: string) {
    this.db.prepare('DELETE FROM records WHERE kind=? AND id=?').run(kind, id)

    if (kind === 'memory' || kind === 'message') {
      this.db.prepare('DELETE FROM lookup WHERE kind=? AND id=?').run(kind, id)
    }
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

  remember(m: Memory) {
    const text = scrub(m.text.trim())

    if (!text) {
      throw Error('Enter a memory.')
    }
    if (text.includes('[redacted]')) {
      throw Error('Credentials cannot be saved as memories.')
    }

    const same = this.all('memory').find(
      (e) => e.scope === m.scope && e.target === m.target && e.text.toLowerCase() === text.toLowerCase(),
    )

    return this.put('memory', {
      ...m,
      id: same?.id ?? m.id,
      time: Date.now(),
      text,
    })
  }

  relevant(profile: Profile, query: string) {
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

    return this.all('memory')
      .reverse()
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

  recall(profile: Profile, query: string, memories = this.relevant(profile, query)) {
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

    if (existing && existing.kind !== parsed.kind) {
      throw Error('Invalid profile type.')
    }
    if (parsed.id === 'main' && parsed.archived) {
      throw Error('The main bot must remain available.')
    }

    this.batch(() => {
      this.put('profile', parsed)

      if (!existing) {
        this.createThread(parsed.id)
      }
    })
  }

  deleteThread(id: string, replace = true) {
    const thread = this.get('thread', id)

    if (this.all('task', id).some((x) => activeTask(x.status))) {
      throw Error('Stop tasks before deleting this chat.')
    }

    for (const k of ['message', 'task'] as const) {
      for (const record of this.all(k, id)) {
        this.remove(k, record.id)
      }
    }

    this.remove('summary', id)
    this.remove('thread', id)

    if (replace && !this.all('thread', thread.owner).length) {
      this.createThread(thread.owner)
    }
  }

  deleteProfile(id: string) {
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

      for (const memory of this.all('memory')) {
        if (memory.target === id) {
          this.remove('memory', memory.id)
        }
      }

      this.remove('profile', id)
    })
  }

  private recentThreads() {
    const query = this.db.prepare(
      "SELECT stamp,substr(json_extract(body,'$.text'),1,200) AS preview,json_extract(body,'$.attachments[0].name') AS file,json_extract(body,'$.error') AS error FROM records WHERE kind='message' AND owner=? ORDER BY stamp DESC,rowid DESC LIMIT 1",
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
      cost: null,
      models: [],
    }

    const models = new Map<string, UsageSummary['models'][number]>()
    const rows = this.db.prepare("SELECT body FROM records WHERE kind='usage' AND stamp>=? ORDER BY stamp")
    let cost: number | null = 0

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

      // Connection names can change, and two connections can expose the same model ID.
      const key = JSON.stringify([usage.connection, usage.model])

      const entry = models.get(key) ?? {
        provider: usage.provider,
        model: usage.model,
        total: null,
      }

      entry.provider = usage.provider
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
      cost = cost == null || usage.cost == null ? null : cost + usage.cost
    }

    if (summary.calls && summary.calls === summary.reported) {
      summary.cost = cost
    }

    summary.models = [...models.values()].sort((a, b) => (b.total ?? -1) - (a.total ?? -1))

    return summary
  }

  snapshot(): Snapshot {
    return {
      profiles: this.all('profile').sort((a, b) => Number(b.pinned) - Number(a.pinned) || a.rank - b.rank),
      threads: this.recentThreads(),
      tasks: this.all('task').reverse(),
      connections: this.all('connection'),
      servers: this.all('server'),
      skills: this.all('skill'),
      memories: this.all('memory').reverse(),
      prefs: this.prefs,
      workspace: this.workspace,
    }
  }
}

export { uid, scrub, Store }

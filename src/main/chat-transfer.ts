import { readFile, writeFile } from 'node:fs/promises'
import type { Store } from './store'
import { memoryKey, scrub, uid } from './store'
import { profile, memory, id as recordId } from '../shared/schema'
import { z } from 'zod'

type PendingImport = {
  account: string
  id: string
  data: z.infer<typeof portable>
}

// Parsing before export strips local fields such as task traces and attachment references.
const portable = z.object({
  version: z.literal(1),
  profiles: z.array(profile),
  memories: z.array(memory),
  threads: z.array(
    z.object({
      id: recordId,
      title: z.string(),
      owner: recordId,
      time: z.number(),
    }),
  ),
  messages: z.array(
    z.object({
      id: recordId,
      thread: recordId,
      time: z.number(),
      text: z.string(),
      localOnly: z.literal(true).optional(),
      bot: z.string(),
      name: z.string(),
    }),
  ),
})

function validateArchive(db: Store, data: PendingImport['data']) {
  const profiles = new Map([...data.profiles, ...db.all('profile')].map((p) => [p.id, p]))
  const threads = new Map(data.threads.map((t) => [t.id, t]))

  if (
    new Set(data.profiles.map((p) => p.id)).size !== data.profiles.length ||
    threads.size !== data.threads.length ||
    data.threads.some((thread) => !profiles.has(thread.owner)) ||
    data.messages.some((message) => !threads.has(message.thread)) ||
    data.profiles.some(
      (p) =>
        profiles.get(p.id)?.kind !== p.kind ||
        (p.kind === 'group' &&
          (!p.members.includes(p.lead) ||
            p.members.length < 2 ||
            new Set(p.members).size !== p.members.length ||
            p.members.some((id) => profiles.get(id)?.kind !== 'bot'))),
    )
  ) {
    throw Error('This file references missing chats or group members.')
  }

  // Imported messages have no Codex turn IDs. Appending them to an existing chat
  // would make its visible history disagree with what the engine remembers.
  for (const thread of db.all('thread')) {
    threads.delete(thread.id)
  }

  return threads
}

// Match the store's content deduplication as well as archive IDs. An import
// must not replace an existing preference or change whether it is pinned.
function newMemories(db: Store, account: string, incoming: PendingImport['data']['memories']) {
  const saved = db.memories(account)
  const ids = new Set(saved.map((entry) => entry.id))
  const keys = new Set(saved.map(memoryKey))

  return incoming.filter((entry) => {
    const key = memoryKey(entry)

    if (ids.has(entry.id) || keys.has(key)) {
      return false
    }

    ids.add(entry.id)
    keys.add(key)

    return true
  })
}

function createChatTransfer(db: Store, identity: () => string) {
  // Keep the parsed archive until confirmation so a file change cannot alter the reviewed import.
  let pendingImport: PendingImport | undefined

  async function transfer(action: 'import' | 'export', path?: string) {
    if (!path) {
      return action === 'import' ? null : ''
    }

    const account = identity()

    if (action === 'export') {
      const snapshot = portable.parse({
        version: 1,
        profiles: db.all('profile'),
        memories: db.memories(account),
        threads: db.all('thread'),
        messages: db
          .all('message')
          .map((message) =>
            db.historyStatus(message) === 'published' ? message : { ...message, localOnly: true },
          ),
      })

      const content = JSON.stringify(
        snapshot,
        (_, value) => (typeof value === 'string' ? scrub(value) : value),
        2,
      )

      await writeFile(path, content, { mode: 0o600 })

      return 'Export complete'
    }

    const data = portable.parse(JSON.parse(await readFile(path, 'utf-8')))
    const id = uid()

    if (data.memories.length && !account) {
      throw Error('Sign in with ChatGPT to manage memories.')
    }

    const incoming = validateArchive(db, data)
    const messages = data.messages.filter((m) => incoming.has(m.thread))

    const counts = (['profiles', 'threads', 'messages'] as const).map((k) => {
      const kind = (
        {
          profiles: 'profile',
          threads: 'thread',
          messages: 'message',
        } as const
      )[k]

      const records = db.all(kind)
      const seen = new Set(records.map((x) => x.id))
      const before = seen.size

      for (const entry of k === 'messages' ? messages : data[k]) {
        seen.add(entry.id)
      }

      const add = seen.size - before

      return {
        label: k,
        add,
        skip: data[k].length - add,
      }
    })

    const memories = newMemories(db, account, data.memories)

    pendingImport = { id, account, data: { ...data, messages, memories } }

    return {
      id,
      counts: [
        ...counts,
        { label: 'memories', add: memories.length, skip: data.memories.length - memories.length },
      ],
    }
  }

  function applyImport(id: string) {
    if (id !== pendingImport?.id || pendingImport.account !== identity()) {
      throw Error('Choose the import file again.')
    }

    const { data, account } = pendingImport

    pendingImport = undefined

    db.batch(() => {
      const incoming = validateArchive(db, data)

      for (const p of data.profiles) {
        if (!db.find('profile', p.id)) {
          db.put('profile', p)
        }
      }

      for (const m of newMemories(db, account, data.memories)) {
        db.remember(account, m)
      }

      for (const t of data.threads) {
        if (!db.find('thread', t.id)) {
          db.put('thread', { ...t, unread: false })
        }
      }

      for (const m of data.messages) {
        if (incoming.has(m.thread) && !db.find('message', m.id)) {
          db.put('message', { ...m, task: '' })
        }
      }

      db.ensureThreads()
    })

    return 'Imported contacts, chats and memories'
  }

  return { transfer, applyImport }
}

export { createChatTransfer }

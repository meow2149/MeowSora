import { readFile, writeFile } from 'node:fs/promises'
import type { Store } from './store'
import { scrub, uid } from './store'
import { profile, memory } from '../shared/schema'
import { z } from 'zod'

type PendingImport = {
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
      id: z.string(),
      title: z.string(),
      owner: z.string(),
      time: z.number(),
    }),
  ),
  messages: z.array(
    z.object({
      id: z.string(),
      thread: z.string(),
      time: z.number(),
      text: z.string(),
      bot: z.string(),
      name: z.string(),
    }),
  ),
})

function createChatTransfer(db: Store) {
  // Keep the parsed archive until confirmation so a file change cannot alter the reviewed import.
  let pendingImport: PendingImport | undefined

  async function transfer(action: 'import' | 'export', path?: string) {
    if (!path) {
      return action === 'import' ? null : ''
    }

    if (action === 'export') {
      const snapshot = portable.parse({
        version: 1,
        profiles: db.all('profile'),
        memories: db.all('memory'),
        threads: db.all('thread'),
        messages: db.all('message'),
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

    // Existing records win ID collisions both during validation and when the import is applied.
    const knownProfiles = new Map([...data.profiles, ...db.all('profile')].map((p) => [p.id, p]))
    const knownThreads = new Set([...db.all('thread'), ...data.threads].map((t) => t.id))

    if (
      data.threads.some((thread) => !knownProfiles.has(thread.owner)) ||
      data.messages.some((message) => !knownThreads.has(message.thread)) ||
      data.profiles.some(
        (profile) =>
          profile.kind === 'group' &&
          (!profile.members.includes(profile.lead) ||
            new Set(profile.members).size < 2 ||
            profile.members.some((id) => knownProfiles.get(id)?.kind !== 'bot')),
      )
    ) {
      throw Error('This file references missing chats or group members.')
    }

    const counts = (['profiles', 'threads', 'messages', 'memories'] as const).map((k) => {
      const kind = (
        {
          profiles: 'profile',
          threads: 'thread',
          messages: 'message',
          memories: 'memory',
        } as const
      )[k]

      const seen = new Set(db.all(kind).map((x) => x.id))
      const before = seen.size

      for (const entry of data[k]) {
        seen.add(entry.id)
      }

      const add = seen.size - before

      return {
        label: k,
        add,
        skip: data[k].length - add,
      }
    })

    pendingImport = { id, data }

    return { id, counts }
  }

  function applyImport(id: string) {
    if (id !== pendingImport?.id) {
      throw Error('Choose the import file again.')
    }

    const { data } = pendingImport

    pendingImport = undefined

    db.batch(() => {
      // Imported contacts must not inherit access to local skills or servers through matching IDs.
      for (const p of data.profiles) {
        if (!db.find('profile', p.id)) {
          db.put('profile', {
            ...p,
            skills: [],
            servers: [],
          })
        }
      }

      for (const m of data.memories) {
        if (!db.find('memory', m.id)) {
          db.remember(m)
        }
      }

      for (const t of data.threads) {
        if (!db.find('thread', t.id)) {
          db.put('thread', { ...t, unread: false })
        }
      }

      for (const m of data.messages) {
        if (!db.find('message', m.id)) {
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

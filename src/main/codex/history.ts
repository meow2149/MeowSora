import { lstat, rm, rmdir } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { z } from 'zod'
import { activeTask } from '../../shared/schema'
import type { Store, Session } from '../store'
import type { CodexClient } from './client'

type Client = Pick<CodexClient, 'request' | 'generation'>

const page = z.object({
  data: z.array(z.object({ turnId: z.string(), item: z.unknown() })),
  nextCursor: z.string().nullable(),
})
const visible = z.discriminatedUnion('type', [
  z.object({ type: z.literal('agentMessage'), text: z.string() }),
  z.object({
    type: z.literal('userMessage'),
    clientId: z.string().nullable(),
    content: z.array(z.object({ type: z.string(), text: z.string().optional() })),
  }),
])

async function readTurns(client: Client, threadId: string) {
  const replies = new Map<string, string[]>()
  const requests = new Map<string, string>()
  const seen = new Set<string>()
  let cursor: string | null = null

  do {
    const response = page.parse(
      await client.request('thread/items/list', {
        threadId,
        cursor,
        sortDirection: 'asc',
      }),
    )

    for (const { turnId, item } of response.data) {
      const value = visible.safeParse(item).data

      if (value?.type === 'agentMessage') {
        const parts = replies.get(turnId) ?? []

        parts.push(value.text)
        replies.set(turnId, parts)
      } else if (value?.type === 'userMessage' && value.clientId) {
        const text = value.content
          .filter((part) => part.type === 'text')
          .map((part) => part.text)
          .join('')

        requests.set(value.clientId, text)
      }
    }

    cursor = response.nextCursor
    if (cursor) {
      if (seen.has(cursor)) {
        throw Error('Could not load this chat from Codex.')
      }
      seen.add(cursor)
    }
  } while (cursor)

  return { replies, requests }
}

class History {
  private loaded = new Map<string, string>()
  private deleting = Promise.resolve()

  constructor(
    private db: Store,
    private client: Client,
  ) {}

  async messages(id: string) {
    const thread = this.db.get('thread', id)

    // A member's private Codex transcript includes delegation prompts. Only the
    // published group timeline may be displayed or exported as group chat.
    if (this.db.get('profile', thread.owner).kind === 'bot' && !this.busy(id)) {
      await Promise.all(this.db.all('session', id).map((session) => this.reconcile(session)))
    }

    return this.db.all('message', id)
  }

  private busy(thread: string) {
    return this.db.all('task', thread).some((task) => activeTask(task.status))
  }

  private async reconcile(session: Session) {
    const key = this.client.generation + '/' + session.through

    if (this.loaded.get(session.codexId) === key) {
      return
    }

    let turns: Awaited<ReturnType<typeof readTurns>>

    try {
      turns = await readTurns(this.client, session.codexId)
    } catch {
      // The local search index remains readable when Codex is unavailable.
      // Leave this revision unloaded so opening the chat again retries it.
      return
    }

    const current = this.db.find('session', session.id)

    if (!current || current.through !== session.through || this.busy(session.thread)) {
      return
    }

    this.db.batch(() => {
      for (const message of this.db.all('message', session.thread)) {
        if (message.codexThread !== session.codexId || !message.turnId || message.status) {
          continue
        }

        const text = message.bot
          ? turns.replies.get(message.turnId)?.join('\n\n')
          : turns.requests.get(message.id)
        const attachmentOnly = !message.bot && !message.text && message.attachments?.length

        if (text !== undefined && !attachmentOnly && text !== message.text) {
          this.db.put('message', { ...message, text })
        }
      }
    })
    this.loaded.set(session.codexId, key)
  }

  flushDeletes() {
    const next = this.deleting.then(() => this.removePending())

    // The caller sees the failure. Keep later deletions and retries independent.
    this.deleting = next.catch(() => undefined)

    return next
  }

  private async removeAttachment(id: string, name: string) {
    const root = join(this.db.dir, 'attachments')

    const folder = join(root, id)

    // A tool may have replaced an attachment directory or added files to it.
    // Remove only the copy we made, never a user's original or the entire tree.
    try {
      if (
        !z.uuid().safeParse(id).success ||
        name !== basename(name) ||
        name === '.' ||
        name === '..' ||
        (await lstat(root)).isSymbolicLink() ||
        (await lstat(folder)).isSymbolicLink()
      ) {
        throw Error('Invalid attachment path.')
      }

      await rm(join(folder, name), { force: true })
      await rmdir(folder)
    } catch (error) {
      if (!(
        error instanceof Error &&
        'code' in error &&
        (error.code === 'ENOENT' || error.code === 'ENOTEMPTY')
      )) {
        throw error
      }
    }

    this.db.remove('pendingAttachment', id)
  }

  private async removePending() {
    let failed = false

    for (const { id, name } of this.db.all('pendingAttachment')) {
      try {
        await this.removeAttachment(id, name)
      } catch {
        failed = true
      }
    }

    for (const { id: threadId } of this.db.all('pendingDelete')) {
      try {
        await this.client.request('thread/delete', { threadId })
      } catch (error) {
        if (!(
          error instanceof Error && /no rollout found for thread id|thread not found/i.test(error.message)
        )) {
          failed = true
          continue
        }
      }

      this.db.remove('pendingDelete', threadId)
      this.loaded.delete(threadId)
    }

    if (failed) {
      throw Error('Could not finish deleting a Codex chat. MeowSora will retry on startup.')
    }
  }
}

export { History }

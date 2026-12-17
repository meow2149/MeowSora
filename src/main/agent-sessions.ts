import { realpathSync } from 'node:fs'
import { relative } from 'node:path'
import { z } from 'zod'
import type { Event } from '../shared/ipc'
import type { Message } from '../shared/schema'
import type { CodexClient } from './codex/client'
import type { Session, Store } from './store'
import { scrub, uid } from './store'
import type { Workspace } from './workspace'
import type { Step, Work } from './agent-context'
import { coordinator, invokeTool, threadContext, turnInput } from './agent-context'
import { TurnEvents } from './agent-events'
import type { Reply } from './agent-events'

type Client = Pick<CodexClient, 'request' | 'generation' | 'onNotification' | 'onDisconnect' | 'onToolCall'>

type Active = {
  work: Work
  ready: PromiseWithResolvers<void>
  done: Promise<Message>
  steering: Promise<void>
  tools: Set<Promise<string>>
  running?: {
    message: Reply
    session: Session
    events: TurnEvents
  }
}

const messageUpdateInterval = 45
const interruptTimeout = 5000
const threadResult = z.object({
  thread: z.object({ id: z.string().min(1) }),
  modelProvider: z.literal('openai'),
  cwd: z.string(),
})

const turnResult = z.object({ turn: z.object({ id: z.string().min(1) }) })
const steerResult = z.object({ turnId: z.string() })
const call = z.object({
  threadId: z.string(),
  turnId: z.string(),
  tool: z.string(),
  arguments: z.unknown(),
})

function errorText(error: unknown) {
  return scrub(error instanceof Error ? error.message : String(error))
}

function toolResult(success: boolean, text: string) {
  return { success, contentItems: [{ type: 'inputText', text }] }
}

function nextTime(db: Store, thread: string) {
  return Math.max(Date.now(), db.latestMessageTime(thread) + 1)
}

class AgentSessions {
  closing = false
  private active = new Map<string, Active>()
  private subscriptions = new Map<string, Active>()

  constructor(
    private db: Store,
    private client: Client,
    private files: Pick<Workspace, 'track'>,
    private emit: (event: Event) => void,
    private delegate: (work: Work, steps: Step[]) => Promise<string>,
  ) {
    client.onToolCall((params) => this.toolCall(params))
  }

  save(message: Message) {
    this.db.put('message', message)
    this.emit({ kind: 'message', message })
  }

  private async toolCall(params: unknown) {
    try {
      const request = call.parse(params)
      const active = this.subscriptions.get(request.threadId)

      if (active) {
        await active.ready.promise

        if (request.tool === 'delegate') {
          await active.steering
        }
      }

      const turn = active?.running

      if (!active || !turn || turn.events.completed || turn.message.turnId !== request.turnId) {
        throw Error('This turn is no longer active.')
      }

      active.work.flow.stop.signal.throwIfAborted()

      const pending = invokeTool(
        this.db,
        active.work,
        turn.message,
        request.tool,
        request.arguments,
        this.delegate,
      )

      active.tools.add(pending)

      try {
        const result = await pending

        this.emit({ kind: 'change' })

        return toolResult(true, result)
      } finally {
        active.tools.delete(pending)
      }
    } catch (error) {
      return toolResult(false, errorText(error))
    }
  }

  private async open(work: Work) {
    const { task, bot, flow } = work
    const { contextKey, developerInstructions, dynamicTools } = threadContext(work)
    const previous = this.db.all('session', task.thread).find((s) => s.bot === bot.id && s.active)
    flow.stop.signal.throwIfAborted()

    if (previous && previous.account !== flow.account) {
      throw Error(
        'This chat belongs to another account. Start a new chat or sign in to the original account.',
      )
    }

    const options = {
      model: task.bindings[bot.id],
      modelProvider: 'openai',
      cwd: task.folder,
      developerInstructions,
      approvalPolicy: 'never',
      sandbox: 'danger-full-access',
      config: {
        'features.multi_agent': false,
        'features.memories': false,
        'memories.use_memories': false,
        'memories.generate_memories': false,
      },
    }

    if (previous && previous.contextKey === contextKey && previous.folder === task.folder) {
      try {
        const resumed = threadResult.parse(
          await this.client.request('thread/resume', {
            ...options,
            threadId: previous.codexId,
            excludeTurns: true,
          }),
        )

        if (
          resumed.thread.id !== previous.codexId ||
          relative(realpathSync.native(resumed.cwd), realpathSync.native(task.folder))
        ) {
          throw Error('Codex resumed an unexpected chat or working folder.')
        }

        return previous
      } catch (error) {
        // A transient connection or configuration error must not fork the chat.
        if (!/no rollout found for thread id/i.test(errorText(error))) {
          throw error
        }
      }
    }

    flow.stop.signal.throwIfAborted()

    const fresh = threadResult.parse(
      await this.client.request('thread/start', {
        ...options,
        ephemeral: false,
        dynamicTools,
      }),
    )

    if (relative(realpathSync.native(fresh.cwd), realpathSync.native(task.folder))) {
      throw Error('Codex opened an unexpected working folder.')
    }

    return this.db.batch(() => {
      if (previous) {
        this.db.put('session', { ...previous, active: false })
      }

      return this.db.put('session', {
        id: uid(),
        bot: bot.id,
        thread: task.thread,
        codexId: fresh.thread.id,
        folder: task.folder,
        account: flow.account,
        contextKey,
        active: true,
        through: 0,
      })
    })
  }

  private accepted(work: Work, message: Reply, session: Session, input: ReturnType<typeof turnInput>) {
    const { task, owner, flow } = work

    task.started = true
    session.through = Math.max(session.through, input.request.time)
    session.pending = input.pending
    message.memories = [...new Set([...(message.memories ?? []), ...input.memories])]

    this.db.batch(() => {
      this.db.put('task', task)
      this.db.put('session', session)

      // A broadcast enters group history only when its first recipient accepts it.
      if (!flow.root.started) {
        flow.root.started = true
        this.db.put('task', flow.root)
      }

      // A group user message fans out to multiple threads. Only private user
      // messages have a unique Codex identity for history reconciliation.
      if (owner.kind === 'bot') {
        this.db.put('message', {
          ...input.request,
          codexThread: session.codexId,
          turnId: message.turnId,
        })
      }

      this.db.put('message', message)
    })
  }

  private async steer(active: Active, work: Work) {
    await active.ready.promise

    const turn = active.running

    if (!turn || turn.events.completed || active.work.flow.stop.signal.aborted) {
      return false
    }

    const { message, session } = turn

    if (session.account !== work.flow.account || session.folder !== work.task.folder) {
      return false
    }

    const input = turnInput(this.db, session, work)

    work.flow.stop.signal.throwIfAborted()

    try {
      const result = steerResult.parse(
        await this.client.request('turn/steer', {
          ...input.params,
          expectedTurnId: message.turnId,
        }),
      )

      if (result.turnId !== message.turnId) {
        throw Error('Codex redirected the message to another turn.')
      }
    } catch (error) {
      // Only retry when Codex explicitly rejected the steer before delivery.
      if (/no active turn to steer/i.test(errorText(error))) {
        return false
      }

      throw error
    }

    this.accepted(work, message, session, input)

    if (coordinator(active.work)) {
      // Directly routed updates already have recipients. Replaying them in
      // pending assignments would ask members to act on the same request twice.
      if (work.flow.broadcast) {
        active.work.flow.broadcast = true
      } else {
        active.work.flow.followUps.push(input.request)
      }
    }

    return true
  }

  async turn(work: Work): Promise<Message> {
    const { task, flow, bot } = work
    const key = JSON.stringify([task.thread, bot.id])
    const signal = flow.stop.signal

    // Serialize only work for the same participant. A second user message
    // steers the live turn. A delegated assignment must get its own answer.
    while (true) {
      signal.throwIfAborted()

      const active = this.active.get(key)

      if (!active) {
        break
      }

      if (task.check === undefined) {
        const attempt = active.steering.then(() => this.steer(active, work))

        active.steering = attempt.then(
          () => undefined,
          () => undefined,
        )

        if (await attempt) {
          function cancel() {
            active?.work.flow.stop.abort()
          }

          if (signal.aborted) {
            cancel()
          }

          signal.addEventListener('abort', cancel, { once: true })

          try {
            return await active.done
          } catch (error) {
            if (active.work.flow.stop.signal.aborted) {
              flow.stop.abort()
            }

            throw error
          } finally {
            signal.removeEventListener('abort', cancel)
          }
        }
      }

      // The predecessor reports its own errors. A failed turn need not prevent
      // the next independent request from using this member's thread.
      await Promise.allSettled([active.done])
    }

    signal.throwIfAborted()

    const done = Promise.withResolvers<Message>()
    const active: Active = {
      work,
      ready: Promise.withResolvers<void>(),
      done: done.promise,
      steering: Promise.resolve(),
      tools: new Set(),
    }

    this.active.set(key, active)
    void this.run(active)
      .finally(() => {
        active.ready.resolve()
        this.active.delete(key)
      })
      .then(done.resolve, done.reject)

    return done.promise
  }

  private async run(active: Active) {
    const { task, bot, flow, owner } = active.work
    const signal = flow.stop.signal
    const model = flow.models.find((entry) => entry.id === task.bindings[bot.id])

    if (!model) {
      throw Error('The selected model is unavailable. Choose another model.')
    }

    const thinking = bot.thinking || flow.thinking
    const effort = model.efforts.includes(thinking) ? thinking : model.defaultEffort
    const message: Reply = {
      id: uid(),
      task: task.id,
      thread: task.thread,
      bot: bot.id,
      name: bot.name,
      time: nextTime(this.db, task.thread),
      text: '',
      model: model.id,
      folder: task.folder,
      status: 'Connecting',
      trace: [],
    }

    this.save(message)

    let timer: NodeJS.Timeout | undefined
    const update = () => {
      timer ??= setTimeout(() => {
        timer = undefined
        this.emit({ kind: 'message', message })
      }, messageUpdateInterval)
    }

    const generation = this.client.generation

    try {
      const session = await this.open(active.work)

      message.codexThread = session.codexId
      signal.throwIfAborted()

      const events = new TurnEvents(this.db, session, message, owner.id, update)
      const finish = await this.files.track(task.folder, task.id)

      this.subscriptions.set(session.codexId, active)

      try {
        if (generation !== this.client.generation) {
          throw Error('Codex disconnected before the message was sent.')
        }

        const input = turnInput(this.db, session, active.work)

        await this.execute(active, events, message, session, input, effort)
      } finally {
        this.subscriptions.delete(session.codexId)

        const report = await finish(events.edits)

        events.attachChanges(report.changes, report.tracking)
      }

      signal.throwIfAborted()

      if (!message.text && !message.trace.some((step) => step.kind !== 'reasoning')) {
        throw Error('The model returned no content.')
      }

      return message
    } catch (error) {
      if (signal.aborted) {
        message.error = this.closing ? 'Interrupted' : 'Stopped'
      } else {
        message.error = errorText(error)
      }

      throw error
    } finally {
      clearTimeout(timer)
      active.ready.resolve()

      // Publish completed replies after any parallel messages. A member's
      // through cursor must never pass a reply that was still streaming.
      message.time = nextTime(this.db, task.thread)
      message.status = undefined
      message.conclusion =
        !message.error && !!message.text && message.trace.some((t) => t.tool === 'delegate')

      for (const step of message.trace) {
        if (step.state === 'Running') {
          step.state = 'Interrupted'
        }
      }

      this.save(message)

      if (message.codexThread && this.client.generation === generation) {
        try {
          await this.client.request('thread/unsubscribe', { threadId: message.codexThread })
        } catch (error) {
          this.emit({ kind: 'alert', text: errorText(error) })
        }
      }
    }
  }

  private async execute(
    active: Active,
    events: TurnEvents,
    message: Reply,
    session: Session,
    input: ReturnType<typeof turnInput>,
    effort: string,
  ) {
    const signal = active.work.flow.stop.signal
    const pending: { method: string; params: unknown }[] = []
    const unsubscribe = this.client.onNotification((method, params) => {
      if (!message.turnId) {
        pending.push({ method, params })

        return
      }

      try {
        events.receive(method, params)
      } catch (error) {
        events.end({ status: 'failed', error: errorText(error) })
      }
    })
    const disconnect = this.client.onDisconnect((error) => {
      events.end({ status: 'failed', error: errorText(error) })
    })

    let timer: NodeJS.Timeout | undefined

    const interrupt = () => {
      if (events.completed) {
        return
      }

      timer = setTimeout(() => events.end({ status: 'interrupted' }), interruptTimeout)
      void this.client
        .request('turn/interrupt', {
          threadId: session.codexId,
          turnId: message.turnId,
        })
        .catch((error: unknown) => {
          events.end({ status: 'failed', error: errorText(error) })
        })
    }

    try {
      signal.throwIfAborted()

      const { turn } = turnResult.parse(
        await this.client.request('turn/start', {
          ...input.params,
          model: message.model,
          effort: effort || undefined,
        }),
      )

      message.turnId = turn.id
      message.status = 'Thinking'
      active.running = { message, session, events }

      this.accepted(active.work, message, session, input)
      active.ready.resolve()
      this.emit({ kind: 'message', message })

      // A stdio read can contain the RPC response and all the turn events.
      // Replay buffered events only after the response binds the turn ID.
      for (const event of pending) {
        events.receive(event.method, event.params)
      }

      pending.length = 0
      signal.addEventListener('abort', interrupt, { once: true })

      if (signal.aborted) {
        interrupt()
      }

      const outcome = await events.result

      // A disconnected coordinator can still have delegates in the middle of
      // file tracking. Stop and settle them before releasing the parent turn.
      if (active.tools.size) {
        if (outcome.status !== 'completed') {
          active.work.flow.stop.abort()
        }

        await Promise.allSettled(active.tools)
      }

      await active.steering
      signal.throwIfAborted()

      if (outcome.status !== 'completed') {
        throw Error(outcome.error || 'Codex turn ' + outcome.status + '.')
      }
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', interrupt)
      unsubscribe()
      disconnect()
    }
  }
}

export { AgentSessions, errorText, nextTime }
export type { Client }

import { relative, isAbsolute } from 'node:path'
import { z } from 'zod'
import type { Message, Trace } from '../shared/schema'
import type { Store, Session } from './store'
import { scrub } from './store'

type Reply = Message & { trace: Trace[] }
type Outcome = { status: string; error?: string }
type FileEdit = z.infer<typeof fileEdit>

const traceTextLimit = 40_000
const notification = z.object({
  threadId: z.string(),
  turnId: z.string().optional(),
  turn: z
    .object({
      id: z.string(),
      status: z.string(),
      items: z.array(z.unknown()).optional(),
      error: z.object({ message: z.string() }).nullish(),
    })
    .optional(),
})

const itemId = z.object({ id: z.string() })
const delta = z.object({ itemId: z.string(), delta: z.string() })
const toolFields = {
  id: z.string(),
  status: z.string(),
  durationMs: z.number().nullish(),
}

const fileEdit = z.object({
  path: z.string(),
  diff: z.string(),
  kind: z.discriminatedUnion('type', [
    z.object({ type: z.literal('add') }),
    z.object({ type: z.literal('delete') }),
    z.object({ type: z.literal('update'), move_path: z.string().nullable() }),
  ]),
})

const item = z.discriminatedUnion('type', [
  itemId.extend({ type: z.literal('agentMessage'), text: z.string() }),
  itemId.extend({ type: z.literal('reasoning'), summary: z.array(z.string()) }),
  z.object({
    ...toolFields,
    type: z.literal('commandExecution'),
    command: z.string(),
    exitCode: z.number().nullish(),
    aggregatedOutput: z.string().nullish(),
  }),
  z.object({
    ...toolFields,
    type: z.literal('fileChange'),
    changes: z.array(fileEdit),
  }),
  z.object({
    ...toolFields,
    type: z.literal('dynamicToolCall'),
    tool: z.string(),
    arguments: z.unknown(),
    contentItems: z.array(z.object({ text: z.string().optional() })).nullish(),
    success: z.boolean().nullish(),
  }),
  z.object({
    ...toolFields,
    type: z.literal('mcpToolCall'),
    server: z.string(),
    tool: z.string(),
    arguments: z.unknown(),
    result: z.unknown(),
    error: z.unknown(),
  }),
  itemId.extend({ type: z.literal('webSearch'), query: z.string() }),
])

const tokenUsage = z.object({
  total: z.object({
    inputTokens: z.number(),
    outputTokens: z.number(),
    cachedInputTokens: z.number(),
    cacheWriteInputTokens: z.number(),
    totalTokens: z.number(),
  }),
  last: z.object({ totalTokens: z.number() }).optional(),
  modelContextWindow: z.number().nullish(),
})

function traceText(value: unknown) {
  return scrub(JSON.stringify(value, null, 2) ?? '').slice(0, traceTextLimit)
}

function toolTrace(data: z.infer<typeof item>, folder: string, final: boolean): Trace | undefined {
  const trace: Trace = {
    id: data.id,
    tool: '',
    input: '',
    output: '',
    state: final ? 'Done' : 'Running',
  }

  if ('status' in data) {
    trace.durationMs = data.durationMs ?? undefined

    if (data.status === 'failed' || data.status === 'declined') {
      trace.state = 'Failed'
    }
  }

  switch (data.type) {
    case 'reasoning':
      // Only the public summary is displayable. Never read the raw reasoning content.
      if (!final || !data.summary.length) {
        return
      }

      trace.kind = 'reasoning'
      trace.tool = 'thinking'
      trace.output = scrub(data.summary.join('\n\n')).slice(0, traceTextLimit)

      break
    case 'commandExecution':
      trace.tool = 'shell'
      trace.input = traceText({ command: data.command })
      trace.output = scrub(data.aggregatedOutput ?? '').slice(-traceTextLimit)
      trace.exitCode = data.exitCode

      break
    case 'fileChange': {
      const paths = data.changes.map(({ path }) => (isAbsolute(path) ? relative(folder, path) : path))

      trace.tool = 'edit'
      trace.input = traceText(paths.length === 1 ? { path: paths[0] } : { paths })
      // Raw patch events can contain the full text of a deleted secret file.
      // Attach the verified workspace diff only after the turn finishes.

      break
    }
    case 'dynamicToolCall':
      trace.tool = data.tool
      // Memory content belongs to the current workspace, not the local chat timeline.
      trace.input = data.tool === 'remember' ? '' : traceText(data.arguments)
      trace.output = scrub(data.contentItems?.map((entry) => entry.text).join('\n') ?? '').slice(
        0,
        traceTextLimit,
      )

      if (data.success === false) {
        trace.state = 'Failed'
      }

      break
    case 'mcpToolCall':
      trace.tool = data.server + '.' + data.tool
      trace.input = traceText(data.arguments)
      trace.output = traceText(data.error ?? data.result ?? undefined)

      break
    case 'webSearch':
      trace.tool = 'web_search'
      trace.input = traceText({ query: data.query })

      break
    default:
      return
  }

  return trace
}

class TurnEvents {
  private text = new Map<string, string>()
  private finalized = new Set<string>()
  private completion = Promise.withResolvers<Outcome>()
  readonly edits = new Map<string, FileEdit[]>()
  private previous: Session['tokens']
  completed = false

  constructor(
    private db: Store,
    private session: Session,
    private message: Reply,
    private owner: string,
    private update: () => void,
  ) {
    this.previous = session.tokens
  }

  get result() {
    return this.completion.promise
  }

  end(outcome: Outcome) {
    this.completed = true
    this.completion.resolve(outcome)
  }

  receive(method: string, params: unknown) {
    if (this.completed) {
      return
    }

    const event = notification.safeParse(params).data

    if (
      !event ||
      event.threadId !== this.session.codexId ||
      (event.turn?.id ?? event.turnId) !== this.message.turnId
    ) {
      return
    }

    if (method === 'turn/completed' && event.turn) {
      for (const part of event.turn.items ?? []) {
        this.record(part, true)
      }

      // Steering can abandon an in-flight agent message without an item/completed
      // event. On success publish only the text committed to Codex history.
      if (event.turn.status === 'completed' && this.finalized.size) {
        this.message.text = [...this.text]
          .filter(([id]) => this.finalized.has(id))
          .map(([, text]) => text)
          .join('\n\n')
      }

      this.end({ status: event.turn.status, error: event.turn.error?.message })

      return
    }

    if (method === 'thread/tokenUsage/updated') {
      this.usage(z.object({ tokenUsage }).parse(params).tokenUsage)
    } else if (method === 'item/started' || method === 'item/completed') {
      this.record(z.object({ item: z.unknown() }).parse(params).item, method === 'item/completed')
    } else if (method === 'item/agentMessage/delta') {
      const part = delta.parse(params)

      this.text.set(part.itemId, (this.text.get(part.itemId) ?? '') + part.delta)
      this.message.text = [...this.text.values()].join('\n\n')
      this.message.status = 'Writing'
    } else if (method === 'item/commandExecution/outputDelta') {
      const part = delta.parse(params)
      const step = this.message.trace.find((entry) => entry.id === part.itemId)

      if (step) {
        step.output = scrub(step.output + part.delta).slice(-traceTextLimit)
      }
    } else {
      return
    }

    this.update()
  }

  private record(raw: unknown, final: boolean) {
    const data = item.safeParse(raw).data

    if (!data) {
      return
    }

    if (data.type === 'agentMessage') {
      if (final) {
        this.finalized.add(data.id)
      }

      this.text.set(data.id, data.text)
      this.message.text = [...this.text.values()].join('\n\n')
      this.message.status = 'Writing'

      return
    }

    // turn/completed can repeat item/completed. Replay each successful patch only once.
    if (data.type === 'fileChange' && final) {
      if (data.status === 'completed') {
        this.edits.set(data.id, data.changes)
      } else {
        this.edits.delete(data.id)
      }
    }

    const trace = toolTrace(data, this.session.folder, final)

    if (!trace) {
      return
    }

    const existing = this.message.trace.find((entry) => entry.id === trace.id)

    if (existing) {
      Object.assign(existing, trace, { output: trace.output || existing.output })
    } else {
      this.message.trace.push(trace)
    }

    this.message.status = final ? 'Thinking' : trace.tool
  }

  attachChanges(changes: Map<string, NonNullable<Trace['changes']>>, tracking?: string) {
    for (const step of this.message.trace) {
      if (this.edits.has(step.id)) {
        step.changes = changes.get(step.id)
        step.tracking = tracking
        step.output = (step.changes ?? [])
          .map((change) => this.db.get('change', change.id).diff)
          .join('\n')
          .slice(0, traceTextLimit)
      }
    }
  }

  private usage({ total, last, modelContextWindow }: z.infer<typeof tokenUsage>) {
    const { session, message } = this
    const previous = this.previous
    const tokens = {
      input: total.inputTokens,
      output: total.outputTokens,
      cacheRead: total.cachedInputTokens,
      cacheWrite: total.cacheWriteInputTokens,
      total: total.totalTokens,
    }

    if (modelContextWindow && last) {
      message.context = Math.min(100, (last.totalTokens / modelContextWindow) * 100)
    }

    // The app server publishes cumulative thread totals, including intermediate
    // calls. Upsert one turn's difference and its next baseline atomically.
    function difference(key: keyof typeof tokens) {
      return Math.max(0, tokens[key] - (previous?.[key] ?? 0))
    }

    session.tokens = tokens
    this.db.batch(() => {
      this.db.put('session', session)
      this.db.put('usage', {
        id: message.id,
        task: message.task,
        thread: message.thread,
        bot: message.bot,
        owner: this.owner,
        message: message.id,
        model: message.model ?? '',
        time: Date.now(),
        input: difference('input'),
        output: difference('output'),
        cacheRead: difference('cacheRead'),
        cacheWrite: difference('cacheWrite'),
        total: difference('total'),
      })
    })
  }
}

export { TurnEvents }
export type { FileEdit, Reply }

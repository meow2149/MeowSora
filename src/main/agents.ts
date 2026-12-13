import { existsSync } from 'node:fs'
import { selectedModel, activeTask } from '../shared/schema'
import type { Event } from '../shared/ipc'
import type { Profile, Task } from '../shared/schema'
import type { Store } from './store'
import { uid } from './store'
import type { Providers } from './providers'
import type { Workspace } from './workspace'
import type { Extensions } from './extensions'
import { routeMessage } from '../shared/routing'
import { maxDelegationDepth, AgentSessions, output, errorText, waitUntilResumed } from './agent-sessions'
import type { Step, Work, Flow } from './agent-sessions'

type Assignment = {
  child: Task
  bot: Profile
  stage: number
}

const maxDelegations = 16
const maxParallelSteps = 8
const resultLimit = 4000
const handoffLimit = 8000

class Agents {
  active = ''
  private flows = new Map<string, Flow>()
  private drains = new Map<string, Promise<void>>()
  private sessions: AgentSessions

  constructor(
    private db: Store,
    providers: Providers,
    ext: Extensions,
    private files: Workspace,
    private emit: (event: Event) => void,
    private notify: (title: string, body: string) => void,
  ) {
    this.sessions = new AgentSessions(db, providers, ext, files, emit, (work, steps) =>
      this.delegate(work, steps),
    )
  }

  private changed() {
    this.emit({ kind: 'change' })
  }

  private status(task: Task, status: Task['status'], result?: string) {
    task.status = this.sessions.closing && status === 'Cancelled' ? 'Interrupted' : status
    task.result = result
    this.db.put('task', task)
    this.changed()
  }

  // Freeze each member's model when the request is queued, including potential delegates.
  private modelBindings(members: Profile[]) {
    const defaultModel = this.db.prefs.model

    return Object.fromEntries(members.map((member) => [member.id, member.model || defaultModel]))
  }

  send(threadId: string, text: string, reply?: string, fileIds: string[] = []) {
    const thread = this.db.get('thread', threadId)
    const owner = this.db.get('profile', thread.owner)
    const quote = reply ? this.db.get('message', reply) : undefined

    if (quote && quote.thread !== thread.id) {
      throw Error('Reply must belong to this chat.')
    }

    const {
      recipients: bots,
      members,
      automatic,
    } = routeMessage(owner, this.db.all('profile'), text, quote)

    if (!text.trim() && !fileIds.length) {
      throw Error('Enter a message.')
    }
    if (!bots.length) {
      throw Error('Mention a member or reply to their message.')
    }

    if (text.trim().startsWith('/')) {
      const name = text.trim().split(/\s+/)[0].slice(1)
      const skill = this.db.all('skill').find((s) => s.name === name)

      if (
        skill &&
        (!skill.enabled || !bots.some((bot) => bot.skills.includes(skill.id))) &&
        owner.mode !== 'Auto'
      ) {
        throw Error('Enable this skill and assign it to a responding bot in Bot settings.')
      }
    }

    const folder = this.files.folder(owner.id)

    const attachments = fileIds.map((id) => {
      const item = this.db.find('attachment', id)

      if (!item || !existsSync(item.path)) {
        throw Error('An attachment is missing. Remove it and attach the file again.')
      }

      return item
    })

    const bindings = this.modelBindings(owner.kind === 'group' ? members : [owner])
    const connections = this.db.all('connection')

    for (const bot of bots) {
      selectedModel(connections, bindings[bot.id])
    }

    const root = uid()
    const id = uid()
    const time = Date.now()

    this.db.put('thread', {
      ...thread,
      time,
      title:
        thread.title === 'New chat'
          ? (text.trim() || attachments[0]?.name || 'Chat').slice(0, 60)
          : thread.title,
    })

    this.sessions.save({
      id,
      thread: thread.id,
      name: 'You',
      bot: '',
      time,
      text,
      task: root,
      reply,
      attachments,
    })

    this.db.put('task', {
      id: root,
      thread: thread.id,
      bot: bots[0].id,
      root,
      title: (text || 'Attachments').slice(0, 100),
      time,
      status: 'Queued',
      request: id,
      recipients: bots.map((bot) => bot.id),
      automatic,
      bindings,
      started: false,
      folder,
    })

    this.changed()
    void this.drain(thread.id)

    return root
  }

  retry(key: string) {
    const message = this.db.get('message', key)
    const task = this.db.get('task', message.task)

    this.control(task.id, 'retry')
  }

  private retryTask(task: Task) {
    const { id } = task
    const root = this.db.get('task', task.root)

    if (activeTask(root.status) || this.flows.has(task.root)) {
      throw Error('This task is still active.')
    }

    const request = this.db.get('message', task.request)

    const children = this.db
      .all('task', task.thread)
      .filter((job) => job.root === task.root && job.id !== task.root)

    if (!children.length) {
      if (task.parent) {
        throw Error('This assignment belongs to a previous run. Retry the original task.')
      }

      this.send(
        task.thread,
        request.text,
        request.reply,
        request.attachments?.map((attachment) => attachment.id),
      )

      return
    }

    if (task.status === 'Completed') {
      throw Error('This step already completed.')
    }

    // Keep stable IDs and dependency edges. A failed enclosing step with subtasks
    // must not issue the delegation again.
    const jobs = children.filter(
      (c) => c.status !== 'Completed' && !children.some((b) => b.parent === c.id),
    )

    const selected = new Set([id])

    for (const child of children) {
      if (child.parent && selected.has(child.parent)) {
        selected.add(child.id)
      }
    }

    const recovery = jobs
      .filter((c) => id === root.id || selected.has(c.id))
      .sort((a, b) => (a.depends?.length ?? 0) - (b.depends?.length ?? 0))
      .map((c) => c.id)

    if (!recovery.length) {
      throw Error('All assigned steps completed. Ask for a new summary in chat.')
    }

    const thread = this.db.get('thread', task.thread)
    const owner = this.db.get('profile', thread.owner)
    const bindings = this.modelBindings(owner.members.map((member) => this.db.get('profile', member)))
    const connections = this.db.all('connection')

    for (const c of jobs.filter((c) => recovery.includes(c.id))) {
      if (!owner.members.includes(c.bot)) {
        throw Error('A member is no longer in this group.')
      }

      selectedModel(connections, bindings[c.bot])

      if (c.depends?.some((d) => !recovery.includes(d) && this.db.get('task', d).status !== 'Completed')) {
        throw Error('Retry the preceding steps first.')
      }
    }

    this.db.put('task', {
      ...root,
      recovery,
      bindings,
      status: 'Queued',
      result: undefined,
    })

    this.changed()
    void this.drain(task.thread)
  }

  control(id: string, op: 'stop' | 'pause' | 'resume' | 'retry') {
    const task = this.db.get('task', id)
    const flow = this.flows.get(task.root)

    if (op === 'retry') {
      this.retryTask(task)

      return
    }

    if (!activeTask(task.status)) {
      return
    }
    if (op !== 'stop' && (task.id !== task.root || task.status === 'Queued')) {
      throw Error('Only a running task can be paused or resumed.')
    }

    if (!flow) {
      if (task.status === 'Queued' && op === 'stop') {
        this.status(task, 'Cancelled')
      }

      return
    }

    if (id !== task.root && op === 'stop') {
      this.sessions.stop(id)
      this.status(task, 'Cancelled')

      return
    }

    if (flow.stop.signal.aborted) {
      return
    }
    if (op === 'stop') {
      flow.stop.abort()
    }

    flow.paused = op === 'pause'

    if (!flow.paused) {
      for (const resume of flow.resume) {
        resume()
      }

      flow.resume.clear()
    }

    const statuses = {
      pause: 'Paused',
      stop: 'Cancelled',
      resume: 'Running',
    } as const

    this.status(this.db.get('task', task.root), statuses[op])
  }

  stopAll(thread?: string) {
    for (const task of this.db.all('task', thread)) {
      if (task.id === task.root && activeTask(task.status)) {
        this.control(task.id, 'stop')
      }
    }
  }

  async shutdown() {
    this.sessions.closing = true

    // A paused task checks for cancellation only after its wait resolves. Wake it before
    // waiting for the queues to finish so shutdown cannot stall on a paused conversation.
    for (const flow of this.flows.values()) {
      flow.stop.abort()
      flow.paused = false

      for (const resume of flow.resume) {
        resume()
      }
    }

    await Promise.all(this.drains.values())
  }

  private async drain(threadId: string) {
    if (this.sessions.closing || this.drains.has(threadId)) {
      return
    }

    // Register before starting work so shutdown can await even a paused queue.
    const drained = Promise.withResolvers<void>()

    this.drains.set(threadId, drained.promise)

    try {
      while (!this.sessions.closing) {
        const task = this.db.all('task', threadId).find((t) => t.id === t.root && t.status === 'Queued')

        if (!task) {
          break
        }

        await this.runTask(task)
      }
    } catch (error) {
      this.emit({ kind: 'alert', text: errorText(error) })
    } finally {
      this.drains.delete(threadId)
      drained.resolve()
    }
  }

  private async runTask(task: Task) {
    const threadId = task.thread

    const flow: Flow = {
      stop: new AbortController(),
      paused: false,
      resume: new Set(),
      seen: new Set(),
      visits: 0,
    }

    this.flows.set(task.id, flow)
    task.started = true
    this.status(task, 'Running')

    try {
      await this.execute(task, flow)
    } catch (e) {
      const error = errorText(e)

      this.status(task, flow.stop.signal.aborted ? 'Cancelled' : 'Failed', error)

      if (
        !flow.stop.signal.aborted &&
        !this.db.all('message', threadId).some((m) => m.bot && m.task === task.id && m.error)
      ) {
        this.sessions.save({
          id: uid(),
          thread: threadId,
          time: Date.now(),
          name: this.db.find('profile', task.bot)?.name ?? 'Assistant',
          bot: task.bot,
          task: task.id,
          text: '',
          error,
        })
      }
    } finally {
      this.flows.delete(task.id)

      const thread = this.db.find('thread', threadId)

      if (thread) {
        this.db.put('thread', {
          ...thread,
          unread: this.active !== thread.id,
          time: Date.now(),
        })

        if (!this.sessions.closing && this.db.prefs.notify) {
          this.notify(this.db.get('profile', thread.owner).name, task.status)
        }
      }

      this.changed()
    }
  }

  private async execute(task: Task, flow: Flow) {
    const threadId = task.thread
    const thread = this.db.get('thread', threadId)
    const owner = this.db.get('profile', thread.owner)
    const request = this.db.get('message', task.request)

    if (task.folder !== this.files.folder(owner.id)) {
      throw Error('Working folder changed. Send your request again.')
    }

    // The current request is added to the prompt separately. Keep queued requests and
    // messages cancelled before execution out of the model's conversation history.
    const excludedTaskIds = new Set(
      this.db
        .all('task', thread.id)
        .filter(
          (t) =>
            t.status === 'Queued' ||
            t.root === task.id ||
            (['Cancelled', 'Interrupted'].includes(t.status) && !t.started),
        )
        .map((t) => t.id),
    )

    const history = this.db
      .all('message', thread.id)
      .filter((message) => !excludedTaskIds.has(message.task))

    const db = this.db
    const members = owner.kind === 'group' ? owner.members : [owner.id]

    function assistant(key: string) {
      if (!members.includes(key)) {
        throw Error('Group membership changed. Send your request again.')
      }

      return db.get('profile', key)
    }

    const bots = task.recovery
      ? [assistant(this.db.get('task', task.recovery[0]).bot)]
      : task.recipients.map(assistant)

    if (!bots.length) {
      throw Error('No group member is available.')
    }

    if (task.automatic && !task.recovery) {
      bots[0] = await this.sessions.choose(task, owner, bots[0], request, flow)
      task.bot = bots[0].id
      this.db.put('task', task)
    }

    await waitUntilResumed(flow)

    const run = {
      owner,
      task,
      bot: bots[0],
      history,
      flow,
      ancestry: [],
    }

    let result: string

    if (task.recovery) {
      result = await this.recover(run, task.recovery)
      task.recovery = undefined
    } else if (bots.length > 1) {
      result = (
        await this.delegate(
          run,
          bots.map((bot) => ({
            bot: bot.name,
            request: request.text,
            check: 'Respond to this message.',
            stage: 1,
          })),
          true,
        )
      ).content[0].text
    } else {
      result = (await this.sessions.turn(run)).text
    }

    await waitUntilResumed(flow)

    const children = this.db.all('task', thread.id).filter((t) => t.root === task.id && t.id !== task.id)
    const failed = children.filter((t) => t.status === 'Failed' || t.status === 'Interrupted')
    const cancelled = children.some((t) => t.status === 'Cancelled')

    if (failed.length) {
      this.status(task, 'Failed', failed.length + ' step(s) failed.')

      return
    }

    this.status(task, cancelled ? 'Cancelled' : 'Completed', result.slice(-resultLimit))
  }

  private async recover(work: Work, ids: string[]) {
    const reports: string[] = []

    for (const id of ids) {
      await waitUntilResumed(work.flow)

      const step = this.db.get('task', id)

      if (step.status === 'Completed') {
        continue
      }

      const deps = step.depends?.map((d) => this.db.get('task', d)) ?? []

      if (deps.some((d) => d.status !== 'Completed')) {
        continue
      }

      const bot = this.db.get('profile', step.bot)
      const prior = deps.map((d) => this.db.get('profile', d.bot).name + ': ' + d.result).join('\n')

      if (!work.owner.members.includes(bot.id)) {
        throw Error('A member is no longer in this group.')
      }

      step.bindings = work.task.bindings
      step.started = true
      this.status(step, 'Running')

      try {
        const answer = await this.sessions.turn(
          {
            ...work,
            bot,
            task: step,
            ancestry: [work.task.bot],
          },
          prior,
        )

        this.status(step, 'Completed', answer.text.slice(-resultLimit))
        reports.push(bot.name + ': ' + answer.text)
      } catch (error) {
        this.status(
          step,
          work.flow.stop.signal.aborted || this.db.get('task', id).status === 'Cancelled'
            ? 'Cancelled'
            : 'Failed',
          errorText(error),
        )
      }
    }

    return reports.join('\n')
  }

  private async delegate(work: Work, steps: Step[], broadcast = false) {
    const { flow, owner, task } = work

    if (
      !steps.length ||
      (!broadcast && steps.length + flow.visits > maxDelegations) ||
      work.ancestry.length >= maxDelegationDepth
    ) {
      throw Error('Delegation limit reached. Report progress to the user.')
    }

    const members = owner.members.map((id) => this.db.get('profile', id))

    function createAssignment(step: Step): Assignment {
      const target = members.find((member) => member.name.toLowerCase() === step.bot.toLowerCase())

      if (!target || (!broadcast && target.id === work.bot.id)) {
        throw Error('Choose a different group member by name.')
      }

      const signature = target.id + step.request.trim().toLowerCase().replace(/\s+/g, ' ')

      if (flow.seen.has(signature)) {
        throw Error('Duplicate assignment blocked.')
      }

      flow.seen.add(signature)

      if (!broadcast) {
        flow.visits++
      }

      const child: Task = {
        ...task,
        recovery: undefined,
        recipients: [target.id],
        automatic: false,
        started: false,
        id: uid(),
        parent: task.id,
        from: broadcast ? 'You' : work.bot.name,
        bot: target.id,
        title: step.request,
        check: step.check,
        time: Date.now(),
        status: 'Queued',
      }

      return {
        child,
        bot: target,
        stage: step.stage,
      }
    }

    const jobs = steps.map(createAssignment)

    for (const job of jobs) {
      job.child.depends = jobs.filter((other) => other.stage < job.stage).map((other) => other.child.id)
      this.db.put('task', job.child)
    }

    this.changed()

    const report: string[] = []
    const stages = [...new Set(jobs.map((job) => job.stage))].sort((a, b) => a - b)
    let blocked = false

    for (const stage of stages) {
      const stageJobs = jobs.filter((job) => job.stage === stage)

      // Every assignment in a stage sees the same prior results. A failure blocks later
      // stages while independent assignments in the current stage can still finish.
      const prior = report.join('\n')

      for (let offset = 0; offset < stageJobs.length; offset += maxParallelSteps) {
        const batch = stageJobs.slice(offset, offset + maxParallelSteps)

        await Promise.all(
          batch.map(async (job) => {
            const result = await this.runAssignment(work, job, prior, blocked)

            report.push(result)
          }),
        )
      }

      blocked = stageJobs.some((job) => job.child.status !== 'Completed')
    }

    return output(report.join('\n'))
  }

  private async runAssignment(work: Work, { child, bot }: Assignment, prior: string, blocked: boolean) {
    const cancelled = () =>
      work.signal?.aborted ||
      work.flow.stop.signal.aborted ||
      this.db.get('task', child.id).status === 'Cancelled'

    if (cancelled() || blocked) {
      this.status(child, 'Cancelled', 'Dependency incomplete or stopped.')

      return bot.name + ': Cancelled'
    }

    try {
      await waitUntilResumed(work.flow)

      if (cancelled()) {
        throw Error('Assignment cancelled.')
      }

      child.started = true
      this.status(child, 'Running')

      const message = await this.sessions.turn(
        {
          ...work,
          bot,
          task: child,
          ancestry: [...work.ancestry, work.bot.id],
        },
        prior,
      )

      this.status(child, 'Completed', message.text.slice(-resultLimit))

      return bot.name + ': ' + message.text.slice(-handoffLimit)
    } catch (error) {
      const reason = errorText(error)

      this.status(child, cancelled() ? 'Cancelled' : 'Failed', reason)

      return bot.name + ': ' + child.status + ' ' + reason
    }
  }
}

export { Agents }

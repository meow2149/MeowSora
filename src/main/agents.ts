import { existsSync } from 'node:fs'
import { groupMembers, routeMessage, skillToken } from '../shared/routing'
import type { Event, Request } from '../shared/ipc'
import type { Message, Profile, Task } from '../shared/schema'
import type { Store } from './store'
import { uid } from './store'
import type { Workspace } from './workspace'
import type { CodexAccount } from './codex/account'
import { AgentSessions, errorText, nextTime } from './agent-sessions'
import type { Client } from './agent-sessions'
import type { Step, Work, Flow } from './agent-context'

type Assignment = {
  child: Task
  bot: Profile
  stage: number
}

const maxDelegations = 16
const maxParallelSteps = 8
const handoffLimit = 8000

class Agents {
  active = ''
  private flows = new Map<string, Flow>()
  private pending = new Set<Promise<void>>()
  private sessions: AgentSessions

  constructor(
    private db: Store,
    client: Client,
    private account: Pick<CodexAccount, 'require'>,
    private files: Pick<Workspace, 'folder' | 'track'>,
    private emit: (event: Event) => void,
    private notify: (title: string, body: string) => void,
  ) {
    this.sessions = new AgentSessions(db, client, files, emit, (work, steps) => this.delegate(work, steps))
  }

  private changed() {
    this.emit({ kind: 'change' })
  }

  private status(task: Task, status: Task['status']) {
    task.status = this.sessions.closing && status === 'Cancelled' ? 'Interrupted' : status
    this.db.put('task', task)
    this.changed()
  }

  async send(threadId: string, text: string, reply?: string, fileIds: string[] = []) {
    const folder = this.files.folder(this.db.get('thread', threadId).owner)
    const { id: account, models } = await this.account.require(folder)
    const thread = this.db.get('thread', threadId)
    const owner = this.db.get('profile', thread.owner)
    const quote = reply ? this.db.get('message', reply) : undefined

    if (this.sessions.closing || folder !== this.files.folder(owner.id)) {
      throw Error('Working folder changed. Send your request again.')
    }
    if (this.db.all('session', thread.id).some((session) => session.account !== account)) {
      throw Error(
        'This chat belongs to another account. Start a new chat or sign in to the original account.',
      )
    }
    if (quote && quote.thread !== thread.id) {
      throw Error('Reply must belong to this chat.')
    }
    if (!text.trim() && !fileIds.length) {
      throw Error('Enter a message.')
    }

    const members = groupMembers(owner, this.db.all('profile'))
    const { recipients } = routeMessage(owner, members, text, quote)

    if (!recipients.length) {
      throw Error('Mention a member or reply to their message.')
    }

    const skillName = skillToken(members, text)?.name

    if (skillName && this.db.all('skill').some((s) => s.name === skillName && !s.enabled)) {
      throw Error('Enable this skill in Extensions.')
    }

    const attachments = fileIds.map((id) => {
      const item = this.db.find('attachment', id)

      if (!item || !existsSync(item.path)) {
        throw Error('An attachment is missing. Remove it and attach the file again.')
      }

      return item
    })

    // Freeze model choices for this request and every potential delegate.
    const prefs = this.db.prefs
    const defaultModel = prefs.model || (models.find((model) => model.isDefault) ?? models[0])?.id
    const team = owner.kind === 'group' ? members : [owner]
    const bindings = Object.fromEntries(team.map((bot) => [bot.id, bot.model || defaultModel]))

    for (const bot of recipients) {
      const model = models.find((entry) => entry.id === bindings[bot.id])

      if (!model) {
        throw Error('The selected model is unavailable. Choose another model.')
      }
      if (!model.vision && attachments.some((file) => file.mime.startsWith('image/'))) {
        throw Error('This model cannot receive images. Choose a vision model.')
      }
    }

    const root = uid()
    const time = nextTime(this.db, thread.id)
    const request: Message = {
      id: uid(),
      thread: thread.id,
      name: 'You',
      bot: '',
      time,
      text,
      task: root,
      reply,
      attachments,
    }
    const task: Task = {
      id: root,
      thread: thread.id,
      bot: recipients[0].id,
      root,
      title: (text || 'Attachments').slice(0, 100),
      time,
      status: 'Running',
      request: request.id,
      recipients: recipients.map((bot) => bot.id),
      bindings,
      started: false,
      folder,
    }

    this.db.batch(() => {
      this.db.put('thread', {
        ...thread,
        time,
        title:
          thread.title === 'New chat'
            ? (text.trim() || attachments[0]?.name || 'Chat').slice(0, 60)
            : thread.title,
      })
      this.db.put('message', request)
      this.db.put('task', task)
    })

    const flow: Flow = {
      root: task,
      stop: new AbortController(),
      seen: new Set(),
      members,
      broadcast: recipients.length > 1,
      followUps: [],
      account,
      models,
      thinking: prefs.thinking,
    }

    this.flows.set(root, flow)
    this.emit({ kind: 'message', message: request })
    this.changed()

    const pending = this.runTask({ task, owner, flow, bot: recipients[0] }, recipients).catch(
      (error: unknown) => this.emit({ kind: 'alert', text: errorText(error) }),
    )

    this.pending.add(pending)
    void pending.finally(() => this.pending.delete(pending))

    return root
  }

  control(id: string, op: Request<'control'>['data']['op']) {
    const task = this.db.get('task', id)

    if (op === 'stop') {
      this.flows.get(task.root)?.stop.abort()
    }
  }

  async shutdown() {
    this.sessions.closing = true

    for (const flow of this.flows.values()) {
      flow.stop.abort()
    }

    await Promise.all(this.pending)
  }

  private async runTask(work: Work, recipients: Profile[]) {
    const { task, flow, owner } = work

    try {
      if (recipients.length === 1) {
        await this.sessions.turn(work)
      } else {
        const request = this.db.get('message', task.request)

        await this.delegate(
          work,
          recipients.map((bot) => ({
            bot: bot.name,
            request: request.text,
            check: '',
            stage: 1,
          })),
          true,
        )
      }

      flow.stop.signal.throwIfAborted()

      const failed = this.db
        .all('task', task.thread)
        .some((step) => step.root === task.id && step.id !== task.id && step.status === 'Failed')

      this.status(task, failed ? 'Failed' : 'Completed')
    } catch (error) {
      const reason = errorText(error)
      const cancelled = flow.stop.signal.aborted

      this.status(task, cancelled ? 'Cancelled' : 'Failed')

      if (
        !cancelled &&
        !task.started &&
        !this.db.all('message', task.thread).some((m) => m.bot && m.task === task.id)
      ) {
        this.sessions.save({
          id: uid(),
          thread: task.thread,
          time: nextTime(this.db, task.thread),
          name: work.bot.name,
          bot: task.bot,
          task: task.id,
          text: '',
          error: reason,
        })
      }
    } finally {
      this.flows.delete(task.id)

      const thread = this.db.find('thread', task.thread)

      if (thread) {
        this.db.put('thread', {
          ...thread,
          unread: this.active !== thread.id,
          time: Date.now(),
        })

        if (!this.sessions.closing && this.db.prefs.notify) {
          this.notify(owner.name, task.status)
        }
      }

      this.changed()
    }
  }

  private async delegate(work: Work, steps: Step[], broadcast = false) {
    const { flow, task } = work

    flow.stop.signal.throwIfAborted()

    if (!broadcast && flow.seen.size + steps.length > maxDelegations) {
      throw Error('Delegation limit reached. Report progress to the user.')
    }

    const signatures = new Set<string>()

    function createAssignment(step: Step): Assignment {
      const target = flow.members.find((member) => member.name.toLowerCase() === step.bot.toLowerCase())

      if (!target || (!broadcast && target.id === work.bot.id)) {
        throw Error('Choose a different group member by name.')
      }

      const signature = JSON.stringify([target.id, step.request.trim().toLowerCase().replace(/\s+/g, ' ')])

      if (signatures.has(signature) || flow.seen.has(signature)) {
        throw Error('Duplicate assignment blocked.')
      }

      signatures.add(signature)

      const child: Task = {
        ...task,
        recipients: [target.id],
        started: false,
        id: uid(),
        parent: task.id,
        from: broadcast ? 'You' : work.bot.name,
        bot: target.id,
        title: step.request,
        check: broadcast ? undefined : step.check,
        time: Date.now(),
        status: 'Queued',
      }

      return { child, bot: target, stage: step.stage }
    }

    const jobs = steps.map(createAssignment)

    if (!broadcast) {
      for (const signature of signatures) {
        flow.seen.add(signature)
      }
    }

    for (const job of jobs) {
      this.db.put('task', job.child)
    }

    this.changed()

    const report: string[] = []
    const stages = [...new Set(jobs.map((job) => job.stage))].sort((a, b) => a - b)
    let blocked = false

    for (const stage of stages) {
      const stageJobs = jobs.filter((job) => job.stage === stage)
      const prior = report.join('\n')

      for (let offset = 0; offset < stageJobs.length; offset += maxParallelSteps) {
        const batch = stageJobs.slice(offset, offset + maxParallelSteps)

        report.push(
          ...(await Promise.all(batch.map((job) => this.runAssignment(work, job, prior, blocked)))),
        )
      }

      blocked = stageJobs.some((job) => job.child.status !== 'Completed')
    }

    return report.join('\n')
  }

  private async runAssignment(work: Work, { child, bot }: Assignment, prior: string, blocked: boolean) {
    const signal = work.flow.stop.signal

    if (signal.aborted || blocked) {
      this.status(child, 'Cancelled')

      return bot.name + ': Cancelled'
    }

    try {
      this.status(child, 'Running')

      const message = await this.sessions.turn({ ...work, bot, task: child, prior })

      signal.throwIfAborted()
      this.status(child, 'Completed')

      return bot.name + ': ' + message.text.slice(-handoffLimit)
    } catch (error) {
      const reason = errorText(error)

      this.status(child, signal.aborted ? 'Cancelled' : 'Failed')

      return bot.name + ': ' + child.status + ' ' + reason
    }
  }
}

export { Agents }

import { randomUUID } from 'node:crypto'
import {
  appendFileSync,
  existsSync,
  readFileSync,
  readdirSync,
  realpathSync,
  watch,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

const home = process.env.CODEX_HOME
const data = process.env.MEOWSORA_DATA

if (!data || home !== realpathSync.native(join(data, 'local', 'codex'))) {
  throw Error('The fixture requires the isolated test profile.')
}

const statePath = join(home, 'fixture.json')
const state = existsSync(statePath)
  ? JSON.parse(readFileSync(statePath, 'utf8'))
  : { signedIn: true, servers: {}, disabled: {}, threads: {} }

const account = { type: 'chatgpt', email: 'bot@example.com', planType: 'plus' }
const catalog = [
  {
    model: 'gpt-test',
    displayName: 'GPT Test',
    defaultReasoningEffort: 'medium',
    supportedReasoningEfforts: [{ reasoningEffort: 'medium' }, { reasoningEffort: 'high' }],
    inputModalities: ['text', 'image'],
    isDefault: true,
    hidden: false,
  },
  {
    model: 'gpt-small',
    displayName: 'GPT Small',
    defaultReasoningEffort: 'low',
    supportedReasoningEfforts: [{ reasoningEffort: 'low' }],
    inputModalities: ['text'],
    isDefault: false,
    hidden: false,
  },
]

let sequence = 0
let loginId
let roots = []

function save() {
  writeFileSync(statePath, JSON.stringify(state))
}

function send(message) {
  process.stdout.write(JSON.stringify(message) + '\n')
}

// Tests can hold a turn until a visible intermediate state has been checked.
// Watch first so a release concurrent with the existence check cannot get lost.
function whenReleased(name, action) {
  const gate = join(data, name)
  const watcher = watch(data, check)

  function check() {
    if (existsSync(gate)) {
      watcher.close()
      action()
    }
  }

  check()

  return watcher
}

function skills() {
  const files = []

  for (const root of roots) {
    for (const path of readdirSync(root, { recursive: true, encoding: 'utf8' })) {
      if (path.endsWith('SKILL.md')) {
        const file = join(root, path)
        const text = readFileSync(file, 'utf8')

        files.push({
          name: /^name: (.+)$/m.exec(text)?.[1],
          description: /^description: (.+)$/m.exec(text)?.[1],
          path: file,
          enabled: !state.disabled[file],
        })
      }
    }
  }

  return files
}

function complete(threadId, turn, result) {
  if (turn.status !== 'inProgress') {
    return
  }

  const base = { threadId, turnId: turn.id }

  function item(item) {
    turn.items.push(item)
    send({ method: 'item/completed', params: { ...base, item } })
  }

  if (result.writeNote) {
    const path = join(data, 'local', 'workspace', 'note.md')

    item({
      id: randomUUID(),
      type: 'reasoning',
      summary: ['Checking the target file.'],
      content: [],
    })
    writeFileSync(path, 'Completed file')
    item({
      id: randomUUID(),
      type: 'fileChange',
      changes: [{ path, kind: { type: 'add' }, diff: 'Completed file' }],
      status: 'completed',
    })
    item({
      id: randomUUID(),
      type: 'commandExecution',
      command: process.platform === 'win32' ? 'Get-Content -LiteralPath note.md' : 'cat note.md',
      aggregatedOutput: readFileSync(path, 'utf8'),
      exitCode: 0,
      status: 'completed',
      durationMs: 12,
    })
  }

  if (result.text) {
    const id = randomUUID()

    send({ method: 'item/agentMessage/delta', params: { ...base, itemId: id, delta: result.text } })
    item({ type: 'agentMessage', id, text: result.text, phase: 'final_answer' })
  }

  const usage = {
    inputTokens: 10,
    outputTokens: 4,
    totalTokens: 14,
    cachedInputTokens: 0,
    cacheWriteInputTokens: 0,
    reasoningOutputTokens: 0,
  }

  const count = state.threads[threadId].turns.length
  const total = Object.fromEntries(Object.entries(usage).map(([name, value]) => [name, value * count]))

  send({
    method: 'thread/tokenUsage/updated',
    params: { ...base, tokenUsage: { total, last: usage, modelContextWindow: 8192 } },
  })

  turn.status = result.error ? 'failed' : 'completed'
  turn.error = result.error ? { message: result.error } : null
  send({ method: 'turn/completed', params: { threadId, turn } })

  // The persisted transcript can contain a corrected reply after the last live event.
  if (result.savedText) {
    turn.items.at(-1).text = result.savedText
  }
  save()
}

function userMessage(params) {
  return {
    type: 'userMessage',
    id: randomUUID(),
    clientId: params.clientUserMessageId,
    content: params.input,
  }
}

function request({ id, method, params: p }) {
  function respond(result) {
    send({ id, result })
  }

  switch (method) {
    case 'initialize':
      return respond({ codexHome: home, userAgent: 'codex/0.177.1' })
    case 'account/read':
      return respond({
        account: state.signedIn ? account : null,
        userId: state.signedIn ? 'test' : null,
        workspaceRouting: {
          chatgptAccountId: existsSync(join(data, 'other-workspace')) ? 'team' : 'personal',
        },
      })
    case 'account/login/start': {
      const started = randomUUID()

      loginId = started
      respond({ type: 'chatgpt', loginId, authUrl: 'https://auth.openai.com/authorize' })
      whenReleased('login', () => {
        if (loginId === started) {
          state.signedIn = true
          save()
          send({ method: 'account/login/completed', params: { loginId, success: true } })
        }
      })

      return
    }
    case 'account/login/cancel':
      loginId = undefined

      return respond({ status: 'canceled' })
    case 'account/logout':
      state.signedIn = false
      save()

      return respond({})
    case 'model/list':
      return respond({ data: existsSync(join(data, 'no-models')) ? [] : catalog, nextCursor: null })
    case 'account/rateLimits/read': {
      const file = join(data, 'quota')
      const window = existsSync(file) ? readFileSync(file, 'utf8') : 'available'
      const primary = {
        windowDurationMins: 300,
        usedPercent: window === 'empty' ? 100 : 14,
        resetsAt: Math.floor(Date.now() / 1000) + 600,
      }
      const secondary = { windowDurationMins: 10080, usedPercent: 68, resetsAt: null }

      return respond({
        rateLimits: window === 'unavailable' ? { primary: null, secondary: null } : { primary, secondary },
      })
    }
    case 'skills/extraRoots/set':
      roots = p.extraRoots

      return respond({})
    case 'skills/list':
      return respond({ data: p.cwds.map((cwd) => ({ cwd, skills: skills(), errors: [] })) })
    case 'skills/config/write':
      state.disabled[p.path] = !p.enabled
      save()

      return respond({ effectiveEnabled: p.enabled })
    case 'config/read': {
      const config = { mcp_servers: state.servers }

      return respond({ config, layers: [{ name: { type: 'user' }, version: 'fixture', config }] })
    }
    case 'config/batchWrite':
      for (const edit of p.edits) {
        const key = edit.keyPath.split('.').at(-1)

        if (edit.value) {
          state.servers[key] = edit.value
        } else {
          delete state.servers[key]
        }
      }

      save()

      return respond({ status: 'ok' })
    case 'mcpServerStatus/list':
      return respond({
        data: Object.keys(state.servers).map((name) => ({
          name,
          runtimeStatus: null,
          serverInfo: { name },
          tools: { echo: {} },
          toolsError: null,
          resources: [],
          authStatus: 'unsupported',
        })),
        nextCursor: null,
      })
    case 'thread/start':
    case 'thread/resume': {
      const threadId = p.threadId ?? randomUUID()

      state.threads[threadId] ??= { id: threadId, turns: [], cwd: p.cwd }
      save()

      return respond({
        thread: state.threads[threadId],
        cwd: p.cwd,
        model: p.model || 'gpt-test',
        modelProvider: 'openai',
      })
    }
    case 'thread/delete':
      delete state.threads[p.threadId]
      save()

      return respond({})
    case 'thread/items/list': {
      const data = state.threads[p.threadId].turns.flatMap((turn) =>
        turn.items.map((item) => ({
          turnId: turn.id,
          item,
          startedAtMs: Date.now(),
          completedAtMs: Date.now(),
        })),
      )

      return respond({ data, nextCursor: null })
    }
    case 'thread/read':
      return respond({ thread: state.threads[p.threadId] })
    case 'turn/start': {
      const turn = { id: randomUUID(), items: [userMessage(p)], status: 'inProgress', error: null }
      const file = join(data, 'replies.json')
      const result = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8'))[sequence] : undefined

      state.threads[p.threadId].turns.push(turn)
      sequence++
      appendFileSync(join(data, 'turns.jsonl'), JSON.stringify(p) + '\n')
      respond({ turn })
      send({ method: 'turn/started', params: { threadId: p.threadId, turn } })

      if (result?.wait) {
        whenReleased(result.wait, () => complete(p.threadId, turn, result))

        return
      }

      return complete(p.threadId, turn, result ?? { text: 'Reply ' + sequence })
    }
    case 'turn/steer': {
      const turn = state.threads[p.threadId].turns.at(-1)

      turn.items.push(userMessage(p))
      respond({ turnId: turn.id })

      return complete(p.threadId, turn, { text: 'Updated reply' })
    }
    case 'turn/interrupt': {
      const turn = state.threads[p.threadId].turns.at(-1)

      turn.status = 'interrupted'
      save()
      respond({})

      return send({ method: 'turn/completed', params: { threadId: p.threadId, turn } })
    }
    case 'config/mcpServer/reload':
    case 'thread/unsubscribe':
    case 'thread/archive':
      return respond({})
    default:
      return send({ id, error: { code: -32601, message: 'Unknown method ' + method } })
  }
}

for await (const line of createInterface({ input: process.stdin })) {
  const message = JSON.parse(line)

  if (message.id !== undefined) {
    request(message)
  }
}

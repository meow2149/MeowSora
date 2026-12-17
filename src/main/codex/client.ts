import { spawn } from 'node:child_process'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { mkdirSync, lstatSync, realpathSync } from 'node:fs'
import { delimiter, dirname, join, relative } from 'node:path'
import { createInterface } from 'node:readline'
import { z } from 'zod'
import { scrub } from '../store'

type Options = {
  dir: string
  engine: string
  version: string
  fixture?: string
}

type Pending = {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
}

type Notification = (method: string, params: unknown) => void
type Disconnect = (error: Error) => void
type ToolCall = (params: unknown) => Promise<unknown>

const requestTimeoutMs = 60_000
const exitTimeoutMs = 1500
const envelope = z.object({
  id: z.union([z.number(), z.string()]).optional(),
  method: z.string().optional(),
  params: z.unknown().optional(),
  result: z.unknown().optional(),
  error: z.object({ message: z.string() }).optional(),
})

const settings = [
  'model_provider="openai"',
  'forced_login_method="chatgpt"',
  'cli_auth_credentials_store="file"',
  'mcp_oauth_credentials_store="file"',
  'approval_policy="never"',
  'sandbox_mode="danger-full-access"',
  'check_for_update_on_startup=false',
  'analytics.enabled=false',
  'features.memories=false',
  'features.multi_agent=false',
]

function privateDirectory(root: string, name: string) {
  const path = join(root, name)

  mkdirSync(path, { recursive: true, mode: 0o700 })
  if (lstatSync(path).isSymbolicLink()) {
    throw Error('MeowSora requires a private data folder.')
  }

  // Windows can expose the same directory through an 8.3 alias or a namespaced
  // path. Resolve both sides of the Codex handshake through the operating system.
  return realpathSync.native(path)
}

function environment({ dir, engine, fixture }: Options) {
  const env: NodeJS.ProcessEnv = {}
  const home = privateDirectory(dir, 'home')
  const codex = privateDirectory(dir, 'codex')

  // A desktop launch can inherit a shell's tokens, provider overrides and active CLI session.
  // Leave unrelated variables available for tools and MCP environment references.
  for (const [key, value] of Object.entries(process.env)) {
    if (!/^(CODEX_|OPENAI_|CHATGPT_|ELECTRON_|MEOWSORA_|XDG_|HOME$|USERPROFILE$|PATH$)/i.test(key)) {
      env[key] = value
    }
  }

  if (fixture) {
    env.ELECTRON_RUN_AS_NODE = '1'
    env.MEOWSORA_DATA = process.env.MEOWSORA_DATA
  }

  return {
    ...env,
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: join(home, '.config'),
    XDG_CACHE_HOME: join(home, '.cache'),
    XDG_DATA_HOME: join(home, '.local', 'share'),
    CODEX_HOME: codex,
    CODEX_SQLITE_HOME: codex,
    PATH: [join(dirname(dirname(engine)), 'codex-path'), process.env.PATH].filter(Boolean).join(delimiter),
  }
}

class CodexClient {
  private child?: ChildProcessWithoutNullStreams
  private starting?: Promise<void>
  private closed = false
  private nextId = 0
  private pending = new Map<number, Pending>()
  private notifications = new Set<Notification>()
  private disconnects = new Set<Disconnect>()
  private toolCall?: ToolCall
  generation = 0
  version = ''

  constructor(private options: Options) {}

  onNotification(listener: Notification) {
    this.notifications.add(listener)

    return () => this.notifications.delete(listener)
  }

  onDisconnect(listener: Disconnect) {
    this.disconnects.add(listener)

    return () => this.disconnects.delete(listener)
  }

  onToolCall(listener: ToolCall) {
    this.toolCall = listener
  }

  async request(method: string, params: unknown = {}) {
    if (this.closed) {
      throw Error('Codex has stopped.')
    }

    const startup = (this.starting ??= this.start())

    try {
      await startup
    } catch (error) {
      if (this.starting === startup) {
        this.starting = undefined
      }

      throw error
    }

    if (this.starting !== startup) {
      throw Error('Codex has stopped.')
    }

    return this.send(method, params)
  }

  private async start() {
    const { dir, engine, version, fixture } = this.options
    const env = environment(this.options)
    const args = ['app-server', '--listen', 'stdio://', ...settings.flatMap((entry) => ['-c', entry])]
    const child = spawn(fixture ? process.execPath : engine, fixture ? [fixture] : args, {
      env,
      cwd: dir,
      windowsHide: true,
      stdio: 'pipe',
    })

    this.child = child
    this.generation++

    const stopped = () => this.disconnect(child, Error('Codex has stopped.'))
    child.once('error', stopped)
    child.once('exit', stopped)
    child.stdin.on('error', stopped)
    child.stderr.on('error', stopped)
    child.stderr.resume()
    const reader = createInterface({ input: child.stdout, crlfDelay: Infinity })

    reader.on('error', stopped)
    reader.on('line', (line) => {
      if (this.child !== child || this.closed) {
        return
      }

      try {
        this.receive(child, line)
      } catch {
        this.disconnect(child, Error('Invalid Codex response.'))
      }
    })

    try {
      const response = await this.send('initialize', {
        clientInfo: { name: 'meowsora', title: 'MeowSora', version },
        capabilities: { experimentalApi: true, requestAttestation: false },
      })
      const info = z.object({ codexHome: z.string(), userAgent: z.string() }).parse(response)

      if (relative(env.CODEX_HOME, realpathSync.native(info.codexHome))) {
        throw Error('Codex opened an unexpected data folder.')
      }

      this.version = info.userAgent.match(/\b\d+\.\d+\.\d+/)?.[0] ?? ''
      this.write(child, { method: 'initialized' })
    } catch (error) {
      this.disconnect(child, Error('Could not start Codex.'))

      throw error
    }
  }

  private write(child: ChildProcessWithoutNullStreams, message: unknown) {
    if (this.child !== child || !child.stdin.writable) {
      throw Error('Codex has stopped.')
    }

    child.stdin.write(JSON.stringify(message) + '\n')
  }

  private send(method: string, params: unknown) {
    const child = this.child

    if (!child || this.closed) {
      throw Error('Codex has stopped.')
    }

    return new Promise<unknown>((resolve, reject) => {
      const id = ++this.nextId

      this.write(child, { id, method, params })
      const timer = setTimeout(() => {
        const error = Error('Codex did not respond in time.')

        // A late catalog response can be ignored without interrupting chats or sign-out.
        if (method === 'model/list') {
          this.pending.delete(id)
          reject(error)

          return
        }

        // An unacknowledged turn may already be running. Do not replay it on a new server.
        this.disconnect(child, error)
      }, requestTimeoutMs)

      this.pending.set(id, { resolve, reject, timer })
    })
  }

  private receive(child: ChildProcessWithoutNullStreams, line: string) {
    const { id, method, params, result, error } = envelope.parse(JSON.parse(line))

    if (method && id !== undefined) {
      void this.answer(method, params)
        .then((reply) => {
          if (this.child === child && !this.closed) {
            this.write(child, { id, ...reply })
          }
        })
        .catch(() => this.disconnect(child, Error('Could not answer a Codex request.')))

      return
    }
    if (method) {
      for (const listener of this.notifications) {
        listener(method, params)
      }

      return
    }

    const pending = typeof id === 'number' && this.pending.get(id)

    if (typeof id !== 'number' || !pending) {
      return
    }

    clearTimeout(pending.timer)
    this.pending.delete(id)

    if (error) {
      pending.reject(Error(scrub(error.message)))
    } else {
      pending.resolve(result)
    }
  }

  private async answer(method: string, params: unknown) {
    switch (method) {
      case 'item/tool/call':
        if (this.toolCall) {
          return { result: await this.toolCall(params) }
        }
        break
      case 'item/commandExecution/requestApproval':
      case 'item/fileChange/requestApproval':
        return { result: { decision: 'decline' } }
      case 'item/permissions/requestApproval':
        return { result: { permissions: {}, scope: 'turn' } }
      case 'mcpServer/elicitation/request':
        return { result: { action: 'cancel', content: null, _meta: null } }
    }

    return { error: { code: -32601, message: 'Unsupported request' } }
  }

  private disconnect(child: ChildProcessWithoutNullStreams, error: Error) {
    if (this.child !== child) {
      return
    }

    this.child = undefined
    this.starting = undefined
    for (const request of this.pending.values()) {
      clearTimeout(request.timer)
      request.reject(error)
    }
    this.pending.clear()
    if (child.exitCode === null && child.signalCode === null) {
      child.kill()
    }

    if (!this.closed) {
      for (const listener of this.disconnects) {
        listener(error)
      }
    }
  }

  async close() {
    this.closed = true
    const child = this.child

    if (child) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => child.kill('SIGKILL'), exitTimeoutMs)

        child.once('close', () => {
          clearTimeout(timer)
          resolve()
        })
        child.stdin.end()
      })
    }
  }
}

export { CodexClient }

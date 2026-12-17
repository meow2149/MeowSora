import { lstatSync, mkdirSync, realpathSync } from 'node:fs'
import { mkdtemp, readFile, rename, rm } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import type { Request } from '../shared/ipc'
import type { Skill } from '../shared/schema'
import type { CodexClient } from './codex/client'
import { change, editsFor, publicConfig } from './mcp-config'
import type { Config, Edit } from './mcp-config'
import { stageSkill } from './skills'
import { uid } from './store'
import type { Store } from './store'

type Client = Pick<CodexClient, 'request' | 'onNotification' | 'onDisconnect'>
type Login = { name: string; finish: (success: boolean) => void }

const invalidSkill = 'Invalid SKILL.md. Check its name and description.'
const unavailable = 'The server configuration is unavailable.'
const loginTimeoutSeconds = 180
const skillList = z.object({
  data: z
    .array(
      z.object({
        skills: z.array(
          z.object({
            path: z.string(),
            name: z.string(),
            description: z.string(),
            enabled: z.boolean(),
          }),
        ),
      }),
    )
    .min(1),
})
const layers = z.object({
  layers: z.array(
    z.object({
      name: z.object({ type: z.string(), profile: z.string().nullish() }),
      version: z.string(),
      config: z.object({
        mcp_servers: z.record(z.string(), z.record(z.string(), z.unknown())).optional(),
      }),
    }),
  ),
})
const inventory = z.object({
  data: z.array(
    z.object({
      name: z.string(),
      runtimeStatus: z.string().nullable(),
      serverInfo: z.object({}).nullable(),
      toolsError: z.string().nullish(),
      tools: z.record(z.string(), z.unknown()),
      resources: z.array(z.object({ name: z.string() })),
      authStatus: z.string(),
    }),
  ),
})
const authorization = z.object({
  loginId: z.string().min(1),
  authorizationUrl: z.url({ protocol: /^https?$/ }),
})
const completed = z.object({ name: z.string(), loginId: z.string(), success: z.boolean() })

class Extensions {
  private readonly root: string
  private readonly unsubscribe: () => void
  private readonly disconnect: () => void
  private readonly logins = new Map<string, Login>()
  private pending = Promise.resolve()
  private disposed = false
  private rootsRegistered = false
  private serverConfigs: Record<string, Config> = {}

  constructor(
    private db: Store,
    private client: Client,
    private open: (url: string) => void,
  ) {
    this.root = join(realpathSync.native(db.dir), 'skills')
    mkdirSync(this.root, { recursive: true })
    this.disconnect = client.onDisconnect(() => this.resetRuntime())
    this.unsubscribe = client.onNotification((method, params) => {
      if (method !== 'mcpServer/oauthLogin/completed') {
        return
      }

      const event = completed.safeParse(params)

      if (event.success) {
        const login = this.logins.get(event.data.loginId)

        if (login?.name === event.data.name) {
          login.finish(event.data.success)
        }
      }
    })
  }

  dispose() {
    if (this.disposed) {
      return
    }

    this.disposed = true
    this.unsubscribe()
    this.disconnect()
    this.resetRuntime()
  }

  private resetRuntime() {
    this.rootsRegistered = false
    this.serverConfigs = {}
    this.db.batch(() => this.db.resetServerConnections())

    for (const login of this.logins.values()) {
      login.finish(false)
    }
  }

  // Both catalogs share the engine's config.toml. Keep each read, mutation and
  // cache refresh together. A rejected operation must leave the queue usable.
  private update<T>(run: () => Promise<T>) {
    const result = this.pending.then(run)

    this.pending = result.then(
      () => undefined,
      () => undefined,
    )

    return result
  }

  refresh() {
    return this.update(async () => {
      await this.registerRoot()

      const [skills, layer] = await Promise.all([this.listSkills(), this.config()])

      this.db.batch(() => {
        for (const old of this.db.all('skill')) {
          if (!skills.some((s) => s.id === old.id)) {
            this.db.remove('skill', old.id)
          }
        }

        for (const skill of skills) {
          this.db.put('skill', skill)
        }

        this.cacheServers(layer.servers)
      })
    })
  }

  private async registerRoot() {
    this.checkRoot()

    if (!this.rootsRegistered) {
      await this.client.request('skills/extraRoots/set', { extraRoots: [this.root] })
      this.rootsRegistered = true
    }
  }

  private checkRoot() {
    if (realpathSync.native(this.root) !== this.root) {
      throw Error('Invalid skill path.')
    }
  }

  private skillFile(id: string) {
    this.checkRoot()

    const dir = join(this.root, id)
    const path = join(dir, 'SKILL.md')

    if (!z.uuid().safeParse(id).success || realpathSync.native(path) !== path) {
      throw Error('Invalid skill path.')
    }

    const file = lstatSync(path)

    if (!file.isFile() || file.nlink !== 1) {
      throw Error('Invalid skill path.')
    }

    return path
  }

  async skillText(id: string) {
    this.db.get('skill', id)

    return readFile(this.skillFile(id), 'utf8')
  }

  private async listSkills() {
    const response = await this.client.request('skills/list', {
      cwds: [this.db.workspace],
      forceReload: true,
    })
    const list = skillList.parse(response)
    const result: Skill[] = []

    // Codex also discovers system, project and plugin skills. Only manage folders
    // installed in our own root, even when names match skills from other scopes.
    for (const { path, name, description, enabled } of list.data[0].skills) {
      const dir = dirname(path)
      const id = basename(dir)

      if (dirname(dir) !== this.root || !z.uuid().safeParse(id).success || path !== this.skillFile(id)) {
        continue
      }

      result.push({
        id,
        path: dir,
        name,
        description,
        enabled,
        source: this.db.find('skill', id)?.source ?? dir,
      })
    }

    return result
  }

  async install(source: string, oldId?: string) {
    const id = oldId || uid()
    const staging = await mkdtemp(join(dirname(this.root), '.install-'))
    let keepBackup = false

    try {
      const staged = await stageSkill(source, staging)

      return await this.update(async () => {
        await this.registerRoot()

        const destination = join(this.root, id)
        const backup = join(staging, 'previous')

        if (oldId) {
          this.db.get('skill', oldId)
          await rename(dirname(this.skillFile(oldId)), backup)
          keepBackup = true
        }

        let installed = false

        try {
          await rename(staged, destination)
          installed = true

          // Use the engine's parser so a successful install is usable in chats.
          const skills = await this.listSkills()
          const skill = skills.find((s) => s.id === id)

          if (!skill) {
            throw Error(invalidSkill)
          }
          if (this.db.all('skill').some((s) => s.id !== id && s.name === skill.name)) {
            throw Error('This skill is already installed.')
          }

          this.db.put('skill', { ...skill, source })
          keepBackup = false

          return skill.name
        } catch (error) {
          if (installed) {
            await rename(destination, staged)
          }
          if (oldId) {
            await rename(backup, destination)
            keepBackup = false
          }

          await this.listSkills()

          throw error
        }
      })
    } finally {
      // Preserve the previous copy if the OS blocked the rollback itself.
      if (!keepBackup) {
        await rm(staging, { recursive: true, force: true })
      }
    }
  }

  removeSkill(id: string) {
    return this.update(async () => {
      const skill = this.db.get('skill', id)
      const path = this.skillFile(id)

      await rm(dirname(path), { recursive: true })
      this.db.remove('skill', id)

      if (!skill.enabled) {
        // Returning to the default removes the deleted path from skills.config.
        await this.client.request('skills/config/write', { path, enabled: true })
      }

      await this.listSkills()
    })
  }

  toggleSkill(id: string) {
    return this.update(async () => {
      const skill = this.db.get('skill', id)
      const result = await this.client.request('skills/config/write', {
        path: this.skillFile(id),
        enabled: !skill.enabled,
      })
      const { effectiveEnabled } = z.object({ effectiveEnabled: z.boolean() }).parse(result)

      this.db.put('skill', { ...skill, enabled: effectiveEnabled })
    })
  }

  private async config() {
    const result = await this.client.request('config/read', { includeLayers: true })
    const parsed = layers.safeParse(result)
    const layer =
      parsed.success && parsed.data.layers.find(({ name }) => name.type === 'user' && !name.profile)

    // The merged config can include managed or project servers. Never edit those
    // or copy them into the app's user layer.
    if (!layer) {
      throw Error(unavailable)
    }

    return {
      version: layer.version,
      servers: layer.config.mcp_servers ?? {},
    }
  }

  private cacheServers(servers: Record<string, Config>) {
    for (const server of this.db.all('server')) {
      if (!Object.hasOwn(servers, server.id)) {
        this.db.remove('server', server.id)
      }
    }

    for (const [name, raw] of Object.entries(servers)) {
      // Listing inventory starts stdio servers. Preserve the last explicit
      // connection result only while the engine and server config are unchanged.
      if (isDeepStrictEqual(this.serverConfigs[name], raw)) {
        continue
      }

      this.db.put('server', {
        id: name,
        name,
        enabled: raw.enabled !== false,
        transport: 'command' in raw ? 'stdio' : 'http',
        status: 'Disconnected',
        tools: [],
        resources: [],
      })
    }

    this.serverConfigs = servers
  }

  async serverConfig(id: string) {
    const { servers } = await this.config()

    if (!Object.hasOwn(servers, id)) {
      throw Error(unavailable)
    }

    return JSON.stringify(publicConfig(servers[id]), null, 2)
  }

  private async write(edits: Edit[], expectedVersion: string) {
    const response = await this.client.request('config/batchWrite', { edits, expectedVersion })
    const { status } = z.object({ status: z.enum(['ok', 'okOverridden']) }).parse(response)
    const { servers } = await this.config()

    this.db.batch(() => this.cacheServers(servers))
    await this.client.request('config/mcpServer/reload', {})

    if (status === 'okOverridden') {
      throw Error('Another configuration layer overrides this server.')
    }
  }

  server(data: Request<'server'>['data']) {
    return this.update(async () => {
      const { servers, version } = await this.config()

      await this.write(editsFor(data, servers), version)
    })
  }

  toggleServer(id: string) {
    return this.update(async () => {
      const { servers, version } = await this.config()

      if (!Object.hasOwn(servers, id)) {
        throw Error(unavailable)
      }

      const server = servers[id]

      await this.write([change(id, { ...server, enabled: server.enabled === false })], version)
    })
  }

  deleteServer(id: string) {
    return this.update(async () => {
      const { servers, version } = await this.config()

      if (!Object.hasOwn(servers, id)) {
        throw Error(unavailable)
      }

      await this.write([change(id, null)], version)
    })
  }

  test(id: string) {
    return this.update(async () => {
      const { servers } = await this.config()

      this.db.batch(() => this.cacheServers(servers))

      const server = this.db.get('server', id)

      if (!server.enabled) {
        throw Error('Enable the server before connecting.')
      }

      this.db.put('server', { ...server, status: 'Disconnected', tools: [], resources: [] })

      const response = await this.client.request('mcpServerStatus/list', { serverName: id })

      if (this.disposed || this.serverConfigs !== servers) {
        throw Error(unavailable)
      }

      const item = inventory.parse(response).data.find((entry) => entry.name === id)

      // App-scoped inventory reports a null runtimeStatus. Successful initialization
      // still returns serverInfo, even for a server without any tools.
      if (item?.authStatus === 'notLoggedIn' || item?.runtimeStatus === 'authenticationRequired') {
        throw Error('Sign in to this MCP server first.')
      }
      if (
        !item?.serverInfo ||
        item.toolsError ||
        (item.runtimeStatus && item.runtimeStatus !== 'connected')
      ) {
        throw Error('Could not connect to this MCP server.')
      }

      this.db.put('server', {
        ...server,
        status: 'Connected',
        tools: Object.keys(item.tools),
        resources: item.resources.map((resource) => resource.name),
      })

      return 'Connected to ' + server.name
    })
  }

  async loginServer(id: string) {
    const server = this.db.get('server', id)

    if (!server.enabled || server.transport !== 'http') {
      throw Error('Enable an HTTP server before signing in.')
    }

    const result = await this.client.request('mcpServer/oauth/login', {
      name: id,
      timeoutSecs: loginTimeoutSeconds,
    })
    const parsed = authorization.safeParse(result)

    if (!parsed.success || this.disposed) {
      throw Error('Could not start MCP sign-in.')
    }

    const { loginId, authorizationUrl } = parsed.data
    const url = new URL(authorizationUrl)

    if (url.username || url.password || this.logins.has(loginId)) {
      throw Error('Could not start MCP sign-in.')
    }

    const login = Promise.withResolvers<boolean>()
    const timeout = setTimeout(() => login.resolve(false), loginTimeoutSeconds * 1000)

    this.logins.set(loginId, { name: id, finish: login.resolve })

    try {
      this.open(authorizationUrl)

      if (!(await login.promise)) {
        throw Error('MCP sign-in failed or timed out.')
      }
    } finally {
      clearTimeout(timeout)
      this.logins.delete(loginId)
    }

    await this.test(id)
  }
}

export { Extensions }

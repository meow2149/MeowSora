import { createMcpExtension, loadSkillsFromDir } from '@earendil-works/pi-coding-agent'
import type { McpServerEntry } from '@earendil-works/pi-coding-agent'
import {
  McpClient,
  StdioTransport,
  StreamableHttpTransport,
  validateMcpServerConfig,
} from '@earendil-works/pi-mcp'
import {
  createMcpAuthProvider,
  completeMcpSignIn,
  startMcpSignIn,
  listenForLoopbackSignIn,
  waitForLoopbackSignIn,
} from '@earendil-works/pi-mcp/oauth'
import type { McpOAuthServerStore, McpOAuthState } from '@earendil-works/pi-mcp/oauth'
import { join, resolve, relative, sep } from 'node:path'
import { cp, mkdir, rm, writeFile, stat } from 'node:fs/promises'
import { version } from '../../package.json'
import { uid, scrub } from './store'
import { exec } from './workspace'
import type { Vault } from './providers'
import type { Request } from '../shared/ipc'
import type { Server } from '../shared/schema'

type Config = Record<string, unknown>

function isConfig(value: unknown): value is Config {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function oauthSettings(value?: { authServerMetadataUrl?: string } | boolean) {
  if (typeof value !== 'object') {
    return {}
  }

  return {
    ...value,
    authServerMetadataUrl: value.authServerMetadataUrl ? new URL(value.authServerMetadataUrl) : undefined,
  }
}

// Only project non-credential runtime fields into the renderer. Opaque values
// never make the round trip and are merged back by key in the worker.
function publicConfig(raw: Config) {
  const exposed: Config = {}

  for (const [key, value] of Object.entries(raw)) {
    if (['command', 'cwd', 'type', 'enabled', 'timeout', 'transport'].includes(key)) {
      exposed[key] = value
    } else if (key === 'url' && typeof value === 'string') {
      const url = new URL(value)

      exposed.url =
        url.username || url.password || url.search || url.hash || scrub(value) !== value ? '' : value
    } else if (key === 'args' && Array.isArray(value)) {
      exposed[key] = value.map((arg, i) =>
        typeof arg === 'string' &&
        !/key|token|pass|secret|authorization|bearer|https?:|=/.test(arg.toLowerCase()) &&
        !(i > 0 && value[i - 1].startsWith('-')) &&
        scrub(arg) === arg &&
        /^(?:--?[\w-]+|[./\w@-]+\.(?:mjs|js|ts|py)|@[\w/-]+|[a-z-]+)$/.test(arg)
          ? arg
          : '',
      )
    } else if (value && typeof value === 'object' && !Array.isArray(value)) {
      exposed[key] = Object.fromEntries(Object.keys(value).map((k) => [k, '']))
    } else if (typeof value === 'boolean' || typeof value === 'number') {
      exposed[key] = value
    } else {
      exposed[key] = ''
    }
  }

  return exposed
}

function mergeConfig(old: Config, edit: Config) {
  const mask = publicConfig(old)

  function restore(value: unknown, hidden: unknown, original: unknown): unknown {
    if (value === '' && hidden === '') {
      return original
    }
    if (Array.isArray(value) && Array.isArray(hidden) && Array.isArray(original)) {
      return value.map((v, i) => restore(v, hidden[i], original[i]))
    }

    if (isConfig(value) && isConfig(hidden) && isConfig(original)) {
      return Object.fromEntries(
        Object.entries(value).map(([key, item]) => [key, restore(item, hidden[key], original[key])]),
      )
    }

    return value
  }

  const result = Object.fromEntries(
    Object.entries(edit).map(([key, value]) => [key, restore(value, mask[key], old[key])]),
  )

  if (
    (old.command !== result.command || old.url !== result.url) &&
    JSON.stringify(mask) !== JSON.stringify(old)
  ) {
    throw Error('Use a new server for a different destination when credentials are saved.')
  }

  return result
}

class Extensions {
  constructor(
    private vault: Vault,
    private open: (url: string) => void,
  ) {}

  get db() {
    return this.vault.db
  }

  private clients = new Map<string, McpClient>()
  private refresh = new Map<string, Promise<unknown>>()

  private store(id: string): McpOAuthServerStore {
    return {
      load: () => this.vault.get<McpOAuthState>('oauth:' + id),

      save: (value) => this.vault.set('oauth:' + id, value),

      withRefreshLock: async (fn) => {
        const current = (this.refresh.get(id) ?? Promise.resolve()).catch(() => undefined).then(fn)

        this.refresh.set(id, current)

        try {
          return await current
        } finally {
          if (this.refresh.get(id) === current) {
            this.refresh.delete(id)
          }
        }
      },
    }
  }

  async install(source: string, oldId?: string) {
    const id = uid()
    const root = join(this.db.dir, 'Skills', id)

    await mkdir(root, { recursive: true })

    try {
      if (/^https?:/.test(source)) {
        const url = new URL(source)

        if (url.username || url.password || url.search) {
          throw Error('Use a public URL without credentials.')
        }

        if (url.hostname === 'github.com') {
          const [, owner, repo, mode, branch, ...rest] = url.pathname.split('/')

          if (!owner || !repo || (mode && !['tree', 'blob'].includes(mode))) {
            throw Error('Choose a GitHub skill folder.')
          }

          const folder = resolve(
            root,
            'repo',
            ...(mode === 'blob' ? rest.slice(0, -1) : rest).map(decodeURIComponent),
          )

          if (relative(join(root, 'repo'), folder).startsWith('..')) {
            throw Error('Invalid skill path.')
          }

          await exec(
            'git',
            [
              'clone',
              '--depth=1',
              ...(branch ? ['--branch', branch] : []),
              '--',
              'https://github.com/' + owner + '/' + repo,
              join(root, 'repo'),
            ],
            {
              env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
              timeout: 90000,
            },
          )

          await rm(join(root, 'repo', '.git'), { recursive: true, force: true })

          const found = loadSkillsFromDir({ dir: folder, source: 'local' }).skills

          if (found.length !== 1) {
            throw Error('Use the URL of a single folder containing SKILL.md.')
          }

          await cp(found[0].baseDir, join(root, 'skill'), { recursive: true, verbatimSymlinks: true })
          await rm(join(root, 'repo'), { recursive: true, force: true })
        } else {
          const response = await fetch(url, { signal: AbortSignal.timeout(15000) })

          if (!response.ok) {
            throw Error('Cannot download skill (HTTP ' + response.status + ').')
          }

          await mkdir(join(root, 'skill'))
          await writeFile(join(root, 'skill', 'SKILL.md'), await response.text())
        }
      } else {
        if (!(await stat(source)).isDirectory() || resolve(root).startsWith(resolve(source) + sep)) {
          throw Error('Select a folder containing SKILL.md.')
        }

        await stat(join(source, 'SKILL.md'))
        await cp(source, join(root, 'skill'), {
          recursive: true,
          filter: (p) => !p.endsWith(sep + '.git'),
        })
      }

      const path = join(root, 'skill')
      const skill = loadSkillsFromDir({ dir: path, source: 'local' }).skills[0]

      if (!skill) {
        throw Error('Invalid SKILL.md. Check its name and description.')
      }

      const previous = oldId ? this.db.get('skill', oldId) : undefined

      if (this.db.all('skill').some((s) => s.id !== oldId && s.name === skill.name)) {
        throw Error('This skill is already installed.')
      }

      this.db.put('skill', {
        id: oldId || id,
        path,
        name: skill.name,
        description: skill.description,
        enabled: previous?.enabled ?? true,
        source,
      })

      if (previous) {
        // The new skill is already in use. Cleanup must not roll back its files.
        await rm(previous.path, { recursive: true, force: true }).catch(() => {
          console.warn('Could not remove the replaced skill folder.')
        })
      }

      return skill.name
    } catch (error) {
      await rm(root, { recursive: true, force: true })

      if (
        error instanceof Error &&
        'code' in error &&
        error.code === 'ENOENT' &&
        'path' in error &&
        error.path === 'git'
      ) {
        throw Error('Install Git before adding or updating skills from GitHub repositories.', {
          cause: error,
        })
      }

      throw error
    }
  }

  async removeSkill(id: string) {
    const skill = this.db.get('skill', id)

    if (skill.path.startsWith(join(this.db.dir, 'Skills') + sep)) {
      await rm(skill.path, { recursive: true, force: true })
    }

    this.db.remove('skill', id)
  }

  private storedConfig(id: string) {
    this.db.get('server', id)

    const config = this.vault.get<unknown>('server:' + id)

    if (!isConfig(config)) {
      throw Error('The server configuration is unavailable.')
    }

    return config
  }

  serverConfig(id: string) {
    return JSON.stringify(publicConfig(this.storedConfig(id)), null, 2)
  }

  async server(data: Request<'server'>['data']) {
    const raw: unknown = JSON.parse(data.config)

    if (!isConfig(raw)) {
      throw Error('Enter a valid MCP server configuration.')
    }

    const entries = Object.hasOwn(raw, 'mcpServers') ? raw.mcpServers : { [data.name]: raw }

    if (!isConfig(entries) || !Object.keys(entries).length) {
      throw Error('Enter a valid MCP server configuration.')
    }
    if (data.id && Object.keys(entries).length !== 1) {
      throw Error('Edit one server at a time.')
    }

    // Validate every entry before stopping a server or writing credentials.
    const previous = data.id ? this.storedConfig(data.id) : undefined
    const servers = this.db.all('server')

    const configs = Object.entries(entries).map(([name, edit]) => {
      if (!/^[\w-]+$/.test(name)) {
        throw Error('Use a server name with letters, digits, underscores or hyphens.')
      }
      if (!isConfig(edit)) {
        throw Error('Enter a valid MCP server configuration.')
      }
      if (servers.some((server) => server.name === name && server.id !== data.id)) {
        throw Error('Server name already in use.')
      }

      const config = previous ? mergeConfig(previous, edit) : edit
      const validated = validateMcpServerConfig(name, config)

      if (validated.kind === 'invalid') {
        throw Error(validated.error)
      }

      return {
        name,
        config,
        transport: validated.kind,
      }
    })

    for (const { name, config, transport } of configs) {
      const id = data.id || uid()

      if (data.id) {
        await this.stop(id)
      }
      if (!previous || previous.url !== config.url) {
        this.db.remove('secret', 'oauth:' + id)
      }

      this.vault.set('server:' + id, config)

      this.db.put('server', {
        name,
        id,
        transport,
        enabled: this.db.find('server', id)?.enabled ?? true,
        status: 'Disconnected',
        tools: [],
        resources: [],
      })
    }
  }

  private config(server: Server) {
    const validated = validateMcpServerConfig(server.name, this.vault.get('server:' + server.id))

    if (validated.kind === 'invalid') {
      throw Error(validated.error)
    }

    return validated
  }

  private transport(server: Server, cwd: string) {
    const transport = this.config(server)

    if (transport.kind === 'stdio') {
      return new StdioTransport({
        command: transport.config.command,
        args: transport.config.args,
        cwd: transport.config.cwd || cwd,
        env: transport.config.env,
        inheritEnv: true,
      })
    }

    const { url, headers, oauth } = transport.config

    return new StreamableHttpTransport({
      url,
      headers,
      authProvider: headers?.Authorization
        ? undefined
        : createMcpAuthProvider({
            store: this.store(server.id),
            serverUrl: url,
            settings: () => oauthSettings(oauth),
            clientName: 'MeowSora',
            onChallenge: () => {},
          }),
    })
  }

  async stop(id: string) {
    const client = this.clients.get(id)

    this.clients.delete(id)
    await client?.close()
    this.db.put('server', {
      ...this.db.get('server', id),
      status: 'Disconnected',
    })
  }

  private async connect(server: Server) {
    const { id } = server
    const client = new McpClient({ name: 'MeowSora', version })

    client.onClose(() => {
      if (this.clients.get(id) === client) {
        this.clients.delete(id)
        this.db.put('server', {
          ...this.db.get('server', id),
          status: 'Disconnected',
        })
      }
    })

    try {
      await client.connect(this.transport(server, this.db.workspace))

      const tools = (await client.listTools().catch(() => [])).map((t) => t.name)
      const resources = (await client.listResources().catch(() => [])).map((t) => t.uri)

      this.db.put('server', {
        ...server,
        enabled: true,
        status: 'Connected',
        tools,
        resources,
      })

      this.clients.set(id, client)
    } catch (error) {
      await client.close()

      throw error
    }
  }

  async test(id: string) {
    await this.stop(id)

    const server = this.db.get('server', id)

    try {
      await this.connect(server)
    } catch (error) {
      const transport = this.config(server)

      if (transport.kind !== 'http' || !/authoriz|oauth|401|sign.in/i.test(String(error))) {
        throw Error(scrub(String(error)))
      }

      const opts = {
        store: this.store(id),
        serverUrl: transport.config.url,
        settings: oauthSettings(transport.config.oauth),
      }

      const { callback, redirectUrl } = await listenForLoopbackSignIn(opts)

      try {
        const input = {
          ...opts,
          redirectUrl,
          clientName: 'MeowSora',
        }

        const authorization = await startMcpSignIn(input)

        if (authorization.kind === 'redirect') {
          this.open(String(authorization.authorizationUrl))

          const response = await waitForLoopbackSignIn({
            callback,
            authorization,
            signal: AbortSignal.timeout(180000),
          })

          await completeMcpSignIn({
            ...input,
            response,
            authorization,
          })
        }
      } finally {
        await callback.close()
      }

      await this.connect(server)
    }

    return 'Connected to ' + server.name
  }

  extension(ids: string[]) {
    const list = this.db.all('server').filter((s) => s.enabled && ids.includes(s.id))

    const servers: McpServerEntry[] = list.map((s) => ({
      name: s.name,
      source: 'MeowSora',
      config: {
        ...this.config(s).config,
        enabled: true,
        exposure: 'direct',
      },
    }))

    return createMcpExtension({
      loadConfig: () => ({ servers, errors: [] }),

      createTransport: (entry, cwd) => {
        const server = list.find((server) => server.name === entry.name)

        if (!server) {
          throw Error('The server configuration is unavailable.')
        }

        return this.transport(server, cwd)
      },
      openUrl: this.open,
    })
  }

  async close() {
    await Promise.allSettled([...this.clients.values()].map((c) => c.close()))
  }
}

export { Extensions }

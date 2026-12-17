import { z } from 'zod'
import type { Request } from '../shared/ipc'
import { scrub } from './store'

type Config = Record<string, unknown>
type Edit = { keyPath: string; value: Config | null; mergeStrategy: 'replace' }

const invalid = 'Enter a valid MCP server configuration.'
const useReferences =
  'Use env_vars, env_http_headers or bearer_token_env_var to reference environment variables. Do not include credentials.'
const variable = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/)
const text = z.string().trim().min(1)
const options = {
  enabled: z.boolean().optional(),
  required: z.boolean().optional(),
  startup_timeout_sec: z.number().positive().optional(),
  tool_timeout_sec: z.number().positive().optional(),
  enabled_tools: z.array(text).optional(),
  disabled_tools: z.array(text).optional(),
}
const stdio = z.strictObject({
  ...options,
  command: text,
  args: z.array(z.string()).optional(),
  cwd: text.optional(),
  env_vars: z.array(variable).optional(),
})
const http = z.strictObject({
  ...options,
  url: z.url({ protocol: /^https?$/ }),
  env_http_headers: z.record(z.string().regex(/^[\w-]+$/), variable).optional(),
  bearer_token_env_var: variable.optional(),
  scopes: z.array(text).optional(),
})

function isConfig(value: unknown): value is Config {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasCredentials(value: string) {
  // A stdio argument can contain a database URI, a flag with an embedded URL
  // or a connection string. Apply the HTTP credential policy to those URLs too.
  return (
    /\/\/[^/?#]*@/.test(value) ||
    (value.includes('://') && /[?#]/.test(value)) ||
    /^(?:--user[=\s]|-u)[^:]*:./i.test(value) ||
    /(?:^|[\s?&;=,_-])(?:pwd|pass|passwd|key|access[_-]?key|auth|sig)(?:\s|[:=]|$)/i.test(value) ||
    /(?:api[_-]?key|token|password|secret|authorization|bearer)\b/i.test(value) ||
    scrub(value) !== value
  )
}

function sensitive(input: string, previous = '') {
  // Treat separate user flags and values like --user=alice:password. A username alone is allowed.
  const value = /^(?:--user|-u)$/i.test(previous) ? '--user=' + input : input
  const decoded = value.replace(/%([a-f\d]{2})/gi, (_, hex: string) =>
    String.fromCharCode(Number.parseInt(hex, 16)),
  )

  return hasCredentials(value) || (decoded !== value && hasCredentials(decoded))
}

function validate(edit: Config) {
  const { type, transport, ...config } = edit
  const kind = 'command' in config ? 'stdio' : 'http'
  const allowed = kind === 'stdio' ? ['stdio'] : ['http', 'streamable-http']

  if ([type, transport].some((v) => v !== undefined && !allowed.includes(String(v)))) {
    throw Error(invalid)
  }

  // Codex writes config values to TOML. Only environment variable names can be stored here.
  for (const key of ['env', 'headers', 'http_headers', 'bearer_token']) {
    if (key in config) {
      if (!isConfig(config[key]) || Object.keys(config[key]).length) {
        throw Error(useReferences)
      }

      delete config[key]
    }
  }

  const result = (kind === 'stdio' ? stdio : http).safeParse(config)

  if (!result.success) {
    throw Error(invalid)
  }

  const value = result.data

  if ('url' in value) {
    const url = new URL(value.url)

    if (url.username || url.password || url.search || url.hash || sensitive(value.url)) {
      throw Error(useReferences)
    }
  } else if (
    sensitive(value.command) ||
    sensitive(value.cwd ?? '') ||
    value.args?.some((arg, index, args) => sensitive(arg, args[index - 1]))
  ) {
    throw Error(useReferences)
  }

  return value
}

// The user layer can also contain fields that were added outside the editor. Never
// expose those fields or opaque command arguments to the renderer.
function publicConfig(raw: Config) {
  const result = validate(raw)

  if ('args' in result && result.args) {
    result.args = result.args.map((arg, index, args) => {
      const afterFlag = index > 0 && args[index - 1].startsWith('-')
      const safe = /^(?:--?[\w-]+|[./\w@-]+\.(?:mjs|js|ts|py)|@[\w/-]+|[a-z-]+)$/.test(arg)

      return !afterFlag && safe ? arg : ''
    })
  }

  return result
}

function change(name: string, value: Config | null): Edit {
  if (!/^[\w-]+$/.test(name) || Object.hasOwn(Object.prototype, name) || name === 'prototype') {
    throw Error('Use a server name with letters, digits, underscores or hyphens.')
  }

  return {
    keyPath: 'mcp_servers.' + name,
    value: value === null ? null : validate(value),
    mergeStrategy: 'replace',
  }
}

function editsFor(data: Request<'server'>['data'], existing: Record<string, Config>) {
  let raw: unknown

  try {
    raw = JSON.parse(data.config)
  } catch {
    // A native JSON error can include a credential from the submitted text.
    throw Error(invalid)
  }

  if (!isConfig(raw)) {
    throw Error(invalid)
  }

  const entries = raw.mcpServers ?? raw.mcp_servers ?? { [data.name]: raw }

  if (!isConfig(entries) || !Object.keys(entries).length) {
    throw Error(invalid)
  }
  if (data.id && Object.keys(entries).length !== 1) {
    throw Error('Edit one server at a time.')
  }

  const edits: Edit[] = []
  const old = data.id ? existing[data.id] : undefined

  if (data.id && !old) {
    throw Error('The server configuration is unavailable.')
  }

  for (const [name, entry] of Object.entries(entries)) {
    if (!isConfig(entry)) {
      throw Error(invalid)
    }
    if (name !== data.id && Object.hasOwn(existing, name)) {
      throw Error('Server name already in use.')
    }

    if (old) {
      if (name !== data.id) {
        edits.push(change(data.id, null))
      }

      const visible = publicConfig(old)

      if ('args' in visible && visible.args && Array.isArray(entry.args) && Array.isArray(old.args)) {
        const original: unknown[] = old.args
        const masked = visible.args

        if (masked.includes('') && entry.command !== old.command) {
          throw Error('Use a new server for a different destination when credentials are saved.')
        }

        entry.args = entry.args.map((arg, i) => (arg === '' && masked[i] === '' ? original[i] : arg))
      }

      entry.enabled ??= old.enabled
    }

    edits.push(change(name, entry))
  }

  return edits
}

export { change, editsFor, publicConfig }
export type { Config, Edit }

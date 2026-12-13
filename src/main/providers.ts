import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { join } from 'node:path'
import type { AuthInteraction, Credential, CredentialStore } from '@earendil-works/pi-ai'
import { ModelRuntime, SettingsManager } from '@earendil-works/pi-coding-agent'
import { z } from 'zod'
import type { Login, Connection, Catalog, CodexWindow } from '../shared/schema'
import type { Event } from '../shared/ipc'
import { modelKey, isCodexSubscription } from '../shared/schema'
import type { Store } from './store'
import { scrub } from './store'

const modelList = z.object({
  data: z.array(z.object({ id: z.string().trim().min(1) })).min(1),
})

const signInTimeoutMs = 15 * 60_000
const discoveryTimeoutMs = 12_000

const quotaWindow = z.object({
  used_percent: z.number().min(0).max(100),
  limit_window_seconds: z.number().int().positive().nullish(),
  reset_at: z.number().int().nonnegative().max(8_640_000_000_000).nullish(),
  reset_after_seconds: z.number().int().nonnegative().max(31_622_400).nullish(),
})

function quotaWindows(payload: unknown): CodexWindow[] {
  const limits = z
    .object({
      rate_limit: z.object({
        primary_window: z.unknown().optional(),
        secondary_window: z.unknown().optional(),
      }),
    })
    .safeParse(payload)

  if (!limits.success) {
    return []
  }

  const { primary_window, secondary_window } = limits.data.rate_limit
  const now = Date.now()

  return [primary_window, secondary_window].flatMap((raw) => {
    const parsed = quotaWindow.safeParse(raw)

    if (!parsed.success) {
      return []
    }

    const { used_percent, limit_window_seconds, reset_at, reset_after_seconds } = parsed.data
    let resetsAt: number | undefined

    if (reset_at) {
      resetsAt = reset_at * 1000
    } else if (reset_after_seconds != null) {
      resetsAt = now + reset_after_seconds * 1000
    }

    if (resetsAt !== undefined && resetsAt <= now) {
      return []
    }

    return [
      {
        remaining: 100 - used_percent,
        seconds: limit_window_seconds ?? undefined,
        resetsAt,
      },
    ]
  })
}

class Vault {
  constructor(
    readonly db: Store,
    private key: Buffer,
  ) {}

  set(id: string, value: unknown) {
    const nonce = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', this.key, nonce)

    cipher.setAAD(Buffer.from(id))

    const body = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()])

    this.db.put('secret', Buffer.concat([nonce, cipher.getAuthTag(), body]).toString('base64'), id)
  }

  get<T>(id: string): T | undefined {
    const row = this.db.find('secret', id)

    if (!row) {
      return
    }

    const buf = Buffer.from(row, 'base64')
    const cipher = createDecipheriv('aes-256-gcm', this.key, buf.subarray(0, 12))

    cipher.setAAD(Buffer.from(id))
    cipher.setAuthTag(buf.subarray(12, 28))

    return JSON.parse(Buffer.concat([cipher.update(buf.subarray(28)), cipher.final()]).toString())
  }
}

class Providers {
  private locks = new Map<string, Promise<unknown>>()
  private pending = new Map<string, (val: string | null) => void>()
  private auth = new Map<string, AbortController>()

  constructor(
    readonly vault: Vault,
    readonly emit: (event: Event) => void,
  ) {}

  get db() {
    return this.vault.db
  }

  // Serialize credential changes per connection. Each caller receives its own error,
  // and a failed refresh still allows the next operation to run.
  private async locked<T>(id: string, act: () => Promise<T>) {
    const previous = this.locks.get(id) ?? Promise.resolve()
    const work = previous.catch(() => undefined).then(act)

    this.locks.set(id, work)

    try {
      return await work
    } finally {
      if (this.locks.get(id) === work) {
        this.locks.delete(id)
      }
    }
  }

  private credentials(id: string, provider: string): CredentialStore {
    const read = async (key: string) => (key === provider ? this.vault.get<Credential>(id) : undefined)

    return {
      read,
      list: async () => {
        const credential = await read(provider)

        return credential ? [{ providerId: provider, type: credential.type }] : []
      },

      modify: async (key, fn) =>
        this.locked(id, async () => {
          if (key !== provider) {
            return
          }

          const old = await read(key)
          const next = await fn(old)

          if (next) {
            this.vault.set(id, next)
          }

          return next ?? old
        }),

      delete: async () => this.locked(id, async () => this.db.remove('secret', id)),
    }
  }

  private runtime(id: string, provider: string) {
    return ModelRuntime.create({
      credentials: this.credentials(id, provider),
      modelsPath: null,
      modelsStorePath: join(this.db.dir, 'catalog'),
      refreshOnCreate: false,
    })
  }

  async codexQuota(id: string): Promise<CodexWindow[]> {
    const connection = this.db.find('connection', id)

    if (!connection || !isCodexSubscription(connection)) {
      return []
    }

    try {
      const signal = AbortSignal.timeout(12_000)
      const runtime = await this.runtime(id, connection.provider)
      const auth = await runtime.getAuth(connection.provider, { signal })
      const credential = this.vault.get<Credential>(id)

      if (
        credential?.type !== 'oauth' ||
        !credential.access ||
        auth?.auth.apiKey !== credential.access ||
        typeof credential.accountId !== 'string' ||
        !credential.accountId
      ) {
        return []
      }

      // Only query the first-party Codex endpoint. Never forward credentials on redirects.
      const response = await fetch('https://chatgpt.com/backend-api/wham/usage', {
        headers: {
          Authorization: 'Bearer ' + credential.access,
          'ChatGPT-Account-Id': credential.accountId,
          Accept: 'application/json',
        },
        signal,
        redirect: 'error',
      })

      if (!response.ok) {
        return []
      }

      return quotaWindows(await response.json())
    } catch {
      // This optional indicator must not interrupt a chat or sign-in.
      return []
    }
  }

  async catalog(): Promise<Catalog[]> {
    const runtime = await this.runtime('none', 'none')

    return runtime
      .getProviders()
      .map((p) => ({
        id: p.id,
        name: p.name ?? p.id,
        oauth: !!p.auth?.oauth?.login,
        models: runtime.getModels(p.id).map((m) => m.id),
      }))
      .filter((p) => p.models.length)
  }

  answer(id: string, val: string | null) {
    if (val === null) {
      this.auth.get(id)?.abort()
    }

    this.pending.get(id)?.(val)
  }

  async login(id: string, provider: string) {
    if (this.auth.has(id)) {
      throw Error('A sign-in is already in progress.')
    }

    const controller = new AbortController()

    this.auth.set(id, controller)

    const timeout = setTimeout(() => controller.abort('timeout'), signInTimeoutMs)
    let authorizationUrl: string | undefined

    const interaction: AuthInteraction = {
      signal: controller.signal,
      notify: (event) => {
        let value: Login

        if (event.type === 'auth_url') {
          authorizationUrl = event.url
          value = {
            id,
            url: event.url,
            text: event.instructions || 'Complete sign in in your browser.',
          }
        } else if (event.type === 'device_code') {
          value = {
            id,
            url: event.verificationUri,
            text: 'Enter code ' + event.userCode,
          }
        } else {
          value = { id, text: event.message }
        }

        this.emit({ kind: 'login', value })
      },

      prompt: (prompt) =>
        new Promise((resolve, reject) => {
          function abort() {
            return done(null)
          }

          const done = (v: string | null) => {
            prompt.signal?.removeEventListener('abort', abort)
            controller.signal.removeEventListener('abort', abort)

            if (this.pending.get(id) === done) {
              this.pending.delete(id)
            }

            if (v === null) {
              reject(Error('Sign in cancelled.'))
            } else {
              resolve(v)
            }
          }

          if (prompt.signal?.aborted || controller.signal.aborted) {
            return abort()
          }

          prompt.signal?.addEventListener('abort', abort, { once: true })
          controller.signal.addEventListener('abort', abort, { once: true })
          this.pending.set(id, done)

          this.emit({
            kind: 'login',
            value: {
              id,
              text: prompt.message,
              // Pi asks for a fallback immediately after sending the browser URL.
              url: prompt.type === 'manual_code' ? authorizationUrl : undefined,
              ask: true,
              options: prompt.type === 'select' ? [...prompt.options] : undefined,
            },
          })
        }),
    }

    try {
      const runtime = await this.runtime(id, provider)

      const settings = SettingsManager.create(this.db.dir, join(this.db.dir, 'Pi'), {
        projectTrusted: false,
      })

      await runtime.login(provider, 'oauth', interaction, {
        getDeviceId: () => settings.getOrCreateDeviceId(),
        ...(provider === 'openai' ? { agentName: 'MeowSora' } : {}),
      })
      await settings.flush()
      await runtime.settleCredentialWrites()

      return (await runtime.getAvailable(provider)).map((model) => model.id)
    } catch (error) {
      if (controller.signal.reason === 'timeout') {
        throw Error('Sign-in timed out. Please try again.')
      }
      if (controller.signal.aborted) {
        throw Error('Sign-in cancelled.')
      }
      if (error instanceof Error && error.message.includes('Port 1455 is in use')) {
        throw Error('Another sign-in is using port 1455. Finish or cancel it, then try again.')
      }
      if (error instanceof Error && error.message === 'fetch failed') {
        throw Error('Could not reach the sign-in service. Check your network connection and try again.')
      }

      throw error
    } finally {
      clearTimeout(timeout)
      this.pending.delete(id)
      this.auth.delete(id)
    }
  }

  private validate(connection: Connection, key: string) {
    const saved = this.db.find('connection', connection.id)

    if (
      saved &&
      (saved.provider !== connection.provider ||
        saved.auth !== connection.auth ||
        saved.baseUrl !== connection.baseUrl)
    ) {
      throw Error('Create a separate connection for a different endpoint.')
    }

    if (connection.baseUrl) {
      const url = new URL(connection.baseUrl)

      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search) {
        throw Error('Use an HTTP or HTTPS base URL without embedded credentials.')
      }
    }

    const secret = this.vault.get<Credential>(connection.id)

    if (connection.auth === 'oauth' && secret?.type !== 'oauth') {
      throw Error('Sign in first.')
    }
    if (connection.auth === 'key' && !key && !secret?.key) {
      throw Error('Enter an API key.')
    }
    if (connection.provider === 'custom' && !connection.baseUrl) {
      throw Error('Enter a base URL.')
    }
  }

  connect(connection: Connection, key: string) {
    this.validate(connection, key)

    const models = [...new Set(connection.models.map((x) => x.trim()).filter(Boolean))]

    if (!models.length) {
      throw Error('Choose at least one model.')
    }

    this.db.batch(() => {
      if (key && connection.auth === 'key') {
        this.vault.set(connection.id, { type: 'api_key', key })
      }

      this.db.put('connection', { ...connection, models })

      // Invalidated selections stay bound until the user deliberately chooses another provider.
      if (!this.db.prefs.model) {
        this.db.put(
          'settings',
          {
            ...this.db.prefs,
            model: modelKey(connection.id, models[0]),
          },
          'app',
        )
      }
    })

    return connection.id
  }

  remove(id: string) {
    this.db.batch(() => {
      this.db.remove('connection', id)
      this.db.remove('secret', id)
    })
  }

  async models(connection: Connection, key: string) {
    this.validate(connection, key)

    if (!connection.baseUrl) {
      return (await this.runtime(connection.id, connection.provider))
        .getModels(connection.provider)
        .map((m) => m.id)
    }

    const token = key || this.vault.get<{ key?: string }>(connection.id)?.key

    const response = await fetch(connection.baseUrl.replace(/\/$/, '') + '/models', {
      headers: token ? { Authorization: 'Bearer ' + token } : {},
      redirect: 'error',
      signal: AbortSignal.timeout(discoveryTimeoutMs),
    })

    if (!response.ok) {
      throw Error('Model discovery failed (HTTP ' + response.status + ').')
    }

    const parsed = modelList.safeParse(await response.json())

    if (!parsed.success) {
      throw Error('No models found.')
    }

    return parsed.data.data.map((model) => model.id)
  }

  async resolve(connection: Connection, model: string, key = '') {
    this.validate(connection, key)

    const runtime = await this.runtime(connection.id, connection.provider)
    const token = key || this.vault.get<{ key?: string }>(connection.id)?.key

    if (connection.provider === 'custom') {
      runtime.registerProvider('custom', {
        name: connection.name,
        api: 'openai-completions',
        baseUrl: connection.baseUrl.replace(/\/$/, ''),
        models: [
          {
            id: model,
            name: model,
            input: connection.vision ? ['text', 'image'] : ['text'],
            reasoning: false,
            contextWindow: connection.window,
            maxTokens: Math.min(8192, connection.window / 2),
            cost: {
              input: 0,
              output: 0,
              cacheRead: 0,
              cacheWrite: 0,
            },
          },
        ],
      })
    }

    if (connection.auth !== 'oauth') {
      await runtime.setRuntimeApiKey(connection.provider, token || 'local')
    } else {
      await runtime.refresh({ allowNetwork: false })
    }

    const selected = runtime.getModel(connection.provider, model)

    if (!selected) {
      throw Error('This model is unavailable. Check the model ID or account.')
    }

    return { runtime, model: selected }
  }

  async test(connection: Connection, key: string) {
    if (!connection.models[0]) {
      throw Error('Choose a model to test.')
    }

    const { runtime, model } = await this.resolve(connection, connection.models[0], key)

    const answer = await runtime.completeSimple(
      model,
      {
        messages: [
          {
            role: 'user',
            timestamp: Date.now(),
            content: 'Reply OK.',
          },
        ],
      },
      {
        maxTokens: 32,
        signal: AbortSignal.timeout(30000),
      },
    )

    if (answer.stopReason === 'error' || answer.stopReason === 'aborted') {
      throw Error(scrub(answer.errorMessage || 'Model did not respond.'))
    }

    return 'Connection successful'
  }
}

export { Vault, Providers }

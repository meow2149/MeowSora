import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { CodexState, CodexWindow, Model } from '../../shared/schema'
import type { CodexClient } from './client'

type Client = Pick<CodexClient, 'version' | 'request' | 'onNotification' | 'onDisconnect'>

const signedOut: CodexState = {
  status: 'signedOut',
  accountEpoch: 0,
  email: '',
  plan: '',
  version: '',
  models: [],
  error: '',
}

const accountResponse = z.object({
  userId: z.string().nullish(),
  workspaceRouting: z.object({ chatgptAccountId: z.string() }).nullish(),
  account: z
    .object({
      type: z.literal('chatgpt'),
      email: z.string().nullable(),
      planType: z.string(),
    })
    .nullable(),
})

const configResponse = z.object({
  config: z.object({
    model_provider: z.literal('openai').nullish(),
    model_catalog_json: z.null().optional(),
    openai_base_url: z.null().optional(),
    chatgpt_base_url: z.literal('https://chatgpt.com/backend-api/').nullish(),
    sqlite_home: z.null().optional(),
    experimental_thread_store_endpoint: z.null().optional(),
    model_providers: z.object({ openai: z.never().optional() }).nullish(),
  }),
})

const modelResponse = z.object({
  data: z.array(
    z.object({
      model: z.string().min(1),
      displayName: z.string(),
      defaultReasoningEffort: z.string(),
      supportedReasoningEfforts: z.array(z.object({ reasoningEffort: z.string() })),
      inputModalities: z.array(z.string()),
      isDefault: z.boolean(),
      hidden: z.boolean(),
    }),
  ),
  nextCursor: z.string().nullable(),
})

const loginResponse = z.object({
  type: z.literal('chatgpt'),
  loginId: z.string().min(1),
  authUrl: z.url({ protocol: /^https$/, hostname: /^auth\.openai\.com$/ }),
})
const completed = z.object({ loginId: z.string(), success: z.boolean() })
const limit = z
  .object({
    usedPercent: z.number(),
    windowDurationMins: z.number().nullable(),
    resetsAt: z.number().nullable(),
  })
  .nullable()
const quotaResponse = z.object({
  rateLimits: z.object({ primary: limit, secondary: limit }),
})

async function models(client: Client) {
  const choices = new Map<string, Model>()
  const seen = new Set<string>()
  let cursor: string | null = null

  do {
    const page = modelResponse.parse(
      await client.request('model/list', {
        modelProvider: 'openai',
        includeHidden: false,
        cursor,
      }),
    )

    for (const entry of page.data) {
      if (!entry.hidden) {
        choices.set(entry.model, {
          id: entry.model,
          name: entry.displayName,
          efforts: entry.supportedReasoningEfforts.map((option) => option.reasoningEffort),
          defaultEffort: entry.defaultReasoningEffort,
          isDefault: entry.isDefault,
          vision: entry.inputModalities.includes('image'),
        })
      }
    }

    cursor = page.nextCursor
    if (cursor) {
      if (seen.has(cursor)) {
        throw Error('Could not load OpenAI models.')
      }
      seen.add(cursor)
    }
  } while (cursor)

  if (!choices.size) {
    throw Error('Could not load OpenAI models.')
  }

  return [...choices.values()]
}

class CodexAccount {
  state: CodexState = { ...signedOut, status: 'connecting' }
  private id = ''
  private loginId?: string
  private revision = 0

  constructor(
    private client: Client,
    private open: (url: string) => void,
    private changed: () => void,
  ) {
    client.onDisconnect(() => {
      this.set({ ...signedOut, status: 'error', error: 'Codex has stopped.' })
    })
    client.onNotification((method, params) => {
      if (method === 'account/login/completed') {
        const event = completed.safeParse(params)

        if (event.success && this.loginId === event.data.loginId) {
          this.loginId = undefined
          if (event.data.success) {
            void this.refresh()
          } else {
            this.set({ ...signedOut, error: 'ChatGPT sign-in failed. Try again.' })
          }
        }
      } else if (method === 'account/updated' && this.state.status !== 'signingIn') {
        void this.refresh()
      }
    })
  }

  get identity() {
    return this.id
  }

  // A delayed save or delete must never apply to the next workspace.
  memoryOwner(epoch: number) {
    if (!this.id || this.state.accountEpoch !== epoch) {
      throw Error('The ChatGPT account changed. Please try again.')
    }

    return this.id
  }

  private set(state: CodexState, id = '') {
    // Remount private editors on an account change without exposing a persistent identifier.
    const accountEpoch = this.state.accountEpoch + Number(id !== this.id)

    this.revision++
    this.id = id
    this.state = { ...state, version: this.client.version, accountEpoch }
    if (state.status !== 'signingIn') {
      this.loginId = undefined
    }
    this.changed()
  }

  private async config(cwd?: string) {
    const config = await this.client.request('config/read', { cwd, includeLayers: false })

    if (!configResponse.safeParse(config).success) {
      throw Error('This configuration overrides the OpenAI service or local history.')
    }
  }

  private async read() {
    const { userId, account, workspaceRouting } = accountResponse.parse(
      await this.client.request('account/read', { refreshToken: false }),
    )

    if (!account) {
      return
    }

    const identity = userId || account.email?.trim().toLowerCase()

    if (!identity) {
      throw Error('Cannot identify the ChatGPT account.')
    }

    return {
      // A user can have both personal and managed workspaces under the same login.
      id: createHash('sha256')
        .update(JSON.stringify([identity, workspaceRouting?.chatgptAccountId]))
        .digest('hex'),
      email: account.email ?? '',
      plan: account.planType,
    }
  }

  async refresh() {
    let revision = ++this.revision

    try {
      await this.config()
      const user = await this.read()

      if (revision !== this.revision) {
        return
      }
      if (!user) {
        this.set(signedOut)

        return
      }

      // An unavailable model catalog does not revoke the user's login. Keep
      // account management accessible even if the service returns no models.
      const session: CodexState = {
        ...signedOut,
        status: 'ready',
        email: user.email,
        plan: user.plan,
      }

      if (this.id && this.id !== user.id) {
        // Stop exposing the previous workspace while the new catalog is loading.
        this.set(session, user.id)
        revision = this.revision
      }

      try {
        session.models = await models(this.client)
      } catch {
        session.error = 'Could not load OpenAI models.'
      }

      if (revision === this.revision) {
        this.set(session, user.id)
      }
    } catch {
      if (revision === this.revision) {
        this.set({
          ...signedOut,
          status: 'error',
          error: 'Could not load the ChatGPT account.',
        })
      }
    }
  }

  async require(cwd?: string) {
    if (this.state.status !== 'ready') {
      throw Error('Sign in with ChatGPT to send a message.')
    }

    const expected = this.id

    await this.config(cwd)
    const user = await this.read()

    if (!user || this.id !== user.id || expected !== this.id) {
      await this.refresh()

      throw Error('The ChatGPT account changed. Please try again.')
    }

    if (!this.state.models.length) {
      throw Error('Could not load OpenAI models.')
    }

    return { id: user.id, models: this.state.models }
  }

  async login() {
    if (this.state.status !== 'signedOut') {
      return
    }

    this.set({ ...signedOut, status: 'signingIn' })
    const revision = this.revision

    try {
      await this.config()
      const result = loginResponse.parse(
        await this.client.request('account/login/start', { type: 'chatgpt' }),
      )

      if (this.revision !== revision) {
        await this.client.request('account/login/cancel', { loginId: result.loginId })

        return
      }

      this.loginId = result.loginId
      this.open(result.authUrl)
    } catch {
      if (this.revision === revision) {
        this.set({ ...signedOut, error: 'ChatGPT sign-in failed. Try again.' })
      }
    }
  }

  async cancelLogin() {
    const loginId = this.loginId

    this.set(signedOut)
    if (loginId) {
      const revision = this.revision

      await this.client.request('account/login/cancel', { loginId })
      if (revision === this.revision) {
        await this.refresh()
      }
    }
  }

  async logout() {
    // Block new turns while the engine is removing the active credentials.
    this.set({ ...signedOut, status: 'connecting' })
    try {
      await this.client.request('account/logout')
      this.set(signedOut)
    } catch (error) {
      await this.refresh()

      throw error
    }
  }

  async quota(): Promise<CodexWindow[]> {
    if (this.state.status !== 'ready') {
      return []
    }

    const response = await this.client.request('account/rateLimits/read')
    const { primary, secondary } = quotaResponse.parse(response).rateLimits

    return [primary, secondary].flatMap((window) =>
      window
        ? [
            {
              remaining: Math.max(0, Math.min(100, 100 - window.usedPercent)),
              seconds: window.windowDurationMins ? window.windowDurationMins * 60 : undefined,
              resetsAt: window.resetsAt ? window.resetsAt * 1000 : undefined,
            },
          ]
        : [],
    )
  }
}

export { CodexAccount }

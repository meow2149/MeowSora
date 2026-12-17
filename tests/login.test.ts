import { existsSync, mkdirSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { join, toNamespacedPath } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { CodexAccount } from '../src/main/codex/account'
import { createClient, createStore } from './fixtures'

it('runs the bundled engine outside an inherited Codex profile and cancels official sign-in', async () => {
  const { base } = createStore()
  const other = join(base, 'unrelated')
  const home = join(base, 'codex')

  mkdirSync(other)
  writeFileSync(join(other, 'config.toml'), 'model_provider = "unavailable"')
  vi.stubEnv('CODEX_HOME', other)
  vi.stubEnv('CODEX_SQLITE_HOME', other)
  vi.stubEnv('OPENAI_API_KEY', 'ignored-fixture-key')
  vi.stubEnv('OPENAI_BASE_URL', 'http://127.0.0.1:1')
  onTestFinished(() => {
    vi.unstubAllEnvs()
  })

  // Exercise Windows extended-length paths even when the runner has disabled 8.3 names.
  const client = createClient(toNamespacedPath(base))
  const open = vi.fn()
  const account = new CodexAccount(client, open, () => {})

  await account.refresh()
  expect(account.state.status).toBe('signedOut')
  expect(account.state.version).toMatch(/^\d+\.\d+\.\d+$/)
  expect(await client.request('config/read')).toMatchObject({
    config: {
      model_provider: 'openai',
      openai_base_url: null,
      forced_login_method: 'chatgpt',
      sandbox_mode: 'danger-full-access',
      approval_policy: 'never',
      features: { memories: false },
    },
  })
  await expect(account.require()).rejects.toThrow(/Sign in/)
  await account.login()
  expect(account.state.status).toBe('signingIn')
  expect(open).toHaveBeenCalledWith(expect.stringMatching(/^https:\/\/auth\.openai\.com\//))
  await account.cancelLogin()
  expect(account.state.status).toBe('signedOut')
  expect(existsSync(join(home, 'auth.json'))).toBe(false)
  expect(readdirSync(other)).toEqual(['config.toml'])
})

it('rejects a Codex home redirected to a different profile before launching the engine', async () => {
  const { base } = createStore()
  const other = join(base, 'other-profile')

  mkdirSync(other)
  symlinkSync(other, join(base, 'codex'), 'junction')

  await expect(createClient(base).request('account/read')).rejects.toThrow(/private data folder/)
  expect(readdirSync(other)).toEqual([])
})

function fixture() {
  const open = vi.fn()
  const request = vi.fn<(method: string, params?: unknown) => Promise<unknown>>()
  const listeners = new Set<(method: string, params: unknown) => void>()
  const account = new CodexAccount(
    {
      version: 'test',
      request,
      onNotification(listener) {
        listeners.add(listener)

        return () => listeners.delete(listener)
      },
      onDisconnect: () => () => false,
    },
    open,
    () => {},
  )

  function complete(loginId: string) {
    for (const listener of listeners) {
      listener('account/login/completed', { loginId, success: true })
    }
  }

  return { account, open, request, complete }
}

const user = {
  account: { type: 'chatgpt', planType: 'plus', email: 'sample@example.org' },
  userId: 'test',
}
const model = {
  model: 'sample',
  displayName: 'Sample',
  hidden: false,
  defaultReasoningEffort: 'medium',
  supportedReasoningEfforts: [{ reasoningEffort: 'medium' }],
  inputModalities: ['text', 'image'],
  isDefault: true,
}

it('accepts only the active browser login and loads visible OpenAI models across pages', async () => {
  const { account, request, complete } = fixture()
  const config = { config: { model_provider: 'openai' } }

  request
    .mockResolvedValueOnce(config)
    .mockResolvedValueOnce({ account: null })
    .mockResolvedValueOnce(config)
    .mockResolvedValueOnce({
      type: 'chatgpt',
      loginId: 'active',
      authUrl: 'https://auth.openai.com/authorize',
    })
    .mockResolvedValueOnce(config)
    .mockResolvedValueOnce(user)
    .mockResolvedValueOnce({ data: [{ ...model, model: 'hidden', hidden: true }], nextCursor: 'second' })
    .mockResolvedValueOnce({ data: [model], nextCursor: null })

  await account.refresh()
  await account.login()
  complete('other')
  expect(account.state.status).toBe('signingIn')
  complete('active')
  await vi.waitFor(() => expect(account.state.status).toBe('ready'))
  expect(request).toHaveBeenCalledWith('model/list', {
    modelProvider: 'openai',
    includeHidden: false,
    cursor: 'second',
  })
  expect(account.state.models).toEqual([
    {
      id: 'sample',
      name: 'Sample',
      efforts: ['medium'],
      defaultEffort: 'medium',
      isDefault: true,
      vision: true,
    },
  ])

  request.mockResolvedValueOnce({ config: { model_catalog_json: 'alternate.json' } })
  await expect(account.require('/project')).rejects.toThrow(/overrides/)
  request
    .mockResolvedValueOnce(config)
    .mockResolvedValueOnce({ account: null })
    .mockResolvedValueOnce(config)
    .mockResolvedValueOnce({ account: null })
  await expect(account.require()).rejects.toThrow(/changed/)
  expect(account.state.status).toBe('signedOut')
})

it('blocks API-key accounts and unexpected browser origins without exposing login data', async () => {
  const { account, open, request } = fixture()
  const config = { config: {} }

  request
    .mockResolvedValueOnce(config)
    .mockResolvedValueOnce({ account: { type: 'apiKey' } })
    .mockResolvedValueOnce(config)
    .mockResolvedValueOnce({ account: null })
    .mockResolvedValueOnce(config)
    .mockResolvedValueOnce({
      type: 'chatgpt',
      loginId: 'unknown',
      authUrl: 'https://auth.openai.com.invalid/?code=private',
    })
  await account.refresh()
  expect(account.state.status).toBe('error')
  await account.refresh()
  await account.login()
  expect(open).not.toHaveBeenCalled()
  expect(account.state.status).toBe('signedOut')
  expect(JSON.stringify(account.state)).not.toContain('private')
})

it('blocks a workspace change under the same ChatGPT user before the next turn', async () => {
  const { account, request } = fixture()
  let workspace = 'personal'

  request.mockImplementation(async (method) => {
    switch (method) {
      case 'config/read':
        return { config: {} }
      case 'account/read':
        return { ...user, workspaceRouting: { chatgptAccountId: workspace } }
      case 'model/list':
        return { data: [model], nextCursor: null }
      default:
        throw Error('Unexpected request')
    }
  })
  await account.refresh()
  const first = await account.require()
  const { accountEpoch } = account.state

  expect(account.memoryOwner(accountEpoch)).toBe(first.id)

  workspace = 'team'
  await expect(account.require()).rejects.toThrow(/account changed/)
  expect((await account.require()).id).not.toBe(first.id)
  expect(() => account.memoryOwner(accountEpoch)).toThrow(/account changed/)
})

it('keeps the new login active when the previous cancellation finishes late', async () => {
  const { account, request, complete } = fixture()
  const config = { config: {} }
  const cancel = Promise.withResolvers<unknown>()
  const login = { type: 'chatgpt', authUrl: 'https://auth.openai.com/authorize' }

  request
    .mockResolvedValueOnce(config)
    .mockResolvedValueOnce({ account: null })
    .mockResolvedValueOnce(config)
    .mockResolvedValueOnce({ ...login, loginId: 'first' })
    .mockReturnValueOnce(cancel.promise)
    .mockResolvedValueOnce(config)
    .mockResolvedValueOnce({ ...login, loginId: 'second' })

  await account.refresh()
  await account.login()
  const pending = account.cancelLogin()

  await account.login()
  cancel.resolve({ status: 'canceled' })
  await pending
  complete('first')
  expect(account.state.status).toBe('signingIn')
  request
    .mockResolvedValueOnce(config)
    .mockResolvedValueOnce(user)
    .mockResolvedValueOnce({ data: [model], nextCursor: null })
  complete('second')
  await vi.waitFor(() => expect(account.state.status).toBe('ready'))
})

it.each(['empty', 'failed'])(
  'keeps account management available after an %s model lookup',
  async (catalog) => {
    const { account, request } = fixture()
    let recovered = false

    request.mockImplementation(async (method) => {
      switch (method) {
        case 'config/read':
          return { config: {} }
        case 'account/read':
          return user
        case 'model/list':
          if (!recovered && catalog === 'failed') {
            throw Error('upstream error with private details')
          }

          return { data: recovered ? [model] : [], nextCursor: null }
        default:
          throw Error('Unexpected request')
      }
    })

    await account.refresh()
    const { accountEpoch } = account.state

    expect(account.state).toMatchObject({
      status: 'ready',
      email: user.account.email,
      models: [],
      error: 'Could not load OpenAI models.',
    })
    await expect(account.require()).rejects.toThrow(/load OpenAI models/)
    recovered = true
    await account.refresh()
    expect(account.state).toMatchObject({ accountEpoch, error: '' })
    expect((await account.require()).models[0].id).toBe(model.model)
  },
)

it('keeps the running engine available for sign-out when a model lookup times out', async () => {
  const { base } = createStore()
  const client = createClient(base)
  const disconnected = vi.fn()

  client.onDisconnect(disconnected)
  await client.request('account/read')
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    const lookup = client.request('model/list', { modelProvider: 'openai' })

    // Expire the request before the child process can deliver its response.
    await Promise.resolve()
    vi.runOnlyPendingTimers()
    await expect(lookup).rejects.toThrow(/in time/)
  } finally {
    vi.useRealTimers()
  }

  expect(disconnected).not.toHaveBeenCalled()
  await expect(client.request('account/read')).resolves.toMatchObject({ account: null })
})

import assert from 'node:assert/strict'
import { afterEach, expect, it, vi } from 'vitest'
import { Providers } from '../src/main/providers'
import type { Login } from '../src/shared/schema'
import { createStore } from './fixtures'

afterEach(() => {
  vi.restoreAllMocks()
})

function fixture() {
  const { db: store, vault } = createStore()
  const events: Login[] = []

  function create() {
    return new Providers(vault, (event) => {
      if (event.kind === 'login') {
        events.push(event.value)
      }
    })
  }

  return {
    create,
    store,
    vault,
    events,
  }
}

async function start(providers: Providers, events: Login[], id: string, provider = 'openai') {
  events.length = 0

  const result = providers.login(id, provider)

  async function link() {
    if (provider === 'openai-codex') {
      await vi.waitFor(() => expect(events.at(-1)?.options?.some((o) => o.id === 'browser')).toBe(true))
      providers.answer(id, 'browser')
    }

    const href = await vi.waitUntil(() => {
      const event = events.at(-1)

      return event?.ask && event.url
    })

    const url = new URL(href)

    expect(url.origin).toBe('https://auth.openai.com')

    return { url, result }
  }

  return Promise.race([
    link(),
    result.then(() => {
      throw Error('Missing OAuth prompt')
    }),
  ])
}

it('signs in through the real Pi callback with a simulated token exchange and reuses the installation UUID', async () => {
  const { create, events, store, vault } = fixture()
  const nativeFetch = globalThis.fetch
  let exchangeCount = 0

  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    if (String(input) !== 'https://auth.openai.com/api/accounts/oauth/token') {
      throw Error('Unexpected outbound request')
    }

    const params = new URLSearchParams(String(init?.body))

    expect(params.get('code')).toBe('test-only')
    expect(params.get('client_id')).toBe('test-client')
    expect(params.has('code_verifier')).toBe(true)
    exchangeCount++

    return Response.json({
      scope: 'chatgpt.tokens.use.direct',
      access_token: 'test-access',
      refresh_token: 'test-refresh',
      id_token: 'test-id',
      expires_in: 3600,
    })
  })

  const providers = create()
  const { url, result } = await start(providers, events, 'one')
  const device = url.searchParams.get('ext_agent_host_id')

  expect(device).toMatch(/^urn:uuid:[0-9a-f-]{36}$/)
  expect(url.searchParams.get('agent_name_hint')).toBe('MeowSora')

  const redirect = url.searchParams.get('redirect_uri')
  const state = url.searchParams.get('state')

  assert(redirect, 'Missing OAuth redirect URI')
  assert(state, 'Missing OAuth state')

  const callback = new URL(redirect)

  expect(callback.origin).toBe('http://127.0.0.1:1455')
  callback.search = new URLSearchParams({
    state: 'wrong',
    client_id: 'test-client',
    code: 'test-only',
  }).toString()
  expect((await nativeFetch(callback)).status).toBe(400)
  expect(exchangeCount).toBe(0)
  callback.searchParams.set('state', state)
  expect((await nativeFetch(callback)).status).toBe(200)

  const models = await result

  expect(models.length).toBeGreaterThan(0)
  expect(exchangeCount).toBe(1)
  expect(store.get('secret', 'one')).not.toContain('test-access')
  expect(vault.get<{ type: string }>('one')?.type).toBe('oauth')

  const connection = {
    id: 'one',
    provider: 'openai',
    name: 'OpenAI',
    baseUrl: '',
    auth: 'oauth' as const,
    models: [models[0]],
    window: 32768,
    vision: true,
  }

  providers.connect(connection, '')

  const next = create()

  expect((await next.resolve(connection, models[0])).model.id).toBe(models[0])
  expect(JSON.stringify(store.snapshot())).not.toContain('test-access')

  const retry = await start(next, events, 'two')

  expect(retry.url.searchParams.get('ext_agent_host_id')).toBe(device)
  next.answer('two', null)
  await expect(retry.result).rejects.toThrow('cancelled')
})

it('releases the callback on cancellation and preserves the fallback link for ChatGPT and Codex', async () => {
  const { create, events } = fixture()
  const providers = create()

  for (const provider of ['openai', 'openai-codex', 'openai']) {
    const { result } = await start(providers, events, 'new', provider)

    expect(events.filter((e) => e.url && !e.ask)).toHaveLength(1)
    providers.answer('new', null)
    await expect(result).rejects.toThrow('cancelled')
  }
})

it('reads only valid Codex subscription windows and keeps credentials out of the result', async () => {
  const { create, vault, store } = fixture()
  const providers = create()

  const connection = {
    id: 'codex',
    provider: 'openai-codex',
    name: 'Codex',
    baseUrl: '',
    auth: 'oauth' as const,
    models: ['gpt-5'],
    window: 32768,
    vision: true,
  }

  vault.set('codex', {
    type: 'oauth',
    accountId: 'workspace-id',
    access: 'session-token',
    refresh: 'unused',
    expires: Date.now() + 3600000,
  })

  providers.connect(connection, '')

  const reset = Math.floor(Date.now() / 1000) + 600

  const request = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
    Response.json({
      rate_limit: {
        primary_window: {
          used_percent: 100,
          limit_window_seconds: 18000,
          reset_at: reset,
        },
        secondary_window: {
          used_percent: 12,
          limit_window_seconds: 604800,
          reset_at: reset + 100,
        },
      },
      account_id: 'workspace-id',
      email: 'private@example.test',
    }),
  )

  expect(await providers.codexQuota('codex')).toEqual([
    {
      remaining: 0,
      seconds: 18000,
      resetsAt: reset * 1000,
    },
    {
      remaining: 88,
      seconds: 604800,
      resetsAt: (reset + 100) * 1000,
    },
  ])

  expect(request).toHaveBeenCalledWith(
    'https://chatgpt.com/backend-api/wham/usage',
    expect.objectContaining({
      headers: expect.objectContaining({
        Authorization: 'Bearer session-token',
        'ChatGPT-Account-Id': 'workspace-id',
      }),
      redirect: 'error',
    }),
  )

  request.mockResolvedValueOnce(
    Response.json({
      rate_limit: {
        primary_window: { used_percent: 0 },
        secondary_window: { used_percent: '80' },
      },
    }),
  )

  expect(await providers.codexQuota('codex')).toEqual([{ remaining: 100 }])

  request.mockResolvedValueOnce(
    Response.json({
      rate_limit: {
        primary_window: { used_percent: 110 },
        secondary_window: { used_percent: 50, reset_at: reset - 700 },
      },
    }),
  )

  expect(await providers.codexQuota('codex')).toEqual([])
  request.mockResolvedValueOnce(new Response(null, { status: 401 }))
  expect(await providers.codexQuota('codex')).toEqual([])
  request.mockRejectedValueOnce(new Error('Offline'))
  expect(await providers.codexQuota('codex')).toEqual([])
  request.mockClear()

  for (const change of [
    { provider: 'openai' },
    { auth: 'key' as const },
    { baseUrl: 'https://example.test' },
  ]) {
    store.put('connection', { ...connection, ...change })
    expect(await providers.codexQuota('codex')).toEqual([])
  }

  providers.remove('codex')
  expect(await providers.codexQuota('codex')).toEqual([])
  expect(request).not.toHaveBeenCalled()
})

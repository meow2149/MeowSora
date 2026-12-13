import { test, expect } from './fixtures'

test('OpenAI launches the system browser once, retains manual fallback, and releases the callback for retry', async ({
  desktop,
}) => {
  const { app, page: p } = desktop

  // Intercept the OS handoff. No real browser session or user credentials are needed.
  await app.evaluate(({ shell }) => {
    const state = globalThis as typeof globalThis & { authOrigins: string[] }

    state.authOrigins = []
    shell.openExternal = async (target) => {
      state.authOrigins.push(new URL(target).origin)
    }
  })

  function origins() {
    return app.evaluate(() => (globalThis as typeof globalThis & { authOrigins: string[] }).authOrigins)
  }

  function button(name: string) {
    return p.getByRole('button', { name, exact: true })
  }

  await button('Connect model').click()

  await p
    .getByRole('button', {
      name: 'OpenAI ChatGPT subscription or API key',
      exact: true,
    })
    .click()

  for (let i = 1; i <= 2; i++) {
    await button('Sign in with ChatGPT').click()
    await expect(button('Open browser')).toBeVisible()
    await expect(p.getByLabel('Authorization response')).toBeHidden()
    await p.getByText(/Browser didn’t return/).click()
    await expect(p.getByLabel('Authorization response')).toBeVisible()
    await expect(button('Submit callback')).toBeDisabled()
    expect(await origins()).toEqual(Array(i).fill('https://auth.openai.com'))
    await button('Cancel sign-in').click()
    await expect(button('Sign in with ChatGPT')).toBeEnabled()
  }

  await expect(p.getByText(/requires a device ID|port 1455 is in use/i)).toHaveCount(0)
})

test('the Codex rail indicator distinguishes exhausted limits from unavailable data', async ({
  desktop,
}) => {
  const { app, page: p } = desktop
  const ring = p.getByRole('button', { name: /^Codex quota/ })

  await expect(p.getByRole('button', { name: 'Settings', exact: true })).toBeVisible()
  await expect(ring).toHaveCount(0)

  const initial = await p.evaluate(() => window.meowsora.call('snapshot', null))

  initial.connections.push({
    id: 'subscription',
    provider: 'openai-codex',
    name: 'Codex',
    baseUrl: '',
    models: ['example'],
    auth: 'oauth',
    window: 8192,
    vision: false,
  })

  // Supply only normalized account data in this isolated instance, without real sign-in.
  await app.evaluate(({ ipcMain }, snapshot) => {
    const responses = [
      [
        {
          remaining: 86,
          seconds: 18000,
          resetsAt: Date.now() + 600000,
        },
        { remaining: 32, seconds: 604800 },
      ],
      [{ remaining: 0, seconds: 18000 }],
    ]

    ipcMain.removeHandler('request')

    ipcMain.handle('request', (_event, method) => {
      if (method === 'snapshot') {
        return { value: snapshot }
      }
      if (method === 'codexQuota') {
        return { value: responses.shift() ?? [] }
      }

      return { value: [] }
    })
  }, initial)

  await p.reload()
  await expect(ring).toHaveAccessibleName(/32% left/)
  await expect(ring.locator('circle').last()).toHaveAttribute('stroke-dasharray', '32 100')
  await ring.focus()

  const tip = p.getByRole('tooltip')

  await expect(tip).toContainText('5 hours')
  await expect(tip).toContainText('86% left')
  await expect(tip).toContainText('1 week')
  await expect(tip).toContainText('Resets')
  await ring.click()
  await expect(ring).toHaveAccessibleName(/0% left/)
  await expect(ring.locator('circle')).toHaveCount(1)
  await ring.click()
  await expect(ring).toHaveCount(0)
})

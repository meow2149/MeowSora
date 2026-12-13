import type { UpdateState } from '../src/shared/schema'
import { expect, test } from './fixtures'

test('About shows update progress and keeps restart available after choosing Later', async ({
  desktop,
}) => {
  const { app, page } = desktop

  function button(name: string) {
    return page.getByRole('button', { name, exact: true })
  }

  await button('Settings').click()
  await button('About').click()

  const { status } = await page.evaluate(() => window.meowsora.call('update', 'status'))
  const disabled = page.getByText('Update checks are available in release builds.')

  // A real updater in a signed build can emit its own events.
  if (status !== 'disabled') {
    expect(await app.evaluate(({ app }) => app.isPackaged)).toBe(true)
    await expect(disabled).toHaveCount(0)

    return
  }

  await expect(disabled).toBeVisible()
  await expect(button('Check for updates')).toHaveCount(0)

  function emit(state: UpdateState) {
    return app.evaluate(({ BrowserWindow }, value) => {
      BrowserWindow.getAllWindows()[0].webContents.send('event', { kind: 'update', value })
    }, state)
  }

  await emit({ status: 'failed' })
  await expect(button('Retry')).toBeEnabled()
  await emit({
    status: 'downloading',
    version: '1.2.3',
    percent: 43,
  })
  await expect(page.getByRole('progressbar')).toHaveAttribute('value', '43')
  await emit({ status: 'ready', version: '1.2.3' })
  await expect(button('Restart now')).toBeVisible()
  await button('Later').click()
  await expect(button('Restart now')).toBeHidden()
  await expect(button('Restart and install 1.2.3')).toBeEnabled()
})

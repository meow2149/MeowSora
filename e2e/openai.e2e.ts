import { unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, expect } from './fixtures'

test('ChatGPT sign-in supports cancellation, retry and persisted sessions', async ({ desktop }) => {
  const { page } = desktop

  function button(name: string) {
    return page.getByRole('button', { name, exact: true })
  }

  await button('Settings').click()
  await button('Account & model').click()
  await expect(page.getByText('bot@example.com')).toBeVisible()
  await expect(page.getByRole('button', { name: /Providers|API key/ })).toHaveCount(0)
  await button('Sign out').click()
  await expect(button('Sign in with ChatGPT')).toBeEnabled()
  await expect(page.getByRole('combobox', { name: 'Model' })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await button('Sign in with ChatGPT').click()
  await expect(page.getByRole('status')).toContainText('in your browser')
  await button('Cancel sign-in').click()
  await button('Sign in with ChatGPT').click()
  await expect(button('Cancel sign-in')).toBeVisible()
  desktop.release('login')
  await expect(button('Cancel sign-in')).toHaveCount(0)

  const { page: restarted } = await desktop.restart()

  await restarted.getByRole('button', { name: 'Settings' }).click()
  await restarted.getByRole('button', { name: 'Account & model' }).click()
  await expect(restarted.getByText('bot@example.com')).toBeVisible()
})

test('model defaults and bot overrides offer only supported thinking levels', async ({ desktop }) => {
  const { page } = desktop
  const model = page.getByRole('combobox', { name: 'Model', exact: true })
  const thinking = page.getByRole('combobox', { name: 'Thinking level', exact: true })

  await page.getByRole('button', { name: 'Settings' }).click()
  await page.getByRole('button', { name: 'Account & model' }).click()
  await expect(model).toHaveText('Default · GPT Test')
  await thinking.click()
  await page.getByRole('option', { name: 'high', exact: true }).click()
  await expect(thinking).toHaveText('high')
  await page.getByRole('button', { name: 'Agents', exact: true }).click()
  await page.getByRole('button', { name: 'Chat menu' }).click()
  await page.getByRole('menuitem', { name: 'Bot settings' }).click()
  await expect(thinking).toHaveText('Default · high')
  await model.click()
  await page.getByRole('option', { name: 'GPT Small', exact: true }).click()
  await expect(thinking).toHaveText('Default · low')
  await expect(page.getByRole('listbox')).toHaveCount(0)
  await thinking.click()
  await expect(page.getByRole('option', { name: 'low', exact: true })).toBeVisible()
  await expect(page.getByRole('option', { name: 'high' })).toHaveCount(0)
  await page.getByRole('option', { name: 'low', exact: true }).click()
  await expect(thinking).toHaveText('low')
  await page.getByRole('button', { name: 'Save changes' }).click()
  await page.getByLabel('Message', { exact: true }).fill('Which model?')
  await page.getByRole('button', { name: 'Send' }).click()
  await expect(page.getByRole('log').getByText('Reply 1')).toBeVisible()
  expect(JSON.parse(desktop.turns()[0])).toMatchObject({ model: 'gpt-small', effort: 'low' })
})

test('the Codex rail indicator distinguishes exhausted limits from unavailable data', async ({
  desktop,
}) => {
  const { data, page } = desktop
  const ring = page.getByRole('button', { name: /^Codex quota/ })
  const file = join(data, 'quota')

  await expect(ring).toHaveAccessibleName(/32% left/)
  await expect(ring.locator('circle').last()).toHaveAttribute('stroke-dasharray', '32 100')
  await ring.focus()

  const tip = page.getByRole('tooltip')

  await expect(tip).toContainText('5 hours')
  await expect(tip).toContainText('86% left')
  await expect(tip).toContainText('1 week')
  await expect(tip).toContainText('Resets')
  writeFileSync(file, 'empty')
  await ring.click()
  await expect(ring).toHaveAccessibleName(/0% left/)
  await expect(ring.locator('circle')).toHaveCount(1)
  writeFileSync(file, 'unavailable')
  await ring.click()
  await expect(ring).toHaveCount(0)
})

test('an empty model list leaves refresh and sign-out accessible', async ({ desktop }) => {
  const { page } = desktop
  const refresh = page.getByRole('button', { name: 'Refresh models' })

  await page.getByRole('button', { name: 'Settings' }).click()
  await page.getByRole('button', { name: 'Account & model' }).click()
  await expect(page.getByRole('combobox', { name: 'Model' })).toBeVisible()
  desktop.release('no-models')
  await refresh.click()
  await expect(page.getByRole('alert')).toContainText('Could not load OpenAI models.')
  await expect(page.getByText('bot@example.com')).toBeVisible()
  await expect(refresh).toBeEnabled()
  await expect(page.getByRole('combobox', { name: 'Model' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Sign out' }).click()
  await expect(page.getByRole('button', { name: 'Sign in with ChatGPT' })).toBeEnabled()
})

test('changing ChatGPT workspaces clears the open memory editor without deleting saved memories', async ({
  desktop,
}) => {
  const { page } = desktop
  const editor = page.getByPlaceholder(/What should/)
  const note = page.getByText('Personal workspace note', { exact: true })

  await page.getByRole('button', { name: 'Memory', exact: true }).click()
  await editor.fill('Personal workspace note')
  await page.getByRole('button', { name: 'Add memory' }).click()
  await expect(note).toBeVisible()
  await page.getByRole('button', { name: 'Edit', exact: true }).click()
  await expect(editor).toHaveValue('Personal workspace note')
  desktop.release('other-workspace')
  await page.evaluate(() => window.meowsora.call('refreshCodex', null))
  await expect(note).toHaveCount(0)
  await expect(editor).toHaveValue('')
  unlinkSync(join(desktop.data, 'other-workspace'))
  await page.evaluate(() => window.meowsora.call('refreshCodex', null))
  await expect(note).toBeVisible()
})

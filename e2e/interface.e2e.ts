import { test, expect } from './fixtures'
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

test('keeps the group draft and sidebar state while navigating settings in a narrow window', async ({
  desktop,
}) => {
  const { app, page: p, data } = desktop

  function button(name: string) {
    return p.getByRole('button', { name, exact: true })
  }

  const dialog = p.getByRole('dialog')

  function escape() {
    return p.keyboard.press('Escape')
  }

  await button('Hide sidebar').waitFor()

  const rail = p.getByRole('navigation', { name: 'MeowSora' })

  function destination(name: string) {
    return rail.getByRole('button', { name, exact: true })
  }

  const agents = destination('Agents')

  await expect(agents).toHaveAttribute('aria-current', 'page')
  await expect(button('Create')).toHaveAttribute('data-variant', 'secondary')

  const sora = button('Sora')
  const stamp = sora.locator('time')

  await p.mouse.move(400, 300)
  await expect(stamp).toBeHidden()
  await expect(async () => {
    await sora.hover()
    await expect(stamp).toBeVisible({ timeout: 600 })
  }).toPass({ timeout: 5000 })
  await sora.focus()
  await p.keyboard.press('Tab')
  await expect(button('Sora options')).toBeFocused()
  await p.mouse.move(350, 200)
  await expect(stamp).toBeVisible()
  await p.getByLabel('Message', { exact: true }).focus()
  await expect(stamp).toBeHidden()
  await button('Hide sidebar').click()
  await expect(button('Show sidebar')).toBeVisible()
  await expect(button('Settings')).toBeVisible()
  await expect(button('Settings')).toHaveAccessibleDescription(
    process.platform === 'darwin' ? '⌘,' : 'Ctrl+,',
  )
  await button('Show sidebar').click()
  await button('Create').click()
  await p.getByRole('menuitem', { name: 'New group' }).click()

  const name = p.getByPlaceholder('Group name')

  await expect(name).toBeFocused()
  await name.fill('Studio')
  await button('New bot').click()

  const botName = p.getByPlaceholder('Bot name')

  await expect(botName).toBeFocused()
  await botName.fill('Sora')
  await button('Create bot').click()
  await expect(p.getByText('Choose a unique name.')).toBeVisible()
  await button('Close toast').click()
  await botName.fill('Research')
  await button('Create bot').click()
  await expect(name).toHaveValue('Studio')
  await expect(button('Create group')).toBeEnabled()

  await p.evaluate(async () => {
    const api = window.meowsora
    const bot = (await api.call('snapshot', null)).profiles[0]

    for (let i = 0; i < 28; i++) {
      await api.call('profile', {
        ...bot,
        id: 'member' + i,
        name: 'Member ' + i,
      })
    }
  })

  await button('Next bots').click()

  const search = p.getByLabel('Find bots')

  await search.fill('Member 27')
  await dialog.getByRole('checkbox', { name: 'Member 27' }).click()
  await expect(dialog.locator('[data-slot=group-avatar]>span')).toHaveCount(3)
  await search.clear()
  await button('3 selected').click()
  await expect(dialog.getByRole('checkbox')).toHaveCount(3)
  await button('Create group').click()
  await expect(p.getByPlaceholder('Message Studio…')).toBeVisible()

  const composer = p.locator('main [data-slot=input-group]')
  const input = composer.getByRole('textbox', { name: 'Message' })

  async function height() {
    return (await composer.boundingBox())!.height
  }

  const compact = await height()

  await input.fill('First line')
  await input.press('Shift+Enter')
  await expect(input).toHaveValue('First line\n')
  await expect.poll(height).toBeGreaterThan(compact)
  await input.clear()
  await expect.poll(height).toBe(compact)

  const attachment = join(data, 'outline.md')

  writeFileSync(attachment, 'Outline')
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
  }, attachment)
  await button('Attach files').click()
  await expect(composer.getByText('outline.md', { exact: true })).toBeVisible()
  await composer.getByRole('button', { name: 'Remove', exact: true }).click()
  await expect.poll(height).toBe(compact)
  await expect(p.locator('main header [data-slot=group-avatar]>span')).toHaveCount(3)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(780, 560))
  await button('Details').click()
  await expect(button('Close panel')).toBeVisible()

  const members = p.getByRole('group', { name: 'Group members' }).getByRole('button')

  await expect(members).toHaveCount(3)
  await expect(input).toBeVisible()
  await button('Close panel').click()
  await p.getByLabel('Message', { exact: true }).fill('keep draft')

  const titleBarHeight = (await p.locator('main header').boundingBox())!.height
  const settings = p.getByRole('main', { name: 'Settings' })

  await expect(rail.getByRole('button', { name: /^(Tasks|Skills|MCP|Usage)$/ })).toHaveCount(0)

  for (const name of ['Extensions', 'Memory', 'Settings']) {
    const target = destination(name)
    const title = name === 'Settings' ? 'General' : name

    await target.click()
    await expect(target).toHaveAttribute('aria-current', 'page')

    await expect(
      p.getByRole('heading', {
        level: name === 'Settings' ? 2 : 1,
        name: title,
        exact: true,
      }),
    ).toBeVisible()

    await expect(rail.locator('[aria-current=page]')).toHaveCount(1)

    if (name === 'Memory') {
      await p.getByRole('combobox', { name: 'Scope' }).click()
      await p.keyboard.press('Home')
      await expect(p.locator('[data-slot=select-scroll-down-button]')).toBeVisible()
      await p.keyboard.press('End')
      await expect(p.locator('[data-slot=select-scroll-up-button]')).toBeVisible()
      await expect(p.locator('[data-slot=select-scroll-down-button]')).toBeHidden()
      await escape()
    }
  }

  await agents.click()
  await expect(agents).toHaveAttribute('aria-current', 'page')
  await expect(p.getByPlaceholder('Message Studio…')).toHaveValue('keep draft')
  await button('Settings').click()
  await expect(settings).toBeVisible()
  await expect(rail).toBeVisible()
  await expect(dialog).toHaveCount(0)
  await expect(p.getByLabel('Message', { exact: true })).toBeHidden()
  await expect(settings.getByRole('heading', { name: 'General' })).toBeVisible()
  await expect(settings.locator('header')).toHaveCount(0)
  await expect(settings.getByRole('button', { name: /Close settings|Back to chats/ })).toHaveCount(0)
  expect((await settings.getByRole('navigation').boundingBox())!.y).toBe(titleBarHeight)
  expect((await settings.getByRole('region', { name: 'General' }).boundingBox())!.y).toBe(titleBarHeight)

  const sections = settings.getByRole('searchbox', { name: 'Search sections' })

  await sections.fill('no such section')
  await expect(settings.getByText('No matching sections')).toBeVisible()
  await escape()
  await expect(sections).toHaveValue('')
  await sections.fill('usage')
  await sections.press('Enter')

  const chart = settings.getByRole('slider')

  await expect(chart).toBeVisible()
  expect(await settings.evaluate((n) => n.scrollWidth <= n.clientWidth)).toBe(true)
  await escape()
  await expect(button('Hide sidebar')).toBeVisible()
  await expect(p.getByLabel('Message', { exact: true })).toHaveValue('keep draft')
  await button('Hide sidebar').click()
  await button('Settings').click()
  await agents.click()
  await expect(button('Show sidebar')).toBeVisible()
})

test('previews flat and plush avatars and keeps the selected appearance after restart', async ({
  desktop,
}) => {
  const { page } = desktop

  function button(name: string) {
    return page.getByRole('button', { name, exact: true })
  }

  async function select(name: string, value: string) {
    await page.getByRole('combobox', { name, exact: true }).click()
    await page.getByRole('option', { name: value, exact: true }).click()
  }

  await button('Sora options').click()
  await page.getByRole('menuitem', { name: 'Edit bot' }).click()
  await button('Edit avatar').click()
  await select('Style', 'Flat')
  await button('Droplet').click()
  await button('#9857ed').click()
  await select('Expression', 'Happy')

  const preview = button('Customize avatar')
  const texture = 'image[href^="data:image/webp"]'

  await expect(preview.locator('svg')).toBeVisible()
  await expect(preview.locator('image')).toHaveCount(0)
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await select('Style', 'Plush')

  const body = preview.locator(texture)
  const candidate = button('Droplet').locator(texture)

  await expect(body).toBeVisible()
  const purple = await body.getAttribute('href')

  async function showsPurple() {
    const images = await Promise.all([body.getAttribute('href'), candidate.getAttribute('href')])

    return images.every((image) => image === purple)
  }

  await expect.poll(showsPurple).toBe(true)
  await button('#f35151').click()
  await expect.poll(async () => (await body.getAttribute('href')) !== purple).toBe(true)

  // Returning to a cached color should not wait for a flip animation to finish.
  await button('#9857ed').click()
  await expect.poll(showsPurple, { timeout: 500, intervals: [16, 32, 60] }).toBe(true)
  await button('Save changes').click()
  await expect(page.getByRole('dialog')).toHaveCount(0)

  const { page: restarted } = await desktop.restart()
  const sora = restarted.getByRole('button', { name: 'Sora', exact: true })

  await expect(sora.locator(texture)).toBeVisible()

  const avatar = await restarted.evaluate(
    async () => (await window.meowsora.call('snapshot', null)).profiles[0].avatar,
  )

  expect(avatar).toMatchObject({
    shape: 'droplet',
    color: '#9857ed',
    face: 'happy',
    flat: false,
  })
})

test('applies appearance changes immediately', async ({ desktop }) => {
  const { page: p } = desktop

  function button(name: string) {
    return p.getByRole('button', { name, exact: true })
  }

  const settings = p.getByRole('main', { name: 'Settings' })

  await button('Settings').click()

  function option(name: string) {
    return p.getByRole('option', { name, exact: true })
  }

  const toggle = settings.getByRole('switch').first()

  await toggle.click()
  await expect(toggle).not.toBeChecked()

  const appearance = settings.getByRole('combobox', { name: 'Appearance' })

  for (const theme of ['Light', 'Dark']) {
    await appearance.click()
    await option(theme).click()
    await expect(p.locator('html')).toHaveCSS('color-scheme', theme.toLowerCase())
  }
})

test('enabled skills and MCP servers are shared across bots through Extensions', async ({ desktop }) => {
  const { page, data } = desktop
  const folder = join(data, 'sample')
  const search = page.getByRole('searchbox', { name: 'Search extensions' })

  function button(name: string) {
    return page.getByRole('button', { name, exact: true })
  }

  mkdirSync(folder)
  writeFileSync(
    join(folder, 'SKILL.md'),
    '---\nname: sample\ndescription: Sample instructions\n---\n# Sample',
  )

  await button('Extensions').click()
  await page.getByPlaceholder('GitHub folder, SKILL.md URL or local folder').fill(folder)
  await button('Install').click()
  const toggle = page.getByRole('switch', { name: 'Enable sample' })

  await expect(toggle).toBeChecked()
  await expect(button('Assign to bots')).toHaveCount(0)
  await search.fill('unrelated')
  await expect(page.getByText('No matching extensions')).toBeVisible()
  await search.clear()
  await toggle.click()
  await expect(toggle).not.toBeChecked()
  await button('Agents').click()

  const input = page.getByLabel('Message', { exact: true })
  const suggestion = page.getByRole('option', { name: '/sample' })

  await input.fill('/sam')
  await expect(suggestion).toHaveCount(0)
  await button('Extensions').click()
  await toggle.click()
  await expect(toggle).toBeChecked()
  await button('MCP').click()
  await page.getByPlaceholder('Required for a single server').fill('demo')
  await page.getByPlaceholder(/Paste a command/).fill(JSON.stringify({ command: 'echo', args: ['sample'] }))
  await button('Save').click()
  await expect(page.getByRole('switch', { name: 'Enable demo' })).toBeChecked()
  await button('Refresh').click()
  await button('Connect').click()
  await expect(page.getByText('1 tools, 0 resources')).toBeVisible()
  await button('Refresh').click()
  await expect(page.getByText('1 tools, 0 resources')).toBeVisible()
  await button('Agents').click()
  await expect(suggestion).toBeVisible()
  await input.fill('Review /sam')
  await expect(suggestion).toHaveCount(0)
  await input.clear()
  await button('Create').click()
  await page.getByRole('menuitem', { name: 'New bot' }).click()
  await page.getByPlaceholder('Bot name').fill('Tester')
  await button('Create bot').click()
  await page.getByPlaceholder('Message Tester…').fill('/sam')
  await suggestion.click()
  await button('Send').click()
  await expect(page.getByRole('log').getByText('Reply 1')).toBeVisible()
  expect(JSON.parse(desktop.turns()[0]).input).toContainEqual(
    expect.objectContaining({ type: 'skill', name: 'sample' }),
  )

  await button('Create').click()
  await page.getByRole('menuitem', { name: 'New group' }).click()
  await page.getByPlaceholder('Group name').fill('Review')
  await page.getByRole('dialog').getByText('Tester', { exact: true }).click()
  await button('Create group').click()
  await page.getByPlaceholder('Message Review…').fill('@Tester /sam')
  await suggestion.click()
  await expect(input).toHaveValue('@Tester /sample ')
  await button('Send').click()
  await expect(page.getByRole('log').getByText('Reply 2')).toBeVisible()
  expect(JSON.parse(desktop.turns()[1]).input).toContainEqual(
    expect.objectContaining({ type: 'skill', name: 'sample' }),
  )
})

test('previews a chat archive and imports only after confirmation', async ({ desktop }) => {
  const { app, page: p, data } = desktop

  function button(name: string) {
    return p.getByRole('button', { name, exact: true })
  }

  const settings = p.getByRole('main', { name: 'Settings' })

  await button('Settings').click()
  await settings.getByRole('button', { name: 'Data', exact: true }).click()

  const path = join(data, 'data.json')

  await app.evaluate(({ dialog }, path) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: path })
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
  }, path)
  await button('Export chat data').click()
  await expect(p.getByText('Export complete')).toBeVisible()

  const exported = JSON.parse(readFileSync(path, 'utf8'))

  expect(exported).not.toHaveProperty('tasks')

  exported.memories.push({
    scope: 'Global',
    id: 'review',
    target: '',
    text: 'Review text',
    time: 1,
    source: 'Manual',
  })

  writeFileSync(path, JSON.stringify(exported))
  await button('Import chat data').click()
  await expect(p.getByRole('heading', { name: 'Review import' })).toBeVisible()
  expect(
    await p.evaluate(async () => (await window.meowsora.call('snapshot', null)).memories),
  ).toHaveLength(0)
  await button('Import selected file').click()
  await expect
    .poll(() => p.evaluate(async () => (await window.meowsora.call('snapshot', null)).memories.length))
    .toBe(1)
  await p.keyboard.press('Escape')
})

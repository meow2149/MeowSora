import { test, expect } from './fixtures'
import type { ElectronApplication, Locator, Page } from '@playwright/test'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { serveModel } from '../tests/local-api'

async function connectLocalModel(page: Page, baseUrl: string) {
  await page.getByRole('button', { name: 'Connect model', exact: true }).click()
  await page.getByRole('button', { name: 'OpenAI-compatible API', exact: true }).click()
  await page.getByLabel('Base URL', { exact: true }).fill(baseUrl)
  await page.getByLabel('Authentication', { exact: true }).click()
  await page.getByRole('option', { name: 'No authentication' }).click()
  await page.getByLabel('Model ID', { exact: true }).fill('local')
  await expect(page.getByRole('button', { name: 'Test connection' })).toBeEnabled()
  await page.getByRole('button', { name: 'Save connection', exact: true }).click()
  await expect(page.getByText('Add provider', { exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
}

test('sending a follow-up keeps the previous exchange in view when the chat fits', async ({ desktop }) => {
  const { page } = desktop
  const server = await serveModel((request) => `Reply ${request}`)

  try {
    await connectLocalModel(page, server.baseUrl)

    const message = page.getByLabel('Message', { exact: true })
    const log = page.getByRole('log')

    await message.fill('First question')
    await message.press('Enter')
    await expect(log.getByText('Reply 1')).toBeInViewport()

    await message.fill('Follow-up question')
    await message.press('Enter')
    await expect(log.getByText('Reply 2')).toBeInViewport()
    await expect(log.getByText('First question')).toBeInViewport()
  } finally {
    server.close()
  }
})

test('sending resumes following replies until the reader scrolls away again', async ({ desktop }) => {
  const { page } = desktop
  const reply = Promise.withResolvers<string>()
  const details = 'More details.\n\n'.repeat(60)
  const server = await serveModel((request) =>
    request === 2 ? reply.promise : details + `Answer ${request}`,
  )

  try {
    await connectLocalModel(page, server.baseUrl)

    const message = page.getByLabel('Message', { exact: true })
    const log = page.getByRole('log')
    const viewport = page.getByRole('region', { name: 'Messages' })

    await message.fill('First question')
    await message.press('Enter')
    await expect(log.getByText('Answer 1')).toBeInViewport()

    await viewport.press('Home')
    await expect(log.getByText('First question')).toBeInViewport()
    await message.fill('Follow-up question')
    await message.press('Enter')
    await expect(log.getByText('Follow-up question')).toBeInViewport()

    await viewport.press('Home')
    await expect(log.getByText('First question')).toBeInViewport()
    reply.resolve('Answer 2')
    await expect(log.getByText('Answer 2')).toBeAttached()
    await expect(log.getByText('First question')).toBeInViewport()

    await message.fill('Latest question')
    await message.press('Enter')
    await expect(log.getByText('Answer 3')).toBeInViewport()
  } finally {
    reply.resolve('')
    server.close()
  }
})

test('a failed request shows its error without a manual retry in chat or Tasks', async ({ desktop }) => {
  const { page } = desktop
  const server = await serveModel(() => '')

  try {
    await connectLocalModel(page, server.baseUrl)

    const message = page.getByLabel('Message', { exact: true })
    const log = page.getByRole('log')

    await message.fill('Check the project')
    await message.press('Enter')
    await expect(log.getByText('The model returned no content.')).toBeVisible()
    await expect(log.getByRole('button', { name: /retry/i })).toHaveCount(0)
    await page.getByRole('button', { name: 'Tasks', exact: true }).click()

    const tasks = page.getByRole('main', { name: 'Settings' })

    await expect(tasks.getByText('Failed', { exact: true })).toBeVisible()
    await expect(tasks.getByRole('button', { name: /retry/i })).toHaveCount(0)
  } finally {
    server.close()
  }
})

// Keep the previous clipboard in the main process and never print its contents on failure.
function saveClipboard(app: ElectronApplication) {
  return app.evaluateHandle(async ({ clipboard, ClipboardItem }) => {
    const saved: Electron.ClipboardItem[] = []

    for (const item of await clipboard.read()) {
      const formats: Record<string, Blob | Electron.ClipboardBookmark> = {}

      for (const type of item.types) {
        formats[type] = await item.getType(type)
      }

      saved.push(new ClipboardItem(formats))
    }

    return async function restore(samples: string[]) {
      if (!samples.includes((await clipboard.readText()).replaceAll('\r\n', '\n'))) {
        return
      }

      if (saved.length) {
        await clipboard.write(saved)
      } else {
        clipboard.clear()
      }
    }
  })
}

test('copy buttons write the selected message or code without granting clipboard reads', async ({
  desktop,
}) => {
  const { app, page } = desktop
  const question = 'Show a greeting'
  const code = 'const greeting = "你好"\nconsole.log(greeting)\n'
  const answer = 'Here is the **example**.\n\n~~~js\n' + code + '~~~'
  const server = await serveModel(() => answer)

  try {
    await connectLocalModel(page, server.baseUrl)

    const message = page.getByLabel('Message', { exact: true })
    const log = page.getByRole('log')
    const copy = { name: 'Copy', exact: true }

    await message.fill(question)
    await message.press('Enter')
    await expect(log.locator('[data-slot=message-footer]')).toHaveCount(2)

    async function checkCopy(scope: Locator, expected: string) {
      await scope.getByRole('button', copy).click()

      const confirmation = scope.getByRole('button', { name: 'Copied', exact: true })

      await expect(confirmation.locator('svg.lucide-check')).toBeVisible()
      await expect(page.locator('[data-sonner-toast]').filter({ hasText: 'Copied' })).toHaveCount(0)

      const matches = await app.evaluate(async ({ clipboard }, text) => {
        return (await clipboard.readText()).replaceAll('\r\n', '\n') === text
      }, expected)

      expect(matches).toBe(true)
    }

    const restore = await saveClipboard(app)

    try {
      const user = log.locator('[data-slot=message][data-align=end]')
      const bot = log.locator('[data-slot=message][data-align=start]')
      const footer = bot.locator('[data-slot=message-footer]')
      const block = bot.locator('[data-slot=code-block]')

      await checkCopy(user, question)
      await checkCopy(footer, answer)
      await checkCopy(block, code)
      await expect(page.evaluate(() => navigator.clipboard.readText())).rejects.toThrow(/NotAllowedError/)
      await expect(user.getByRole('button', copy)).toBeVisible()
      await expect(footer.getByRole('button', copy)).toBeVisible()
      await expect(block.getByRole('button', copy)).toBeVisible()
    } finally {
      await restore.evaluate((reset, samples) => reset(samples), [question, answer, code])
      await restore.dispose()
    }
  } finally {
    server.close()
  }
})

test('a mixed reply groups prose and gives wide tables and code separate scrollable bubbles', async ({
  desktop,
}) => {
  const { page } = desktop
  const path = 'folder/'.repeat(40)
  const columns = Array.from({ length: 12 }, (_, i) => 'Example column ' + i)
  const table = [columns, columns.map(() => '---'), columns].map((row) => row.join(' | ')).join('\n')
  const answer = [
    'Here are the results.',
    'The `path` column is long.',
    table,
    'Full path below.',
    '~~~text\n' + path + '\n~~~',
    '~~~text\n~~~',
    'Done.',
  ].join('\n\n')
  const server = await serveModel(() => answer)

  try {
    await connectLocalModel(page, server.baseUrl)

    const message = page.getByLabel('Message', { exact: true })
    const log = page.getByRole('log')

    await message.fill('Show the table and path')
    await message.press('Enter')

    const reply = log.locator('[data-slot=message][data-align=start]')
    const bubbles = reply.locator('[data-slot=bubble]')

    await expect(bubbles).toHaveCount(6)
    await expect(bubbles.first()).toContainText('Here are the results.')
    await expect(bubbles.first().locator('code')).toHaveText('path')
    await expect(bubbles.nth(1).getByRole('table')).toBeVisible()
    await expect(bubbles.nth(2)).toHaveText('Full path below.')
    await expect(bubbles.nth(4).locator('pre')).toHaveText('')
    await expect(bubbles.last()).toHaveText('Done.')
    await expect(reply.locator('[data-slot=message-footer]')).toHaveCount(1)
    await expect(reply.getByRole('button', { name: 'Reply', exact: true })).toHaveCount(1)

    const pathBubble = bubbles.nth(3)
    const code = pathBubble.locator('pre')

    await expect(code).toHaveText(path)

    function edges(element: Element) {
      const { left, right } = element.getBoundingClientRect()

      return { left, right }
    }

    const composer = page.locator('main [data-slot=input-group]')

    expect(await log.evaluate(edges)).toEqual(await composer.evaluate(edges))

    function overflows(element: Element) {
      return element.scrollWidth > element.clientWidth
    }

    expect(await log.evaluate(overflows)).toBe(false)
    expect(await code.evaluate(overflows)).toBe(true)
    await pathBubble.getByRole('button', { name: 'Wrap lines' }).click()
    await expect.poll(() => code.evaluate(overflows)).toBe(false)
  } finally {
    server.close()
  }
})

test('private and group chat, mentions, usage and file restoration after restart', async ({ desktop }) => {
  const { page: p, data } = desktop
  const requests: string[] = []
  const privateReply = Promise.withResolvers<void>()
  const groupReply = Promise.withResolvers<void>()
  const windows = process.platform === 'win32'
  const command = windows ? 'Get-Content -LiteralPath note.md' : 'cat note.md'

  const server = await serveModel(async (n, input) => {
    requests.push(input)

    if (n === 1) {
      await privateReply.promise

      return 'Acknowledged.'
    }

    if (n <= 3) {
      await groupReply.promise

      return 'Acknowledged.\n\n**@Nova**，please ask @Sora. `@Nova` [@Sora](https://example.com)'
    }

    if (n === 4) {
      return {
        tool: 'write',
        args: { path: 'note.md', content: 'Completed file' },
        reasoning: 'Checking the target file.',
      }
    }

    if (n === 5) {
      return {
        tool: windows ? 'powershell' : 'bash',
        args: { command },
      }
    }

    return 'Created the note.\n\n~~~ts\nconst file = "note.md"\n\nexport { file }\n~~~'
  })

  try {
    function click(name: string) {
      return p.getByRole('button', { name, exact: true }).click()
    }

    async function expectRunningComposer() {
      const chat = p.getByRole('main')

      await expect(chat.getByRole('button', { name: 'Stop', exact: true })).toBeEnabled()
      await expect(chat.getByRole('button', { name: /^(Running · |Pause$|Stop all$)/ })).toHaveCount(0)
    }

    const message = p.getByLabel('Message', { exact: true })

    await connectLocalModel(p, server.baseUrl)
    await click('Chat menu')
    await p.getByRole('menuitem', { name: 'Bot settings' }).click()

    const model = p.getByRole('combobox', { name: 'Model', exact: true })

    await expect(model).toHaveText('Default model')
    await model.press('Enter')
    await expect(p.getByRole('option', { name: 'Default model' })).toHaveAttribute('aria-selected', 'true')
    await p.keyboard.press('Escape')
    await expect(model).toBeFocused()
    await p.keyboard.press('Escape')
    await expect(p.getByRole('dialog')).toHaveCount(0)
    await message.fill('A private message')
    await message.press('Enter')
    await expectRunningComposer()
    privateReply.resolve()
    await expect(p.getByRole('main').getByText('Acknowledged.', { exact: true })).toBeVisible()

    const footers = p.getByRole('log').locator('[data-slot=message-footer]')

    await expect(footers).toHaveCount(2)
    for (const actions of await footers.all()) {
      const buttons = actions.getByRole('button')

      await expect(buttons).toHaveCount(2)
      await expect(buttons.first()).toHaveAccessibleName('Copy')
      await expect(buttons.last()).toHaveAccessibleName('Reply')

      const iconsEnd = await buttons.last().evaluate((button) => button.getBoundingClientRect().right)
      const timeStart = await actions.locator('time').evaluate((time) => time.getBoundingClientRect().left)

      expect(timeStart).toBeGreaterThan(iconsEnd)
    }

    const first = p.locator('[data-slot="message"][data-align="end"]').first()
    const footer = first.locator('[data-slot="message-footer"]')
    const content = first.locator('[data-slot="bubble"]')

    await p.mouse.move(5, 5)
    await expect(footer).toHaveCSS('opacity', '0')
    // macOS can move the pointer out of the window while the hover transition runs.
    await expect(async () => {
      await content.hover()
      await expect(footer).toHaveCSS('opacity', '1', { timeout: 600 })
    }).toPass({ timeout: 5000 })
    await expect(p.getByRole('log')).not.toContainText(/tokens|% context/i)
    await click('Create')
    await p.getByRole('menuitem', { name: 'New bot' }).click()
    await p.getByPlaceholder('Bot name').fill('Nova')
    await click('Create bot')
    await expect(p.getByPlaceholder('Message Nova…')).toBeVisible()
    await click('Create')
    await p.getByRole('menuitem', { name: 'New group' }).click()
    await p.getByPlaceholder('Group name').fill('Design')
    await p.getByRole('dialog').getByText('Nova', { exact: true }).click()
    await click('Create group')
    await expect(p.getByPlaceholder('Message Design…')).toBeVisible()

    function highlights() {
      return message.evaluate((el) =>
        [...(CSS.highlights.get('member-mention') ?? [])].map((range) =>
          (el as HTMLTextAreaElement).value.slice(range.startOffset, range.endOffset),
        ),
      )
    }

    await message.fill('@Nov')
    await expect.poll(highlights).toEqual([])
    await message.press('ArrowDown')
    await message.press('Enter')
    await expect(message).toHaveValue('@Nova ')
    await expect.poll(highlights).toEqual(['@Nova'])
    await message.fill('@everyone Please respond. @Nova，user@Nova.com @unknown')
    await expect.poll(highlights).toEqual(['@everyone', '@Nova'])
    await click('Send')
    await expect.poll(highlights).toEqual([])

    const thinking = p.locator('[data-slot=trace-line][data-status=running]').first()

    await expect(thinking).toHaveText('Thinking')
    await expectRunningComposer()

    const avatar = p.locator('[data-slot="message-avatar"]').first()
    const dots = avatar.locator('[data-slot=thinking-dots]')

    await expect(dots.locator('> span')).toHaveCount(3)
    await expect(p.locator('main header [data-slot=thinking-dots]')).toHaveCount(1)

    function bounds(element: Element) {
      const { x, y, width, height } = element.getBoundingClientRect()

      return { x, y, width, height }
    }

    const loadingBox = await avatar.evaluate(bounds)
    const dotsBox = await dots.evaluate(bounds)

    expect(dotsBox.x + dotsBox.width / 2).toBeCloseTo(loadingBox.x + loadingBox.width / 2)
    expect(dotsBox.y).toBeGreaterThan(loadingBox.y + loadingBox.height / 2)
    await p.emulateMedia({ reducedMotion: 'no-preference' })
    await expect(dots.locator('span').first()).toHaveCSS('animation-name', 'thinking-dot')
    await p.emulateMedia({ reducedMotion: 'reduce' })
    await expect(dots.locator('span').first()).toHaveCSS('animation-name', 'none')
    await p.emulateMedia({ reducedMotion: null })
    await click('Details')
    await click('Pause')
    await expect(p.locator('[data-slot=thinking-dots]')).toHaveCount(0)
    await click('Resume')
    await expect(dots).toBeVisible()
    await click('Close panel')
    groupReply.resolve()
    await expect(p.getByRole('main').getByText('Acknowledged.', { exact: true })).toHaveCount(2)
    await expect(thinking).toHaveCount(0)

    const outgoing = p.locator('[data-slot=bubble][data-align=end]')
    const incoming = p.locator('[data-slot=bubble][data-align=start]').first()

    await expect(outgoing.locator('[data-slot=mention]')).toHaveText(['@everyone', '@Nova'])
    await expect(incoming.locator('[data-slot=mention]')).toHaveText(['@Nova', '@Sora'])
    await expect(incoming.locator('strong [data-slot=mention]')).toHaveText('@Nova')

    function colors(element: Element) {
      const { backgroundColor, color } = getComputedStyle(element)

      return { backgroundColor, color }
    }

    for (const selector of ['[data-slot=bubble-content]', '[data-slot=mention]']) {
      const replyColors = await incoming.locator(selector).first().evaluate(colors)

      expect(await outgoing.locator(selector).first().evaluate(colors)).toEqual(replyColors)
    }

    await expect(dots).toHaveCount(0)
    expect(await avatar.evaluate(bounds)).toEqual(loadingBox)

    const nameBox = await p.locator('[data-slot=message-header] span').first().evaluate(bounds)
    const bubbleBox = await incoming.evaluate(bounds)

    expect(nameBox.y).toBeCloseTo(loadingBox.y)
    expect(nameBox.x).toBeCloseTo(bubbleBox.x)
    expect(bubbleBox.x - loadingBox.x - loadingBox.width).toBeCloseTo(8)
    expect(bubbleBox.y).toBeCloseTo(loadingBox.y + loadingBox.height / 2)
    await p.locator('[data-slot=message]').last().hover()
    await p.getByRole('button', { name: 'Reply', exact: true }).last().click()
    await message.fill('Review the attachment')

    await message.evaluate((el) => {
      const files = new DataTransfer()

      files.items.add(new File(['check'], 'review.md', { type: 'text/plain' }))

      el.dispatchEvent(
        new ClipboardEvent('paste', {
          clipboardData: files,
          bubbles: true,
          cancelable: true,
        }),
      )
    })

    await expect(p.getByText('review.md', { exact: true })).toBeVisible()
    await click('Back')
    await expect(p.getByPlaceholder('Message Nova…')).toBeVisible()
    await click('Forward')
    await expect(message).toHaveValue('Review the attachment')
    await expect(p.getByText('review.md', { exact: true })).toBeVisible()
    await expect(p.getByRole('button', { name: 'Cancel reply' })).toBeVisible()
    expect(requests).toHaveLength(3)
    expect(requests.slice(1).join('')).not.toContain('A private message')
    await click('Tasks')

    const settings = p.getByRole('main', { name: 'Settings' })

    await expect(p.getByRole('dialog')).toHaveCount(0)
    await expect(settings).not.toContainText('A private message')
    await expect(settings).toContainText('2 of 2 steps completed')
    await p.keyboard.press('Escape')
    await p
      .getByRole('navigation', { name: 'MeowSora' })
      .getByRole('button', { name: 'Usage', exact: true })
      .click()

    const meter = settings.getByRole('region', { name: 'Usage', exact: true })

    await expect(meter.locator('strong')).toHaveText('42')

    const heatmap = meter.getByRole('slider', { name: 'Daily usage' })

    await expect(meter.getByRole('combobox', { name: 'Usage period' })).toContainText('Past year')
    await expect(heatmap).toHaveAttribute('aria-valuetext', /42 tokens/)
    expect([365, 366]).toContain(await heatmap.locator('[data-day]').count())
    await heatmap.press('ArrowLeft')
    await expect(heatmap).toHaveAttribute('aria-valuetext', /No calls/)
    await heatmap.press('End')
    await expect(heatmap).toHaveAttribute('aria-valuetext', /42 tokens/)
    await expect(meter).toContainText('3 model calls')
    await expect(meter).not.toContainText('A private message')

    const period = meter.getByRole('combobox', { name: 'Usage period' })

    await period.click()
    await p.getByRole('option', { name: 'Today' }).click()
    await expect(period).toContainText('Today')
    await p.keyboard.press('Escape')

    const { page: restarted } = await desktop.restart()

    await expect(restarted.getByRole('main').getByText('Acknowledged.', { exact: true })).toHaveCount(2)

    function button(name: string) {
      return restarted.getByRole('button', { name, exact: true }).click()
    }

    await button('Memory')
    await restarted.getByPlaceholder(/What should/).fill('Use sentence case in notes')
    await button('Add memory')
    await expect(restarted.getByText('Use sentence case in notes', { exact: true })).toBeVisible()
    await restarted.keyboard.press('Escape')
    await button('New chat')
    await expect(restarted.getByRole('main').getByText('Acknowledged.', { exact: true })).toHaveCount(0)
    await button('Project files')
    await restarted.getByLabel('Message', { exact: true }).fill('Write note.md and check it in the shell')
    await button('Send')
    await expect(restarted.getByRole('main').getByText('Created the note.', { exact: true })).toBeVisible()
    await expect(restarted.getByText('note.md', { exact: true })).toBeVisible()
    await button('Close panel')
    expect(requests[3]).toContain('Use sentence case in notes')
    expect(requests[3]).not.toContain('@everyone Please respond.')

    const path = join(data, 'Workspace', 'note.md')

    expect(readFileSync(path, 'utf8')).toBe('Completed file')

    const trace = restarted.locator('[data-slot=trace]').last()

    await expect(trace.locator('[data-slot=trace-line]')).toHaveCount(3)

    const thought = trace.getByRole('button', { name: /^Thought for/ })

    await expect(thought).toHaveAttribute('aria-expanded', 'false')
    await thought.click()
    await expect(trace.getByText('Checking the target file.')).toBeVisible()
    await thought.click()

    const check = trace.getByRole('button', { name: 'Ran ' + command })

    await expect(check).toContainText('Exit 0')
    await check.click()
    await expect(trace.getByText('Command', { exact: true })).toBeVisible()
    await expect(trace.getByText('Completed file', { exact: true })).toBeVisible()
    await expect(trace.getByText(/Detected during this command/)).toBeVisible()
    await check.click()

    const code = restarted.locator('[data-slot=bubble-content] [data-slot=code-block]').last()

    await expect(code).toHaveAttribute('data-size', 'default')
    await expect(code.locator('[data-slot=code-block-line]')).toHaveCount(3)
    await expect(
      code.locator('[data-slot=code-block-actions] [data-slot=code-block-copy-button]'),
    ).toBeVisible()
    await code.getByRole('button', { name: 'Wrap lines' }).click()
    await expect(code.locator('pre')).toHaveAttribute('data-wrap', 'true')
    await trace.getByText('Wrote note.md', { exact: true }).click()
    await expect(trace.locator('[data-slot=code-block][data-size=sm]')).toHaveCount(2)
    await expect(trace.locator('[data-slot=code-block-content]').first()).toContainText('Completed file')
    await button('View changes')
    await expect(restarted.getByRole('dialog')).toContainText('Completed file')
    await button('Restore previous version')
    await expect.poll(() => existsSync(path)).toBe(false)

    if (process.env.MEOWSORA_SCREENSHOT) {
      await restarted.screenshot({
        path: process.env.MEOWSORA_SCREENSHOT,
        scale: 'css',
      })
    }
  } finally {
    privateReply.resolve()
    groupReply.resolve()
    server.close()
  }
})

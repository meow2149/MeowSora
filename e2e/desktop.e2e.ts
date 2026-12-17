import { test, expect } from './fixtures'
import type { ElectronApplication, Locator, Page } from '@playwright/test'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

async function sendMessage(page: Page, text: string) {
  const input = page.getByLabel('Message', { exact: true })

  await input.fill(text)
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeEnabled()
  await input.press('Enter')
}

test('sending a follow-up keeps the previous exchange in view when the chat fits', async ({ desktop }) => {
  const { page } = desktop

  const log = page.getByRole('log')

  await sendMessage(page, 'First question')
  await expect(log.getByText('Reply 1')).toBeInViewport()

  await sendMessage(page, 'Follow-up question')
  await expect(log.getByText('Reply 2')).toBeInViewport()
  await expect(log.getByText('First question')).toBeInViewport()
})

test('reopening a private chat uses the engine transcript and resumes the same thread', async ({
  desktop,
}) => {
  const { page } = desktop

  desktop.replies({ text: 'Live draft', savedText: 'Final transcript' })
  await sendMessage(page, 'Save this exchange')
  await expect(page.getByRole('log').getByText('Live draft')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0)

  const { page: next } = await desktop.restart()

  await expect(next.getByRole('log').getByText('Final transcript')).toBeVisible()
  await expect(next.getByRole('log').getByText('Live draft')).toHaveCount(0)
  await sendMessage(next, 'Continue')
  await expect(next.getByRole('log').getByText('Live draft')).toBeVisible()

  const turns = desktop.turns()

  expect(JSON.parse(turns[1]).threadId).toBe(JSON.parse(turns[0]).threadId)
})

test('sending resumes following replies until the reader scrolls away again', async ({ desktop }) => {
  const { page } = desktop
  const details = 'More details.\n\n'.repeat(60)

  desktop.replies(
    { text: details + 'Answer 1' },
    { text: 'Answer 2', wait: 'second' },
    { text: details + 'Answer 3' },
  )

  const log = page.getByRole('log')
  const viewport = page.getByRole('region', { name: 'Messages' })

  await sendMessage(page, 'First question')
  await expect(log.getByText('Answer 1')).toBeInViewport()

  await viewport.press('Home')
  await expect(log.getByText('First question')).toBeInViewport()
  await sendMessage(page, 'Follow-up question')
  await expect(log.getByText('Follow-up question')).toBeInViewport()

  await viewport.press('Home')
  await expect(log.getByText('First question')).toBeInViewport()
  desktop.release('second')
  await expect(log.getByText('Answer 2')).toBeAttached()
  await expect(log.getByText('First question')).toBeInViewport()

  await sendMessage(page, 'Latest question')
  await expect(log.getByText('Answer 3')).toBeInViewport()
})

test('a failed request shows its error without a manual retry in chat', async ({ desktop }) => {
  const { page } = desktop
  desktop.replies({ error: 'Could not answer this request.' })

  const log = page.getByRole('log')

  await sendMessage(page, 'Check the project')
  await expect(log.getByText('Could not answer this request.')).toBeVisible()
  await expect(log.getByRole('button', { name: /retry/i })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Tasks', exact: true })).toHaveCount(0)
})

test('a follow-up steers a running turn and Stop interrupts the next turn', async ({ desktop }) => {
  const { page } = desktop
  const stop = page.getByRole('button', { name: 'Stop', exact: true })
  const log = page.getByRole('log')

  desktop.replies({ wait: 'first' }, { wait: 'second' })
  await sendMessage(page, 'Prepare a report')
  await expect(stop).toBeEnabled()
  await page.getByLabel('Message', { exact: true }).fill('Keep it short')
  await expect(stop).toBeEnabled()
  await page.getByRole('button', { name: 'Send', exact: true }).click()
  await expect(log.getByText('Updated reply')).toBeVisible()
  await expect(log.getByText('Keep it short')).toBeVisible()
  expect(desktop.turns()).toHaveLength(1)
  await expect(stop).toHaveCount(0)

  await sendMessage(page, 'Cancel this request')
  await expect(stop).toBeEnabled()

  const draft = join(desktop.data, 'draft.md')
  const input = page.getByLabel('Message', { exact: true })

  writeFileSync(draft, 'Contents of draft')
  await desktop.app.evaluate(({ dialog }, file) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] })
  }, draft)
  await page.getByRole('button', { name: 'Attach files' }).click()
  await expect(page.getByText('draft.md', { exact: true })).toBeVisible()
  await expect(stop).toBeEnabled()
  await input.fill('A fresh start')
  await stop.click()
  await expect(log.getByText('Stopped', { exact: true })).toBeVisible()
  await expect(stop).toHaveCount(0)
  await expect(input).toHaveValue('A fresh start')
  await expect(page.getByText('draft.md', { exact: true })).toBeVisible()
  expect(desktop.turns()).toHaveLength(2)
  await page.getByRole('button', { name: 'Send', exact: true }).click()
  await expect(log.getByText('Reply 3')).toBeVisible()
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
  desktop.replies({ text: answer })

  const log = page.getByRole('log')
  const copy = { name: 'Copy', exact: true }

  await sendMessage(page, question)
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
  desktop.replies({ text: answer })

  const log = page.getByRole('log')

  await sendMessage(page, 'Show the table and path')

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
})

test('private and group chat, mentions, usage and file restoration after restart', async ({ desktop }) => {
  const { page: p, data } = desktop
  const windows = process.platform === 'win32'
  const command = windows ? 'Get-Content -LiteralPath note.md' : 'cat note.md'

  const groupReply = {
    text: 'Acknowledged.\n\n**@Nova**，please ask @Sora. `@Nova` [@Sora](https://example.com)',
    wait: 'group',
  }

  desktop.replies({ text: 'Acknowledged.', wait: 'private' }, groupReply, groupReply)

  function click(name: string) {
    return p.getByRole('button', { name, exact: true }).click()
  }

  async function expectRunningComposer() {
    const chat = p.getByRole('main')

    await expect(chat.getByRole('button', { name: 'Stop', exact: true })).toBeEnabled()
    await expect(chat.getByRole('button', { name: /^(Running · |Pause$|Stop all$)/ })).toHaveCount(0)
  }

  const message = p.getByLabel('Message', { exact: true })

  await click('Chat menu')
  await p.getByRole('menuitem', { name: 'Bot settings' }).click()

  const model = p.getByRole('combobox', { name: 'Model', exact: true })

  await expect(model).toHaveText('Default · GPT Test')
  await model.press('Enter')
  await expect(p.getByRole('option', { name: 'Default · GPT Test' })).toHaveAttribute(
    'aria-selected',
    'true',
  )
  await p.keyboard.press('Escape')
  await expect(model).toBeFocused()
  await p.keyboard.press('Escape')
  await expect(p.getByRole('dialog')).toHaveCount(0)
  await message.fill('A private message')
  await message.press('Enter')
  await expectRunningComposer()
  desktop.release('private')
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
  await expect(p.getByText(/Full access/)).toHaveCount(0)
  await expect(p.getByRole('button', { name: 'Pause' })).toHaveCount(0)
  await click('Close panel')
  desktop.release('group')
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
  const requests = desktop.turns()

  expect(requests).toHaveLength(3)
  expect(requests.slice(1).join('')).not.toContain('A private message')
  await click('Settings')

  const settings = p.getByRole('main', { name: 'Settings' })

  await expect(p.getByRole('dialog')).toHaveCount(0)
  await expect(settings).not.toContainText('A private message')
  await settings.getByRole('button', { name: 'Usage', exact: true }).click()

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

  desktop.replies({
    text: 'Created the note.\n\n~~~ts\nconst file = "note.md"\n\nexport { file }\n~~~',
    writeNote: true,
  })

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
  expect(desktop.turns()[3]).toContain('Use sentence case in notes')
  expect(desktop.turns()[3]).not.toContain('@everyone Please respond.')

  const path = join(data, 'local', 'workspace', 'note.md')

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
  await expect(trace.getByRole('button', { name: 'note.md', exact: true })).toHaveCount(0)
  await check.click()
  const edit = trace.getByRole('button', { name: 'Edited note.md' })

  await edit.click()
  await expect(trace.getByText(/Only verified Codex edits/)).toBeVisible()
  await trace.getByRole('button', { name: 'note.md', exact: true }).click()
  await expect(restarted.getByRole('dialog')).toContainText('Completed file')
  await button('Restore previous version')
  await expect.poll(() => existsSync(path)).toBe(false)
  await edit.click()

  const code = restarted.locator('[data-slot=bubble-content] [data-slot=code-block]').last()

  await expect(code).toHaveAttribute('data-size', 'default')
  await expect(code.locator('[data-slot=code-block-line]')).toHaveCount(3)
  await expect(
    code.locator('[data-slot=code-block-actions] [data-slot=code-block-copy-button]'),
  ).toBeVisible()
  await code.getByRole('button', { name: 'Wrap lines' }).click()
  await expect(code.locator('pre')).toHaveAttribute('data-wrap', 'true')
  await edit.click()
  await expect(trace.locator('[data-slot=code-block][data-size=sm]')).toHaveCount(2)
  await expect(trace.locator('[data-slot=code-block-content]').last()).toContainText('Completed file')

  if (process.env.MEOWSORA_SCREENSHOT) {
    await restarted.screenshot({
      path: process.env.MEOWSORA_SCREENSHOT,
      scale: 'css',
    })
  }
})

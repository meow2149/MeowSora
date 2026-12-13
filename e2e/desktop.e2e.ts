import { test, expect } from './fixtures'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { serveModel } from '../tests/local-api'

test('private and group chat, mentions, usage and file restoration after restart', async ({ desktop }) => {
  const { page: p, data } = desktop
  const requests: string[] = []
  const groupReply = Promise.withResolvers<void>()
  const windows = process.platform === 'win32'
  const command = windows ? 'Get-Content -LiteralPath note.md' : 'cat note.md'

  const server = await serveModel(async (n, input) => {
    requests.push(input)

    if (n === 1) {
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

    const message = p.getByLabel('Message', { exact: true })

    await click('Connect model')
    await click('OpenAI-compatible API')
    await p.getByLabel('Base URL', { exact: true }).fill(server.baseUrl)
    await p.getByLabel('Authentication', { exact: true }).click()
    await p.getByRole('option', { name: 'No authentication' }).click()
    await p.getByLabel('Model ID', { exact: true }).fill('local')
    await expect(p.getByRole('button', { name: 'Test connection' })).toBeEnabled()
    await click('Save connection')
    await expect(p.getByText('Add provider', { exact: true })).toBeVisible()
    await p.keyboard.press('Escape')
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
    await expect(p.getByRole('main').getByText('Acknowledged.', { exact: true })).toBeVisible()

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

    const avatar = p.locator('[data-slot="message-avatar"]').first()
    const dots = avatar.locator('[data-slot=thinking-dots]')

    await expect(dots.locator('> span')).toHaveCount(3)
    await expect(p.locator('main header [data-slot=thinking-dots]')).toHaveCount(1)

    const loadingBox = (await avatar.boundingBox())!
    const dotsBox = (await dots.boundingBox())!

    expect(dotsBox.x + dotsBox.width / 2).toBeCloseTo(loadingBox.x + loadingBox.width / 2)
    expect(dotsBox.y).toBeGreaterThanOrEqual(loadingBox.y)
    await p.emulateMedia({ reducedMotion: 'no-preference' })
    await expect(dots.locator('span').first()).toHaveCSS('animation-name', 'thinking-dot')
    await p.emulateMedia({ reducedMotion: 'reduce' })
    await expect(dots.locator('span').first()).toHaveCSS('animation-name', 'none')
    await p.emulateMedia({ reducedMotion: null })
    await click('Pause')
    await expect(p.locator('[data-slot=thinking-dots]')).toHaveCount(0)
    await click('Resume')
    await expect(dots).toBeVisible()
    groupReply.resolve()
    await expect(p.getByRole('main').getByText('Acknowledged.', { exact: true })).toHaveCount(2)
    await expect(thinking).toHaveCount(0)

    const outgoing = p.locator('[data-slot=bubble][data-align=end]')
    const incoming = p.locator('[data-slot=bubble][data-align=start]').first()

    await expect(outgoing.locator('[data-slot=mention]')).toHaveText(['@everyone', '@Nova'])
    await expect(incoming.locator('[data-slot=mention]')).toHaveText(['@Nova', '@Sora'])
    await expect(incoming.locator('strong [data-slot=mention]')).toHaveText('@Nova')
    await expect(dots).toHaveCount(0)
    expect(await avatar.boundingBox()).toEqual(loadingBox)
    expect(loadingBox.x + loadingBox.width).toBeLessThanOrEqual((await incoming.boundingBox())!.x)
    expect(loadingBox.y).toBeCloseTo(
      (await p.locator('[data-slot=message-header]').first().boundingBox())!.y,
    )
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
    groupReply.resolve()
    server.close()
  }
})

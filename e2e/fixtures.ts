import { test as base, expect, _electron as electron } from '@playwright/test'
import type { ElectronApplication, Page } from '@playwright/test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

type Session = { app: ElectronApplication; page: Page }

type Desktop = Session & { data: string; restart: () => Promise<Session> }

const test = base.extend<{ desktop: Desktop }>({
  desktop: async ({ locale }, use, info) => {
    const data = await mkdtemp(join(tmpdir(), 'MeowSora 测试 '))
    const executablePath = process.env.MEOWSORA_EXECUTABLE
    const errors: Error[] = []
    let app: ElectronApplication | undefined

    async function launch() {
      await app?.close()

      app = await electron.launch({
        executablePath,
        args: executablePath ? [] : ['.'],
        env: {
          ...process.env,
          MEOWSORA_DATA: data,
          MEOWSORA_TEST: '1',
          MEOWSORA_TEST_LOCALE: locale ?? 'en-US',
        },
      })

      const page = await app.firstWindow()

      page.on('pageerror', (error) => errors.push(error))

      return { app, page }
    }

    try {
      await use({
        ...(await launch()),
        data,
        restart: launch,
      })
      expect(errors).toEqual([])
    } finally {
      const page = app?.windows()[0]

      if (info.status !== info.expectedStatus && page && !page.isClosed()) {
        await page
          .screenshot({
            path: info.outputPath('failure.png'),
            scale: 'css',
          })
          .catch(() => {
            console.warn('Could not capture the failed desktop test.')
          })
      }

      await app?.close()
      await rm(data, {
        recursive: true,
        force: true,
        maxRetries: 6,
      })
    }
  },
})

export { expect, test }

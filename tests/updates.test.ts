import { EventEmitter } from 'node:events'
import type { AppUpdater } from 'electron-updater'
import { expect, it, vi } from 'vitest'
import { DesktopUpdates } from '../src/main/updates'
import { validate } from '../src/shared/ipc'
import type { UpdateState } from '../src/shared/schema'

function fixture() {
  const engine = Object.assign(new EventEmitter(), {
    checkForUpdates: vi.fn(async () => ({
      isUpdateAvailable: true,
      updateInfo: { version: '1.2.3' },
    })),
    downloadUpdate: vi.fn(async () => {}),
    quitAndInstall: vi.fn(),
    allowPrerelease: true,
    allowDowngrade: true,
    autoDownload: true,
    autoInstallOnAppQuit: false,
  })

  const states: UpdateState[] = []
  const updates = new DesktopUpdates(engine as unknown as AppUpdater, (state) => states.push(state))

  return {
    updates,
    engine,
    states,
  }
}

it('only installs a ready update, coalesces checks and reports download progress', async () => {
  const { updates, engine, states } = fixture()

  expect(engine.allowPrerelease).toBe(false)
  expect(engine.allowDowngrade).toBe(false)
  expect(engine.autoInstallOnAppQuit).toBe(true)

  engine.downloadUpdate.mockImplementationOnce(async () => {
    engine.emit('download-progress', { percent: 42.9 })
    engine.emit('download-progress', { percent: 42.95 })
    updates.install()
    expect(engine.quitAndInstall).not.toHaveBeenCalled()
  })

  await Promise.all([updates.check(), updates.check()])
  await updates.check()
  expect(engine.checkForUpdates).toHaveBeenCalledTimes(1)

  expect(states).toEqual([
    { status: 'checking' },
    {
      status: 'downloading',
      version: '1.2.3',
      percent: 0,
    },
    {
      status: 'downloading',
      version: '1.2.3',
      percent: 42,
    },
    { status: 'ready', version: '1.2.3' },
  ])

  updates.install()
  expect(engine.quitAndInstall).toHaveBeenCalledOnce()
})

it('supports retries and invalidates a download rejected by native verification', async () => {
  const { updates, engine } = fixture()

  engine.checkForUpdates.mockRejectedValueOnce(new Error('offline'))
  await updates.check()
  expect(updates.state.status).toBe('failed')
  engine.downloadUpdate.mockRejectedValueOnce(new Error('invalid signature'))
  await updates.check()
  expect(updates.state.status).toBe('failed')
  await updates.check()
  expect(updates.state.status).toBe('ready')
  engine.emit('error', new Error('native verification failed'))
  updates.install()
  expect(updates.state.status).toBe('failed')
  expect(engine.quitAndInstall).not.toHaveBeenCalled()
  engine.checkForUpdates.mockResolvedValueOnce({
    isUpdateAvailable: false,
    updateInfo: { version: '1.2.2' },
  })
  await updates.check()
  expect(updates.state.status).toBe('current')
  expect(engine.downloadUpdate).toHaveBeenCalledTimes(2)
})

it('keeps preview builds offline and rejects arbitrary update commands', async () => {
  const updates = new DesktopUpdates(undefined, vi.fn())

  await updates.check()
  updates.install()
  expect(updates.state.status).toBe('disabled')
  expect(() => validate('update', 'setFeedURL')).toThrow()
})

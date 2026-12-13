import type { AppUpdater } from 'electron-updater'
import type { UpdateState } from '../shared/schema'

class DesktopUpdates {
  state: UpdateState = { status: 'idle' }
  private busy = false

  constructor(
    private engine: AppUpdater | undefined,
    private notify: (value: UpdateState) => void,
  ) {
    if (!engine) {
      this.state = { status: 'disabled' }

      return
    }

    engine.allowPrerelease = false
    engine.allowDowngrade = false
    engine.autoDownload = false
    engine.autoInstallOnAppQuit = true

    engine.on('download-progress', ({ percent }) => {
      const value = this.state

      if (value.status !== 'downloading' || !Number.isFinite(percent)) {
        return
      }

      const next = Math.max(0, Math.min(100, Math.floor(percent)))

      if (next !== value.percent) {
        this.set({ ...value, percent: next })
      }
    })

    // Native verification can fail after the archive has finished downloading.
    engine.on('error', () => this.set({ status: 'failed' }))
  }

  private set(value: UpdateState) {
    this.state = value
    this.notify(value)
  }

  async check() {
    if (!this.engine || this.busy || this.state.status === 'ready') {
      return
    }

    this.busy = true
    this.set({ status: 'checking' })

    try {
      const result = await this.engine.checkForUpdates()

      if (!result) {
        return this.set({ status: 'failed' })
      }
      if (!result.isUpdateAvailable) {
        return this.set({ status: 'current' })
      }

      const { version } = result.updateInfo

      this.set({
        status: 'downloading',
        version,
        percent: 0,
      })
      await this.engine.downloadUpdate()

      if (this.state.status === 'downloading') {
        this.set({ status: 'ready', version })
      }
    } catch {
      if (this.state.status !== 'failed') {
        this.set({ status: 'failed' })
      }
    } finally {
      this.busy = false
    }
  }

  install() {
    if (this.state.status === 'ready') {
      this.engine?.quitAndInstall()
    }
  }
}

export { DesktopUpdates }

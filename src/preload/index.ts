import { contextBridge, ipcRenderer } from 'electron'
import type { Bridge, Event } from '../shared/ipc'

const bridge: Bridge = {
  platform: process.platform,
  systemLanguage:
    process.argv.find((x) => x.startsWith('--system-language='))?.split('=')[1] || navigator.language,
  version: process.argv.find((x) => x.startsWith('--app-version='))?.split('=')[1] ?? '',
  call: async (method, data) => {
    const reply = await ipcRenderer.invoke('request', method, data)

    if (reply.error) {
      throw new Error(reply.error)
    }

    return reply.value
  },

  listen: (handler) => {
    function fn(_: Electron.IpcRendererEvent, event: Event) {
      return handler(event)
    }

    ipcRenderer.on('event', fn)

    return () => {
      ipcRenderer.off('event', fn)
    }
  },
}

contextBridge.exposeInMainWorld('meowsora', bridge)

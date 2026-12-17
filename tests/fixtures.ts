import { codexBundle } from '../scripts/codex-bundle'
import { CodexClient } from '../src/main/codex/client'
import { mkdtempSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { onTestFinished } from 'vitest'
import { Store } from '../src/main/store'

function createStore() {
  const base = mkdtempSync(join(tmpdir(), 'MeowSora 测试 '))

  // Vitest unwinds in reverse order. On Windows MCP can briefly hold the directory after exit.
  onTestFinished(() =>
    rm(base, {
      recursive: true,
      force: true,
      maxRetries: 6,
    }),
  )

  const db = new Store(base)

  onTestFinished(() => db.db.close())

  return {
    base,
    db,
  }
}

function createClient(dir: string) {
  const engine = join(codexBundle(), 'bin', process.platform === 'win32' ? 'codex.exe' : 'codex')
  const client = new CodexClient({ engine, dir, version: '0.0.0' })

  onTestFinished(() => client.close())

  return client
}

export { createStore, createClient }

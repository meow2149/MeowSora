import { mkdtempSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { onTestFinished } from 'vitest'
import { Store } from '../src/main/store'
import { Vault } from '../src/main/providers'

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
    vault: new Vault(db, Buffer.alloc(32)),
  }
}

export { createStore }

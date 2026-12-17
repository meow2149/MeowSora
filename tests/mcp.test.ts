import { copyFileSync, existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { Extensions } from '../src/main/extensions'
import { createClient, createStore } from './fixtures'

function fixture() {
  const { db, base } = createStore()
  const client = createClient(db.dir)
  const disconnect = vi.spyOn(client, 'onDisconnect')
  const ext = new Extensions(db, client, () => {})

  onTestFinished(() => ext.dispose())

  return {
    db,
    base,
    ext,
    disconnect: disconnect.mock.calls[0][0],
  }
}

it('rejects inline stdio credentials before writing any server in a batch or edit', async () => {
  const { base, db, ext } = fixture()
  const file = join(base, 'codex', 'config.toml')
  const safe = {
    command: 'npx',
    args: ['-y', '@example/db', '--user', 'alice', 'postgres://localhost:5432/sample'],
    env_vars: ['DATABASE_URL', 'DB_PASS'],
    enabled: false,
  }

  await ext.server({ id: '', name: 'saved', config: JSON.stringify(safe) })
  const original = readFileSync(file, 'utf8')

  for (const args of [
    ['postgresql://me:inline@localhost:5432/db'],
    ['postgresql://me:inline phrase@localhost:5432/db'],
    ['--dsn=redis://:inline@localhost/0'],
    ['--endpoint', 'https://mcp.example.invalid/api?key=inline'],
    ['--query', 'db?access_key=inline'],
    ['--connection', 'Server=localhost;User Id=me;Pwd=inline'],
    ['--url', encodeURIComponent('mongodb://me:inline@localhost/db')],
    ['--api-key', 'inline'],
    ['--user', 'alice:inline'],
    ['--user=alice:inline'],
    ['-u', 'alice%3Ainline'],
    ['-ualice:inline'],
    ['--db_pass', 'inline'],
    ['--db_pass=inline'],
  ]) {
    const unsafe = { command: 'node', args, enabled: false }

    await expect(
      ext.server({
        id: '',
        name: '',
        config: JSON.stringify({ mcpServers: { other: safe, unsafe } }),
      }),
    ).rejects.toThrow(/env_vars/)
  }

  await expect(
    ext.server({
      id: 'saved',
      name: 'saved',
      config: JSON.stringify({ ...safe, args: ['--dsn', 'mysql://me:inline@localhost/db'] }),
    }),
  ).rejects.toThrow(/env_vars/)

  expect(readFileSync(file, 'utf8')).toBe(original)
  expect(db.all('server').map((server) => server.name)).toEqual(['saved'])
}, 15000)

it('does not expose or rewrite credentials from an externally edited MCP server', async () => {
  const { base, ext } = fixture()
  const file = join(base, 'codex', 'config.toml')
  const contents =
    '[mcp_servers.db]\ncommand = "node"\nargs = ["mysql://me:inline@localhost/db"]\nenabled = false\n'

  await ext.refresh()
  writeFileSync(file, contents)
  await ext.refresh()
  await expect(ext.serverConfig('db')).rejects.toThrow(/env_vars/)
  await expect(ext.toggleServer('db')).rejects.toThrow(/env_vars/)
  expect(readFileSync(file, 'utf8')).toBe(contents)
  await ext.deleteServer('db')
}, 15000)

it('keeps the last successful MCP inventory on refresh without starting additional servers', async () => {
  const { db, base, ext, disconnect } = fixture()
  const file = join(import.meta.dirname, 'mcp-fixture.mjs')
  const active = join(base, 'active')
  const idle = join(base, 'idle')
  const off = join(base, 'off')
  const changed = join(base, 'changed')
  const disconnected = { status: 'Disconnected', tools: [], resources: [] }

  function server(log: string, enabled = true) {
    return { command: process.execPath, args: [file, log], enabled }
  }

  const mcpServers = { active: server(active), idle: server(idle), off: server(off, false) }

  await ext.server({ id: '', name: '', config: JSON.stringify({ mcpServers }) })
  await ext.test('active')
  await ext.refresh()
  await ext.toggleServer('idle')
  await ext.refresh()
  expect(db.get('server', 'active')).toMatchObject({ status: 'Connected', tools: ['echo'] })
  expect(readFileSync(active, 'utf8').match(/start/g)).toHaveLength(1)
  expect(existsSync(idle)).toBe(false)
  expect(existsSync(off)).toBe(false)

  await ext.server({ id: 'active', name: 'active', config: JSON.stringify(server(changed)) })
  expect(db.get('server', 'active')).toMatchObject(disconnected)
  expect(existsSync(changed)).toBe(false)

  await ext.test('active')
  await ext.toggleServer('active')
  expect(db.get('server', 'active')).toMatchObject({ ...disconnected, enabled: false })
  await ext.toggleServer('active')
  expect(db.get('server', 'active')).toMatchObject({ ...disconnected, enabled: true })

  await ext.test('active')
  expect(db.get('server', 'active').tools).toEqual(['echo'])
  disconnect(Error('Codex has stopped.'))
  expect(db.get('server', 'active')).toMatchObject(disconnected)
  await ext.refresh()
  expect(db.get('server', 'active')).toMatchObject(disconnected)
  expect(readFileSync(changed, 'utf8').match(/start/g)).toHaveLength(2)
}, 15000)

it('clears stale MCP tools after a failed reconnect and checks external disables before connecting', async () => {
  const { db, base, ext } = fixture()
  const file = join(base, 'server.mjs')
  const log = join(base, 'log')
  const config = JSON.stringify({ command: process.execPath, args: [file, log] })

  copyFileSync(join(import.meta.dirname, 'mcp-fixture.mjs'), file)
  await ext.server({ id: '', name: 'local', config })
  await ext.test('local')
  expect(db.get('server', 'local').tools).toEqual(['echo'])

  unlinkSync(file)
  await expect(ext.test('local')).rejects.toThrow()
  await ext.refresh()
  expect(db.get('server', 'local')).toMatchObject({ status: 'Disconnected', tools: [] })

  const settings = join(base, 'codex', 'config.toml')

  copyFileSync(join(import.meta.dirname, 'mcp-fixture.mjs'), file)
  writeFileSync(settings, readFileSync(settings, 'utf8').trimEnd() + '\nenabled = false\n')
  await expect(ext.test('local')).rejects.toThrow(/Enable/)
  expect(readFileSync(log, 'utf8').match(/start/g)).toHaveLength(1)
}, 15000)

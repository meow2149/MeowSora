import fs, {
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { join } from 'node:path'
import { assert, expect, it, onTestFinished, vi } from 'vitest'
import type { FileEdit } from '../src/main/agent-events'
import { Extensions } from '../src/main/extensions'
import { Workspace } from '../src/main/workspace'
import { createClient, createStore } from './fixtures'

function edits(...changes: FileEdit[]) {
  return new Map([['edit', changes]])
}

function fixture() {
  const { db, base } = createStore()
  const client = createClient(db.dir)
  const ext = new Extensions(db, client, () => {})

  onTestFinished(() => ext.dispose())

  return { db, base, client, ext }
}

function writeSkill(folder: string, text: string) {
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, 'SKILL.md'), '---\nname: proof\ndescription: Local example\n---\n' + text)
}

it('installs and updates a local skill using Codex, preserves its switch and rolls back invalid edits', async () => {
  const { base, db, client, ext } = fixture()
  const source = join(base, 'source')
  const project = join(base, 'project')

  writeSkill(source, 'Original instructions.')
  mkdirSync(project)
  await ext.refresh()
  await expect(ext.install(source)).resolves.toBe('proof')

  const skill = db.all('skill')[0]

  expect(skill.path).toBe(join(realpathSync.native(base), 'skills', skill.id))
  expect(await ext.skillText(skill.id)).toContain('Original instructions.')
  await expect(ext.install(source)).rejects.toThrow()
  expect(db.all('skill')).toHaveLength(1)

  await ext.toggleSkill(skill.id)
  writeSkill(source, 'Replacement instructions.')
  await ext.install(source, skill.id)
  await ext.refresh()

  expect(db.get('skill', skill.id).enabled).toBe(false)
  expect(await ext.skillText(skill.id)).toContain('Replacement instructions.')

  writeFileSync(join(source, 'SKILL.md'), 'Missing frontmatter.')
  await expect(ext.install(source, skill.id)).rejects.toThrow(/Invalid SKILL/)
  expect(await ext.skillText(skill.id)).toContain('Replacement instructions.')
  await ext.toggleSkill(skill.id)

  const result = await client.request('skills/list', { cwds: [project], forceReload: true })

  expect(result).toMatchObject({
    data: [
      {
        skills: expect.arrayContaining([
          expect.objectContaining({
            name: 'proof',
            path: join(skill.path, 'SKILL.md'),
            enabled: true,
          }),
        ]),
      },
    ],
  })

  await ext.toggleSkill(skill.id)
  await ext.removeSkill(skill.id)
  expect(readFileSync(join(base, 'codex', 'config.toml'), 'utf8')).not.toContain(skill.id)
  await ext.refresh()
  expect(db.all('skill')).toEqual([])
  expect(existsSync(skill.path)).toBe(false)
  expect(existsSync(join(source, 'SKILL.md'))).toBe(true)
}, 15000)

it('reloads the app catalogs after a restart without using a separate Codex installation', async () => {
  const { base, db, client, ext } = fixture()
  const source = join(base, 'source')
  const outside = join(base, 'unrelated')
  const externalConfig = join(outside, 'config.toml')
  const externalServer = '[mcp_servers.external]\ncommand = "node"\nenabled = false\n'

  writeSkill(source, 'MeowSora only')
  writeSkill(join(outside, 'skills', 'proof'), 'Unrelated installation')
  writeFileSync(externalConfig, externalServer)
  vi.stubEnv('CODEX_HOME', outside)
  onTestFinished(() => {
    vi.unstubAllEnvs()
  })

  await ext.install(source)
  const skill = db.all('skill')[0]

  await ext.toggleSkill(skill.id)
  await ext.server({ id: '', name: 'app', config: JSON.stringify({ command: 'node', enabled: false }) })
  ext.dispose()
  await client.close()

  const next = new Extensions(db, createClient(db.dir), () => {})

  onTestFinished(() => next.dispose())
  await next.refresh()
  expect(db.all('server').map((server) => server.name)).toEqual(['app'])
  expect(db.all('skill')).toEqual([{ ...skill, enabled: false }])
  expect(await next.skillText(skill.id)).toContain('MeowSora only')
  expect(readFileSync(externalConfig, 'utf8')).toBe(externalServer)
}, 15000)

it('reports missing Git while allowing the engine to use local skills', async () => {
  const { db, base, ext } = fixture()
  const source = join(base, 'local')

  writeSkill(source, 'No Git required.')
  await ext.refresh()
  vi.stubEnv('PATH', source)
  onTestFinished(() => {
    vi.unstubAllEnvs()
  })

  await expect(new Workspace(db).git('main')).rejects.toThrow(/Git is installed/)
  await expect(ext.install('https://github.com/example/skill')).rejects.toThrow(/Install Git/)
  await expect(ext.install(source)).resolves.toBe('proof')
}, 15000)

it('writes a versioned MCP batch, tests a real stdio server and round trips opaque arguments through an edit', async () => {
  const { db, base, ext } = fixture()
  const log = join(base, 'mcp log')
  const stdio = {
    command: process.execPath,
    args: [join(import.meta.dirname, 'mcp-fixture.mjs'), log],
    env_vars: ['EXAMPLE_CREDENTIAL'],
  }
  const http = {
    url: 'https://example.invalid/mcp',
    enabled: false,
    env_http_headers: { 'X-Name': 'MCP_NAME' },
    bearer_token_env_var: 'MCP_ACCESS',
  }

  await ext.refresh()
  await ext.server({
    id: '',
    name: '',
    config: JSON.stringify({ mcpServers: { local: stdio, remote: http } }),
  })

  expect(db.all('server')).toHaveLength(2)
  expect(db.get('server', 'remote')).toMatchObject({ enabled: false, transport: 'http' })
  expect(JSON.parse(await ext.serverConfig('remote'))).toMatchObject(http)

  const config = await ext.serverConfig('local')

  expect(config).toContain('EXAMPLE_CREDENTIAL')
  expect(config).not.toContain('mcp log')
  await ext.server({ id: 'local', name: 'renamed', config })
  await ext.test('renamed')
  expect(readFileSync(log, 'utf8')).toContain('start')
  expect(db.get('server', 'renamed')).toMatchObject({ status: 'Connected', tools: ['echo'] })
  expect(db.find('server', 'local')).toBeUndefined()

  await ext.toggleServer('renamed')
  await expect(ext.test('renamed')).rejects.toThrow(/Enable/)
  expect(db.get('server', 'renamed').enabled).toBe(false)
  await ext.deleteServer('remote')
  await ext.deleteServer('renamed')
  await ext.refresh()
  expect(db.all('server')).toEqual([])
}, 15000)

it('rejects partial imports, invalid destinations and credentials before writing the engine configuration', async () => {
  const { db, base, ext } = fixture()
  const saved = { command: 'node', enabled: false }

  await ext.server({ id: '', name: 'saved', config: JSON.stringify(saved) })

  const file = join(base, 'codex', 'config.toml')
  const original = readFileSync(file, 'utf8')

  for (const invalid of [
    null,
    { command: 'node', env: { API_KEY: 'inline' } },
    { command: 'node', args: ['--token', 'inline'] },
    { command: 'node', url: 'https://example.invalid' },
    { url: 'https://example.invalid', headers: { Authorization: 'inline' } },
    { url: 'https://example.invalid', http_headers: { Authorization: 'inline' } },
    { url: 'https://example.invalid?key=inline' },
    { url: 'https://name:inline@example.invalid' },
    { url: 'file:///tmp' },
  ]) {
    await expect(
      ext.server({
        id: '',
        name: '',
        config: JSON.stringify({ mcpServers: { other: saved, invalid } }),
      }),
    ).rejects.toThrow()
  }

  await expect(
    ext.server({ id: '', name: 'config.inject', config: JSON.stringify(saved) }),
  ).rejects.toThrow(/server name/)
  await expect(ext.server({ id: '', name: 'bad', config: 'inline secret' })).rejects.toThrow(/valid MCP/)
  expect(readFileSync(file, 'utf8')).toBe(original)
  expect(db.all('server')).toHaveLength(1)
  expect(JSON.parse(await ext.serverConfig('saved'))).toEqual(saved)
}, 15000)

it('limits the cache to the user layer and waits for the matching OAuth event', async () => {
  const { db } = createStore()
  const open = vi.fn()
  const unsubscribe = vi.fn(() => true)
  let notify: (method: string, params: unknown) => void = () => {}
  const client = {
    onDisconnect() {
      return () => true
    },
    onNotification(listener: typeof notify) {
      notify = listener

      return unsubscribe
    },
    async request(method: string) {
      switch (method) {
        case 'skills/extraRoots/set':
          return {}
        case 'skills/list':
          return {
            data: [
              {
                skills: [
                  {
                    name: 'foreign',
                    path: join(db.workspace, 'SKILL.md'),
                    description: 'Not app owned',
                    enabled: true,
                  },
                ],
              },
            ],
          }
        case 'config/read':
          return {
            layers: [
              { name: { type: 'project' }, version: '1', config: { mcp_servers: { local: {} } } },
              {
                name: { type: 'user' },
                version: '2',
                config: {
                  mcp_servers: {
                    remote: { url: 'https://example.invalid', http_headers: { Authorization: 'hidden' } },
                  },
                },
              },
            ],
          }
        case 'mcpServer/oauth/login':
          return { loginId: 'auth', authorizationUrl: 'https://example.invalid/authorize' }
        case 'mcpServerStatus/list':
          return {
            data: [
              {
                name: 'remote',
                runtimeStatus: null,
                serverInfo: { name: 'remote' },
                tools: {},
                resources: [{ name: 'Documents', uri: 'https://example.invalid?token=hidden' }],
                authStatus: 'oAuth',
              },
            ],
          }
        default:
          throw Error('Unexpected request')
      }
    },
  }
  const ext = new Extensions(db, client, open)

  await ext.refresh()
  expect(db.all('skill')).toEqual([])
  expect(db.all('server').map((server) => server.name)).toEqual(['remote'])
  await expect(ext.serverConfig('remote')).rejects.toThrow(/env_http_headers/)

  const login = ext.loginServer('remote')
  const method = 'mcpServer/oauthLogin/completed'

  await vi.waitFor(() => expect(open).toHaveBeenCalledWith('https://example.invalid/authorize'))
  notify(method, { name: 'other', loginId: 'auth', success: false })
  notify(method, { name: 'remote', loginId: 'stale', success: false })
  notify(method, { name: 'remote', loginId: 'auth', success: true })
  await login
  expect(db.get('server', 'remote').resources).toEqual(['Documents'])
  expect(JSON.stringify(db.snapshot())).not.toContain('hidden')

  const pending = ext.loginServer('remote')

  await vi.waitFor(() => expect(open).toHaveBeenCalledTimes(2))
  ext.dispose()
  await expect(pending).rejects.toThrow(/sign-in failed/)
  expect(unsubscribe).toHaveBeenCalledOnce()
})

it('tracks only reported files and refuses to restore through a hard link or across overlapping turns', async () => {
  const { db } = createStore()
  const files = new Workspace(db)
  const root = db.workspace
  const nested = join(root, 'nested')
  const file = join(nested, 'notes.txt')
  const other = join(root, 'other.txt')

  mkdirSync(nested)
  writeFileSync(file, 'before')

  const finish = await files.track(root, 'task')

  writeFileSync(file, 'longer text')
  writeFileSync(other, 'unrelated')
  const report = await finish(
    edits({
      path: file,
      kind: { type: 'update', move_path: null },
      diff: '@@ -1 +1 @@\n-before\n\\ No newline at end of file\n+longer text\n\\ No newline at end of file\n',
    }),
  )
  const changes = report.changes.get('edit')

  assert.isDefined(changes)
  expect(changes).toHaveLength(1)

  const id = changes[0].id

  unlinkSync(other)
  linkSync(file, other)
  expect(() => files.restore(id)).toThrow(/changed/)
  unlinkSync(other)

  const outer = await files.track(root, 'one')
  const inner = await files.track(nested, 'two')

  expect(() => files.restore(id)).toThrow(/changed/)
  const patch = edits({ path: file, kind: { type: 'add' }, diff: 'longer text' })

  expect((await outer(patch)).tracking).toContain('Concurrent')
  expect((await inner(patch)).tracking).toContain('Concurrent')
  files.restore(id)
  expect(readFileSync(file, 'utf8')).toBe('before')
})

it('can restore a newly created or deleted file without keeping credentials or binary data', async () => {
  const { db } = createStore()
  const files = new Workspace(db)
  const root = db.workspace
  const created = join(root, 'one')
  const removed = join(root, 'two')

  writeFileSync(removed, 'deleted')

  const finish = await files.track(root, 'task')

  unlinkSync(removed)
  writeFileSync(created, 'created')
  writeFileSync(join(root, 'config.txt'), 'password=hidden')
  writeFileSync(join(root, 'image.bin'), Buffer.from([0, 1]))

  const report = await finish(
    edits(
      { path: created, kind: { type: 'add' }, diff: 'created' },
      { path: removed, kind: { type: 'delete' }, diff: 'deleted' },
      { path: 'config.txt', kind: { type: 'add' }, diff: 'password=hidden' },
      { path: 'image.bin', kind: { type: 'add' }, diff: '\0\x01' },
    ),
  )
  const changes = report.changes.get('edit')

  assert.isDefined(changes)
  expect(changes).toHaveLength(2)

  for (const { id } of changes) {
    files.restore(id)
  }

  expect(readFileSync(removed, 'utf8')).toBe('deleted')
  expect(existsSync(created)).toBe(false)
})

it('keeps a replacement saved while restore verifies a newly created file', async () => {
  const { db } = createStore()
  const files = new Workspace(db)
  const path = join(db.workspace, 'note.txt')
  const finish = await files.track(db.workspace, 'task')

  writeFileSync(path, 'created')
  const report = await finish(edits({ path, kind: { type: 'add' }, diff: 'created' }))
  const change = report.changes.get('edit')?.[0]

  assert.isDefined(change)

  // An editor can replace the path while the open descriptor still reads the old file.
  const read = fs.readSync
  const spy = vi.spyOn(fs, 'readSync').mockImplementationOnce((fd, buffer) => {
    const size = read(fd, buffer, { position: 0 })

    renameSync(path, path + '.bak')
    writeFileSync(path, 'my edit')

    return size
  })

  syncBuiltinESMExports()
  try {
    expect(() => files.restore(change.id)).toThrow(/changed/)
  } finally {
    spy.mockRestore()
    syncBuiltinESMExports()
  }

  expect(readFileSync(path, 'utf8')).toBe('my edit')
})

it('rejects unverified changes, mismatched updates and changes made after a verified edit', async () => {
  const { db } = createStore()
  const files = new Workspace(db)
  const root = db.workspace
  const path = join(root, 'note.txt')
  const kind: FileEdit['kind'] = { type: 'update', move_path: null }

  writeFileSync(path, 'before\n')
  const finish = await files.track(root, 'task')

  writeFileSync(path, 'codex\nuser\n')
  writeFileSync(join(root, 'new.txt'), 'user')
  const report = await finish(
    edits(
      { path, kind, diff: '@@ -1 +1 @@\n-before\n+codex\n' },
      { path: 'new.txt', kind: { type: 'add' }, diff: 'codex' },
    ),
  )

  expect(report.changes.size).toBe(0)
  expect(db.all('change')).toEqual([])

  db.put('change', { id: 'old', path, task: 'task', before: 'before\n', after: 'codex\nuser\n', diff: '' })
  expect(() => files.restore('old')).toThrow(/verified/)
  expect(readFileSync(path, 'utf8')).toBe('codex\nuser\n')

  const next = await files.track(root, 'task')

  writeFileSync(path, 'new\nuser\n')
  const verified = await next(edits({ path, kind, diff: '@@ -1,2 +1,2 @@\n-codex\n+new\n user\n' }))
  const change = verified.changes.get('edit')?.[0]

  assert.isDefined(change)
  writeFileSync(path, 'more changes\n')
  expect(() => files.restore(change.id)).toThrow(/changed/)
  expect(readFileSync(path, 'utf8')).toBe('more changes\n')
})

it('refuses misplaced, malformed, renamed and incorrectly reported file patches', async () => {
  const { db } = createStore()
  const files = new Workspace(db)
  const root = db.workspace
  const kind: FileEdit['kind'] = { type: 'update', move_path: null }

  for (const file of ['offset', 'invalid', 'moved', 'removed']) {
    writeFileSync(join(root, file), 'intro\nold\n')
  }

  const finish = await files.track(root, 'task')

  for (const file of ['offset', 'invalid', 'moved']) {
    writeFileSync(join(root, file), 'intro\nnew\n')
  }
  unlinkSync(join(root, 'removed'))

  const report = await finish(
    edits(
      { path: 'offset', kind, diff: '@@ -1 +1 @@\n-old\n+new\n' },
      { path: 'invalid', kind, diff: '@@ broken header @@\n-old\n+new\n' },
      {
        path: 'moved',
        kind: { type: 'update', move_path: 'elsewhere' },
        diff: '@@ -2 +2 @@\n-old\n+new\n',
      },
      { path: 'removed', kind: { type: 'delete' }, diff: 'other content\n' },
    ),
  )

  expect(report.changes.size).toBe(0)
  expect(db.all('change')).toEqual([])
})

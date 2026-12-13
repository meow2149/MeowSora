import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  unlinkSync,
  statSync,
  lstatSync,
  realpathSync,
} from 'node:fs'
import { access, mkdir, readFile, readdir, lstat } from 'node:fs/promises'
import { join, basename, extname, resolve, relative, isAbsolute, sep } from 'node:path'
import { createPatch } from 'diff'
import {
  createBashToolDefinition,
  createLocalBashOperations,
  createEditToolDefinition,
  createReadToolDefinition,
  createWriteToolDefinition,
} from '@earendil-works/pi-coding-agent'
import type { BashOperations } from '@earendil-works/pi-coding-agent'
import type { Store } from './store'
import { uid, scrub } from './store'
import { maxAttachmentBytes } from '../shared/schema'
import type { Request } from '../shared/ipc'
import type { Trace } from '../shared/schema'

type FileSnapshot = Map<string, string | null>

type ShellResult = Awaited<ReturnType<BashOperations['exec']>>

type ShellInfo = Pick<Trace, 'exitCode' | 'changes' | 'tracking'>

const exec = promisify(execFile)

const maxTrackedFileBytes = 8 * 1024 * 1024

const maxSnapshotBytes = 8 * 1024 * 1024
const maxSnapshotFileBytes = 256 * 1024
const maxSnapshotEntries = 2000

const maxTrackedChanges = 40
const maxDiffLength = 180_000

const mime: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
}

function readVersion(path: string) {
  if (!existsSync(path)) {
    return null
  }
  if (statSync(path).size > maxTrackedFileBytes) {
    throw Error('This file is too large for tracked edits.')
  }

  const contents = readFileSync(path)

  if (contents.includes(0)) {
    throw Error('Cannot edit a binary file as text.')
  }

  return contents.toString()
}

// Snapshots are intentionally bounded. An incomplete scan cannot prove a file was created or removed.
async function shellSnapshot(cwd: string) {
  const files: FileSnapshot = new Map()
  let entries = 0
  let bytes = 0

  async function scan(folder: string) {
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      if (
        entry.name.startsWith('.') ||
        ['node_modules', 'dist', 'target', 'out', 'build', 'vendor', 'coverage', '__pycache__'].includes(
          entry.name,
        )
      ) {
        continue
      }

      if (++entries > maxSnapshotEntries) {
        throw Error('Snapshot limit')
      }

      const path = join(folder, entry.name)

      if (entry.isDirectory()) {
        await scan(path)
        continue
      }

      files.set(path, null)

      if (
        !entry.isFile() ||
        /credential|secret|password|id_rsa|\.(key|p12|pem|env|sqlite|db|lock)$/i.test(entry.name)
      ) {
        continue
      }

      const stat = await lstat(path)

      if (!stat.isFile() || stat.nlink !== 1 || stat.size > maxSnapshotFileBytes) {
        continue
      }

      bytes += stat.size

      if (bytes > maxSnapshotBytes) {
        throw Error('Snapshot limit')
      }

      const buffer = await readFile(path)

      if (buffer.includes(0)) {
        continue
      }

      const text = buffer.toString('utf8')

      if (buffer.equals(Buffer.from(text)) && scrub(text) === text) {
        files.set(path, text)
      }
    }
  }

  try {
    await scan(cwd)

    return files
  } catch {
    return undefined
  }
}

class Workspace {
  private activeShells = new Map<string, Set<ShellInfo>>()

  private overlap(cwd: string) {
    for (const info of this.activeShells.get(cwd) ?? []) {
      info.tracking =
        'Concurrent changes detected. Review files in your project. Automatic restore is unavailable.'
    }
  }

  constructor(readonly db: Store) {}

  folder(owner: string) {
    const root = this.db.get('profile', owner).folder || this.db.workspace

    if (!existsSync(root) || !statSync(root).isDirectory()) {
      throw Error('Working folder not found. Choose a new folder.')
    }

    return root
  }

  within(owner: string, path: string) {
    const dir = realpathSync(this.folder(owner))
    const target = realpathSync(resolve(dir, path))
    const relativePath = relative(dir, target)

    if (isAbsolute(relativePath) || relativePath === '..' || relativePath.startsWith('..' + sep)) {
      throw Error('Outside this project.')
    }

    return target
  }

  async files(id: string, dir: string) {
    const root = this.within(id, dir)

    return (await readdir(root, { withFileTypes: true }))
      .filter((x) => !x.isSymbolicLink())
      .map((x) => ({
        path: join(dir, x.name),
        name: x.name,
        dir: x.isDirectory(),
      }))
      .sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name))
  }

  async git(id: string) {
    const cwd = this.folder(id)

    async function run(args: string[]) {
      return (
        await exec('git', ['--no-pager', ...args], {
          cwd,
          timeout: 12000,
          maxBuffer: 4000000,
        })
      ).stdout
    }

    try {
      const status = await run(['status', '--short', '--branch'])
      const head = await run(['rev-parse', '--verify', 'HEAD']).catch(() => '')
      const diff = await run(['diff', '--no-ext-diff', '--no-color', ...(head ? ['HEAD'] : [])])

      return scrub(status + '\n' + diff)
    } catch (error) {
      if (String(error).includes('not a git repository')) {
        return 'This folder is not a Git repository.'
      }

      throw Error('Could not load Git changes. Check that Git is installed and the project is accessible.')
    }
  }

  attach(attachment: Request<'attach'>['data']) {
    const id = uid()
    const dir = join(this.db.dir, 'Attachments', id)
    const name = basename(attachment.name).replace(/[<>:"/\\|?*\p{Cc}]/gu, '_')

    if (!name || name === '.' || name === '..') {
      throw Error('Invalid filename.')
    }
    if (attachment.path && statSync(attachment.path).size > maxAttachmentBytes) {
      throw Error('File exceeds 25 MB.')
    }

    const bytes = attachment.path ? readFileSync(attachment.path) : Buffer.from(attachment.data, 'base64')

    if (bytes.length > maxAttachmentBytes) {
      throw Error('File exceeds 25 MB.')
    }

    const path = join(dir, name)
    const type = mime[extname(name).toLowerCase()] || 'application/octet-stream'

    mkdirSync(dir, { recursive: true })
    writeFileSync(path, bytes, { mode: 0o600 })

    return this.db.put('attachment', {
      id,
      name,
      path,
      size: bytes.length,
      mime: type,
    })
  }

  restore(id: string) {
    const change = this.db.get('change', id)

    if (lstatSync(change.path, { throwIfNoEntry: false })?.isSymbolicLink()) {
      throw Error('The file is now a symbolic link. Restore skipped.')
    }
    if (change.restored || readVersion(change.path) !== change.after) {
      throw Error('File has changed outside this step. Your changes were kept.')
    }

    if (change.before === null) {
      unlinkSync(change.path)
    } else {
      writeFileSync(change.path, change.before, { flag: change.after === null ? 'wx' : 'w' })
    }

    this.db.put('change', { ...change, restored: true })
  }

  private recordChanges(
    cwd: string,
    task: string,
    info: ShellInfo,
    before: FileSnapshot,
    after: FileSnapshot,
  ) {
    info.changes = []

    for (const path of new Set([...before.keys(), ...after.keys()])) {
      const original = before.get(path)
      const updated = after.get(path)

      // A missing entry means the path was absent. A null entry marks an existing file
      // whose contents were excluded, so we cannot safely restore it.
      if (original === updated || original === null || updated === null) {
        continue
      }

      if (info.changes.length >= maxTrackedChanges) {
        info.tracking = 'Only the first 40 eligible text file changes were recorded.'
        break
      }

      const change = uid()
      const name = relative(cwd, path)

      const patch = createPatch(name, original ?? '', updated ?? '', undefined, undefined, {
        timeout: 150,
      })

      if (!patch) {
        continue
      }

      this.db.put('change', {
        id: change,
        path,
        task,
        before: original ?? null,
        after: updated ?? null,
        diff: scrub(patch).slice(0, maxDiffLength),
      })

      info.changes.push({ id: change, path: name })
    }

    info.tracking ??=
      'Detected during this command. Restore covers small text files in this workspace. Hidden files, common build folders, binary files and external paths are excluded.'
  }

  private async runCommand(
    cwd: string,
    task: string,
    report: (info: ShellInfo) => void,
    command: () => Promise<ShellResult>,
  ) {
    const info: ShellInfo = { exitCode: null }
    const active = this.activeShells.get(cwd) ?? new Set<ShellInfo>()

    this.activeShells.set(cwd, active)
    active.add(info)

    // Overlapping commands share a directory, so a diff cannot identify which command made an edit.
    if (active.size > 1) {
      this.overlap(cwd)
    }

    const before = info.tracking ? undefined : await shellSnapshot(cwd)

    try {
      const result = await command()

      info.exitCode = result.exitCode

      return result
    } finally {
      const after = before && !info.tracking ? await shellSnapshot(cwd) : undefined

      active.delete(info)

      if (!active.size) {
        this.activeShells.delete(cwd)
      }

      if (before && after && !info.tracking) {
        this.recordChanges(cwd, task, info, before, after)
      } else {
        info.tracking ??=
          'This workspace exceeded the snapshot limits or could not be read. Inspect changes in the project.'
      }

      report(info)
    }
  }

  private shell(cwd: string, task: string, report: (id: string, info: ShellInfo) => void) {
    const local = createLocalBashOperations()
    const bash = createBashToolDefinition(cwd)

    return {
      ...bash,
      execute: (id, args, signal, update, ctx) => {
        const tool = createBashToolDefinition(cwd, {
          operations: {
            exec: (command, directory, options) =>
              this.runCommand(
                cwd,
                task,
                (info) => report(id, info),
                () => local.exec(command, directory, options),
              ),
          },
        })

        return tool.execute(id, args, signal, update, ctx)
      },
    } satisfies typeof bash
  }

  trackEdits(cwd: string, task: string, record: (id: string) => void) {
    const seen = new Map<string, string | null>()

    async function read(path: string) {
      const data = await readFile(path)

      if (data.length <= maxTrackedFileBytes) {
        seen.set(path, data.toString())
      }

      return data
    }

    const write = async (path: string, after: string) => {
      const before = readVersion(path)

      if ((seen.has(path) && seen.get(path) !== before) || (!seen.has(path) && before !== null)) {
        throw Error('Read the current file first. Reconcile any changes before writing.')
      }

      this.overlap(cwd)
      writeFileSync(path, after, { flag: before === null ? 'wx' : 'w' })
      seen.set(path, after)

      const id = uid()

      this.db.put('change', {
        id,
        path,
        before,
        after,
        task,
        diff: scrub(createPatch(relative(cwd, path), before ?? '', after)).slice(0, maxDiffLength),
      })

      record(id)
    }

    async function readForEdit(path: string) {
      const contents = await readFile(path)
      const text = contents.toString()

      if (seen.has(path) && seen.get(path) !== text) {
        throw Error('File changed. Read it again before editing.')
      }

      seen.set(path, text)

      return contents
    }

    return {
      read,
      readForEdit,
      write,
    }
  }

  tools(
    cwd: string,
    task: string,
    record: (id: string) => void,
    shellResult: (id: string, info: ShellInfo) => void,
  ) {
    const { read, readForEdit, write } = this.trackEdits(cwd, task, record)

    // Pi serializes edit/write by path. Check the last observed content again inside its queue.
    return [
      createReadToolDefinition(cwd, { operations: { access, readFile: read } }),
      createWriteToolDefinition(cwd, {
        operations: {
          writeFile: write,
          mkdir: async (path) => {
            await mkdir(path, { recursive: true })
          },
        },
      }),
      createEditToolDefinition(cwd, {
        operations: {
          access,
          readFile: readForEdit,
          writeFile: write,
        },
      }),
      this.shell(cwd, task, shellResult),
    ] as const
  }
}

export { exec, Workspace }

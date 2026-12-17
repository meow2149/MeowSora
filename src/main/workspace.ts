import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import {
  closeSync,
  existsSync,
  fstatSync,
  ftruncateSync,
  openSync,
  mkdirSync,
  readFileSync,
  readSync,
  writeFileSync,
  unlinkSync,
  statSync,
  lstatSync,
  realpathSync,
} from 'node:fs'
import { readFile, readdir, lstat } from 'node:fs/promises'
import { join, basename, dirname, extname, resolve, relative, isAbsolute, sep } from 'node:path'
import { applyPatch, createPatch, parsePatch } from 'diff'
import type { FileEdit } from './agent-events'
import type { Store } from './store'
import { uid, scrub } from './store'
import { maxAttachmentBytes } from '../shared/schema'
import type { Request } from '../shared/ipc'
import type { Trace } from '../shared/schema'

type FileSnapshot = Map<string, string | null>

type TurnEdits = ReadonlyMap<string, FileEdit[]>
type ChangeReport = {
  changes: Map<string, NonNullable<Trace['changes']>>
  tracking?: string
}

const exec = promisify(execFile)

const maxSnapshotBytes = 8 * 1024 * 1024
const maxSnapshotFileBytes = 256 * 1024
const maxSnapshotEntries = 2000

const maxTrackedChanges = 40
const maxDiffLength = 180_000
const verifiedEditsOnly = 'Only verified Codex edits can be restored. Review other changes in your project.'

const mime: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
}

function contains(root: string, path: string) {
  const rest = relative(root, path)

  return !isAbsolute(rest) && rest !== '..' && !rest.startsWith('..' + sep)
}

// Snapshots are intentionally bounded. An incomplete scan cannot prove a file was created or removed.
async function projectSnapshot(cwd: string) {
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

// applyPatch can search for a different line when a hunk misses its target. Require
// the exact positions reported by Codex so an edit on a similar line cannot qualify.
function applyUpdate(before: string, diff: string) {
  const [patch, ...extra] = parsePatch(diff)

  if (!patch?.hunks.length || extra.length) {
    return null
  }

  const lines = before.split('\n')
  let offset = 0
  let next = 0

  for (const hunk of patch.hunks) {
    let index = hunk.oldStart - 1

    if (index < next || index > lines.length || hunk.newStart !== hunk.oldStart + offset) {
      return null
    }

    for (const line of hunk.lines) {
      if (line.startsWith('-') || line.startsWith(' ')) {
        if (lines[index] !== line.slice(1)) {
          return null
        }

        index++
      }
    }

    next = index
    offset += hunk.newLines - hunk.oldLines
  }

  const text = applyPatch(before, patch, { autoConvertLineEndings: false })

  return text === false ? null : text
}

// As in a snapshot, undefined means absent and null means unverifiable. Codex sends
// complete contents for additions and deletions, and unified hunks for updates.
function applyEdit(before: string | null | undefined, { kind, diff }: FileEdit) {
  if (before === null) {
    return null
  }
  if (kind.type === 'add') {
    return before === undefined ? diff : null
  }
  if (kind.type === 'delete') {
    return before === diff ? undefined : null
  }
  if (before === undefined || kind.move_path !== null || !diff.startsWith('@@ ')) {
    return null
  }

  try {
    return applyUpdate(before, diff)
  } catch {
    // Malformed or multi-file patches cannot establish the file's expected contents.
    return null
  }
}

class Workspace {
  private active = new Map<ChangeReport, string>()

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

    if (!contains(dir, target)) {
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
    const dir = join(this.db.dir, 'attachments', id)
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

    if (!change.verified) {
      throw Error(verifiedEditsOnly)
    }

    const conflict = 'File has changed outside this step. Your changes were kept.'
    const parent = dirname(change.path)
    const stat = lstatSync(change.path, { throwIfNoEntry: false })

    if (stat?.isSymbolicLink() || realpathSync(parent) !== parent) {
      throw Error('The file is now a symbolic link. Restore skipped.')
    }
    if (change.restored || [...this.active.values()].some((cwd) => contains(cwd, change.path))) {
      throw Error(conflict)
    }

    if (change.after === null) {
      if (stat || change.before === null) {
        throw Error(conflict)
      }
      writeFileSync(change.path, change.before, { flag: 'wx' })
    } else {
      if (!stat?.isFile() || stat.nlink !== 1 || stat.size > maxSnapshotFileBytes) {
        throw Error(conflict)
      }

      // Open without truncating so we can verify the same file we write.
      const fd = openSync(change.path, 'r+')

      try {
        const opened = fstatSync(fd)
        const bytes = Buffer.alloc(stat.size)

        if (
          opened.dev !== stat.dev ||
          opened.ino !== stat.ino ||
          opened.nlink !== 1 ||
          opened.size !== bytes.length ||
          readSync(fd, bytes, 0, bytes.length, 0) !== bytes.length ||
          !bytes.equals(Buffer.from(change.after))
        ) {
          throw Error(conflict)
        }

        // An editor can replace the path while the descriptor still points to the old file.
        // Recheck its identity and modification times before deleting or rewriting it.
        const current = lstatSync(change.path, { throwIfNoEntry: false })

        if (
          !current?.isFile() ||
          current.dev !== opened.dev ||
          current.ino !== opened.ino ||
          current.nlink !== 1 ||
          current.size !== stat.size ||
          current.mtimeMs !== stat.mtimeMs ||
          current.ctimeMs !== stat.ctimeMs ||
          realpathSync(parent) !== parent
        ) {
          throw Error(conflict)
        }

        if (change.before === null) {
          unlinkSync(change.path)
        } else {
          writeFileSync(fd, change.before)
          ftruncateSync(fd, Buffer.byteLength(change.before))
        }
      } finally {
        closeSync(fd)
      }
    }

    this.db.put('change', { ...change, restored: true })
  }

  private recordChanges(
    cwd: string,
    task: string,
    info: ChangeReport,
    before: FileSnapshot,
    after: FileSnapshot,
    edits: TurnEdits,
    folder: string,
  ) {
    const expected = new Map<string, { step: string; content: string | null | undefined }>()

    // Replay in order. A later user edit, even on a path Codex touched, invalidates restore.
    for (const [step, changes] of edits) {
      for (const change of changes) {
        let path = resolve(cwd, change.path)

        if (!contains(cwd, path)) {
          if (!contains(folder, path)) {
            continue
          }

          path = resolve(cwd, relative(folder, path))
        }

        const previous = expected.get(path)
        const content = applyEdit(previous ? previous.content : before.get(path), change)

        expected.set(path, { step, content })
      }
    }

    let count = 0

    for (const [path, { step, content }] of expected) {
      const original = before.get(path)
      const updated = after.get(path)

      // A missing entry means the path was absent. A null entry marks an existing file
      // whose contents were excluded, so we cannot safely restore it.
      if (original === updated || original === null || updated === null || content !== updated) {
        continue
      }

      if (count >= maxTrackedChanges) {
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
        verified: true,
        path,
        task,
        before: original ?? null,
        after: updated ?? null,
        diff: scrub(patch).slice(0, maxDiffLength),
      })

      const changes = info.changes.get(step) ?? []

      changes.push({ id: change, path: name })
      info.changes.set(step, changes)
      count++
    }

    info.tracking ??= verifiedEditsOnly
  }

  async track(cwd: string, task: string) {
    const root = realpathSync.native(cwd)
    const report: ChangeReport = { changes: new Map() }

    // A turn can run shell commands outside the individual patch notifications. Keep its
    // full lifetime registered so parallel edits to nested workspaces also disable restore.
    for (const [other, folder] of this.active) {
      if (contains(root, folder) || contains(folder, root)) {
        report.tracking =
          'Concurrent changes detected. Review files in your project. Automatic restore is unavailable.'
        other.tracking = report.tracking
      }
    }

    this.active.set(report, root)

    const before = report.tracking ? undefined : await projectSnapshot(root)

    return async (edits: TurnEdits) => {
      if (!this.active.has(report)) {
        return report
      }

      try {
        if (!edits.size) {
          return report
        }

        const after = before && !report.tracking ? await projectSnapshot(root) : undefined

        if (before && after && !report.tracking) {
          this.recordChanges(root, task, report, before, after, edits, cwd)
        } else {
          report.tracking ??=
            'This workspace exceeded the snapshot limits or could not be read. Inspect changes in the project.'
        }

        return report
      } finally {
        this.active.delete(report)
      }
    }
  }
}

export { exec, Workspace }

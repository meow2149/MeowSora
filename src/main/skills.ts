import { cp, lstat, mkdir, realpath, writeFile } from 'node:fs/promises'
import { basename, join, resolve, sep } from 'node:path'
import { exec } from './workspace'

const selectSkill = 'Select a folder containing SKILL.md.'
const maxDownloadBytes = 1024 * 1024

async function copySkill(from: string, target: string) {
  const folder = await realpath(from)

  if (target.startsWith(folder + sep) || !(await lstat(join(folder, 'SKILL.md'))).isFile()) {
    throw Error(selectSkill)
  }

  await cp(folder, target, {
    recursive: true,
    async filter(path) {
      if (basename(path) === '.git') {
        return false
      }

      const stat = await lstat(path)

      if (!stat.isDirectory() && !stat.isFile()) {
        throw Error('The skill contains a link or unsupported file.')
      }
      if (basename(path).toLowerCase() === 'skill.md' && path !== join(folder, 'SKILL.md')) {
        throw Error('Use the URL of a single folder containing SKILL.md.')
      }

      return true
    },
  })
}

async function cloneSkill(url: URL, staging: string) {
  const [, owner, repo, mode, branch, ...rest] = url.pathname.split('/')

  if (!owner || !repo || (mode && (!branch || !['tree', 'blob'].includes(mode)))) {
    throw Error('Choose a GitHub skill folder.')
  }

  const checkout = join(staging, 'repo')
  const parts = mode === 'blob' ? rest.slice(0, -1) : rest
  const selected = resolve(checkout, ...parts.map(decodeURIComponent))

  if (selected !== checkout && !selected.startsWith(checkout + sep)) {
    throw Error('Invalid skill path.')
  }

  try {
    await exec(
      'git',
      [
        'clone',
        '--depth=1',
        ...(branch ? ['--branch', branch] : []),
        '--',
        'https://github.com/' + owner + '/' + repo,
        checkout,
      ],
      {
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
        timeout: 90000,
      },
    )
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      throw Error('Install Git before adding or updating skills from GitHub repositories.')
    }

    throw Error('Cannot download skill from GitHub.')
  }

  if ((await realpath(selected)) !== selected) {
    throw Error('Invalid skill path.')
  }

  return selected
}

async function stageSkill(source: string, staging: string) {
  const target = join(staging, 'skill')

  if (!/^https?:/i.test(source)) {
    await copySkill(source, target)

    return target
  }

  const url = new URL(source)

  if (url.username || url.password || url.search || url.hash) {
    throw Error('Use a public URL without credentials.')
  }

  if (url.hostname === 'github.com') {
    await copySkill(await cloneSkill(url, staging), target)

    return target
  }

  const response = await fetch(url, { signal: AbortSignal.timeout(15000) })

  if (!response.ok || !response.body) {
    throw Error('Cannot download skill (HTTP ' + response.status + ').')
  }

  const chunks: Uint8Array[] = []
  let size = 0

  for await (const chunk of response.body) {
    size += chunk.byteLength

    if (size > maxDownloadBytes) {
      throw Error('SKILL.md exceeds 1 MB.')
    }

    chunks.push(chunk)
  }

  await mkdir(target)
  await writeFile(join(target, 'SKILL.md'), Buffer.concat(chunks), { mode: 0o600 })

  return target
}

export { stageSkill }

import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { basename, join, relative, sep } from 'node:path'
import { strict as assert } from 'node:assert'
import builder from 'electron-builder'
import { codexBundle } from '../../scripts/codex-bundle.ts'

const require = createRequire(import.meta.url)
const { version } = require('../../package.json')
const { Platform, Arch, build } = builder

const stage = process.argv[2]
const installer = `MeowSora-${version}-x64.exe`
const publisher = process.env.WINDOWS_PUBLISHER

assert(publisher?.trim(), 'Set WINDOWS_PUBLISHER to the signing certificate common name')

async function sha256(path) {
  const hash = createHash('sha256')

  for await (const chunk of createReadStream(path)) {
    hash.update(chunk)
  }

  return hash.digest('hex')
}

// The SignPath action runs between packaging passes. Capture the uninstaller
// before NSIS embeds it, then substitute the verified files on the second pass.
async function packageWindows() {
  const components = new Set(['MeowSora.exe', 'uninstaller.exe'])
  const codex = new Set([
    join('bin', 'codex.exe'),
    join('bin', 'codex-code-mode-host.exe'),
    join('codex-path', 'rg.exe'),
  ])

  await mkdir('dist/components', { recursive: true })

  async function sign({ path }) {
    // electron-builder calls the signing hook after copying each extra .exe.
    // Preserve the upstream binaries and signatures, including on the second pass.
    const resource = relative('dist/win-unpacked/resources', path)

    if (resource.startsWith('codex' + sep)) {
      const entry = relative('dist/win-unpacked/resources/codex', path)

      assert(codex.delete(entry), `Unexpected Codex executable: ${entry}`)

      const original = await sha256(join(codexBundle(), entry))

      assert.equal(await sha256(path), original, `Modified Codex executable: ${entry}`)

      return
    }

    const file = basename(path)

    if (file === installer) {
      return
    }

    const name = file.endsWith('.__uninstaller.exe') ? 'uninstaller.exe' : file

    assert(components.delete(name), `Unexpected signing target: ${name}`)

    if (stage === 'collect') {
      await copyFile(path, join('dist/components', name))
    } else {
      await copyFile(join('signed/components', name), path)
    }
  }

  await build({
    targets: Platform.WINDOWS.createTarget('nsis', Arch.x64),
    publish: 'never',
    config: {
      extraMetadata: { releaseChannel: version.includes('-') ? 'preview' : 'stable' },
      win: {
        signtoolOptions: {
          publisherName: publisher,
          signingHashAlgorithms: ['sha256'],
          sign,
        },
      },
      // Per-user installs do not need a third-party elevation helper.
      nsis: {
        perMachine: false,
        packElevateHelper: false,
      },
    },
  })

  assert.equal(components.size, 0, 'Missing app or uninstaller')
  assert.equal(codex.size, 0, 'Missing Codex executable')

  const feed = await readFile('dist/win-unpacked/resources/app-update.yml', 'utf8')

  assert(feed.includes(publisher), 'The updater must verify the Windows publisher')
}

async function finalize() {
  const file = join('dist', installer)

  await copyFile(join('signed/installer', installer), file)

  // Authenticode changed the bytes. Use the same blockmap writer as the pinned builder.
  const builderRequire = createRequire(require.resolve('electron-builder'))
  const { buildBlockMap } = builderRequire('app-builder-lib/out/targets/blockmap/blockmap')
  const { size, sha512 } = await buildBlockMap(file, 'gzip', file + '.blockmap')

  if (!version.includes('-')) {
    const manifest = [
      'version: ' + version,
      'files:',
      '  - url: ' + installer,
      '    sha512: ' + sha512,
      '    size: ' + size,
      'path: ' + installer,
      'sha512: ' + sha512,
      'releaseDate: ' + JSON.stringify(new Date().toISOString()),
    ]

    await writeFile('dist/latest.yml', manifest.join('\n') + '\n')
  }
}

if (stage === 'collect' || stage === 'assemble') {
  await packageWindows()
} else if (stage === 'finalize') {
  await finalize()
} else {
  throw Error('Expected collect, assemble or finalize')
}

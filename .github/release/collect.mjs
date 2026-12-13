import { strict as assert } from 'node:assert'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { copyFile, mkdir, readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { gunzipSync } from 'node:zlib'

const require = createRequire(import.meta.url)
const { version } = require('../../package.json')
const builder = createRequire(require.resolve('electron-builder'))
const yaml = createRequire(builder.resolve('app-builder-lib'))('js-yaml')

const mac = process.env.RUNNER_OS === 'macOS'
const base = 'MeowSora-' + version
const dmg = base + '-arm64.dmg'
const exe = base + '-x64.exe'
const zip = base + '-arm64.zip'

const files = [mac ? dmg : exe]
const manifest = mac ? 'latest-mac.yml' : 'latest.yml'

if (!version.includes('-')) {
  if (mac) {
    files.push(zip)
  }

  const feed = yaml.load(await readFile('dist/' + manifest, 'utf8'))

  assert.equal(feed.version, version)
  assert.equal(feed.path, mac ? zip : exe)
  assert.deepEqual(feed.files.map((f) => f.url).sort(), [...files].sort())

  for (const file of feed.files) {
    const name = file.url
    const hash = createHash('sha512')
    let size = 0

    for await (const chunk of createReadStream('dist/' + name)) {
      hash.update(chunk)
      size += chunk.length
    }

    assert.equal(file.size, size)
    assert.equal(file.sha512, hash.digest('base64'))

    if (name === feed.path) {
      assert.equal(feed.sha512, file.sha512)
    }

    const blockmap = name + '.blockmap'
    const map = JSON.parse(gunzipSync(await readFile('dist/' + blockmap)))
    const bytes = map.files.flatMap((f) => f.sizes).reduce((a, b) => a + b, 0)

    assert.equal(bytes, size, 'Blockmap size mismatch for ' + name)
    files.push(blockmap)
  }

  files.push(manifest)
}

await mkdir('dist/release', { recursive: true })

for (const file of files) {
  await copyFile('dist/' + file, 'dist/release/' + file)
}

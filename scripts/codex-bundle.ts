import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

function codexBundle() {
  const require = createRequire(import.meta.url)
  const cli = createRequire(require.resolve('@openai/codex/package.json'))
  const windows = process.platform === 'win32'
  const pkg = windows ? '@openai/codex-win32-x64' : '@openai/codex-darwin-arm64'
  const target = windows ? 'x86_64-pc-windows-msvc' : 'aarch64-apple-darwin'

  return join(dirname(cli.resolve(pkg + '/package.json')), 'vendor', target)
}

export { codexBundle }

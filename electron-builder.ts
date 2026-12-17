import type { Configuration } from 'electron-builder'
import { codexBundle } from './scripts/codex-bundle'

const config: Configuration = {
  appId: 'com.meow2149.meowsora',
  artifactName: '${productName}-${version}-${arch}.${ext}',
  files: ['out/main/**', 'out/preload/**', 'out/renderer/**'],
  extraResources: [
    {
      from: codexBundle(),
      to: 'codex',
      filter: ['bin/**', 'codex-path/**', 'codex-package.json'],
    },
    { from: 'LICENSE', to: 'licenses/MeowSora-LICENSE.txt' },
    { from: 'resources', to: 'licenses', filter: ['*-LICENSE.txt'] },
    { from: 'out/renderer/.vite/license.md', to: 'licenses/renderer.md' },
  ],
  mac: {
    category: 'public.app-category.developer-tools',
    icon: 'resources/icons/macos.icns',
    // The framework signature covers locales. Skip repeated timestamps through framework symlinks.
    signIgnore: String.raw`/Electron Framework\.framework/(?:Versions/[^/]+/)?Resources/[^/]+\.lproj/locale\.pak$`,
    extendInfo: {
      CFBundleIconName: 'macos',
    },
    extraResources: [
      {
        from: 'resources/icons',
        to: '.',
        filter: ['Assets.car', 'trayTemplate*.png'],
      },
    ],
  },
  win: {
    icon: 'resources/icons/windows.ico',
    extraResources: [{ from: 'resources/icons/windows.ico', to: 'windows.ico' }],
  },
  publish: {
    provider: 'github',
    owner: 'meowsora',
    repo: 'meowsora',
  },
}

export default config

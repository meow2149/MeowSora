import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import tailwind from '@tailwindcss/vite'

const config = defineConfig({
  main: {
    build: {
      rolldownOptions: {
        input: [
          resolve(import.meta.dirname, 'src/main/index.ts'),
          resolve(import.meta.dirname, 'src/main/worker.ts'),
        ],
      },
    },
  },
  preload: {
    build: {
      rolldownOptions: {
        output: {
          format: 'cjs',
        },
      },
    },
  },
  renderer: {
    build: { license: true },
    resolve: {
      tsconfigPaths: true,
    },
    plugins: [react(), tailwind()],
  },
})

export default config

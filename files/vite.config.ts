// files.deskconn.com: the Files app on its own, built and deployed apart from the web app, from
// this folder. Its pages, stores and the Files app itself are the web app's (src/, as @).
//   npm run files:dev | files:build
import { fileURLToPath, URL } from 'node:url'

import { defineConfig, loadEnv } from 'vite'
import vue from '@vitejs/plugin-vue'

import { appConfigDevPlugin, serviceWorkerDevPlugin } from '../vite.config'

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url))

export default defineConfig(({ mode }) => ({
  root: here('.'),
  envDir: here('..'),
  // The web app's: config.js, and the logo.
  publicDir: here('../public'),
  plugins: [
    vue(),
    appConfigDevPlugin(loadEnv(mode, here('..'), '')),
    serviceWorkerDevPlugin(`/@fs${here('../src/sw-download.ts')}`),
  ],
  // Beside the web app (5173) and the share site (5174).
  server: { port: 5175 },
  // Its own dependency cache, as the share site's: see share/vite.config.ts.
  cacheDir: here('../node_modules/.vite-files'),
  optimizeDeps: { exclude: ['@xconnio/xconn'] },
  resolve: { alias: { '@': here('../src') } },
  build: {
    outDir: here('../dist-files'),
    emptyOutDir: true,
    rollupOptions: {
      input: { main: here('index.html'), 'sw-download': here('../src/sw-download.ts') },
      output: {
        entryFileNames: (chunk) => (chunk.name === 'sw-download' ? '[name].js' : 'assets/[name]-[hash].js'),
      },
    },
  },
}))

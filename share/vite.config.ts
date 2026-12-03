// share.deskconn.com: built and deployed apart from the web app, from this folder.
//   npm run share:dev | share:build | share:test
import { fileURLToPath, URL } from 'node:url'

import { defineConfig, loadEnv, type Plugin } from 'vite'
import vue from '@vitejs/plugin-vue'

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url))

// Dev only: serve the runtime config and the service worker that nginx and the build serve.
function devPlugin(env: Record<string, string>): Plugin {
  return {
    name: 'share-dev',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/config.js', (_req, res) => {
        const config = {
          WAMP_WT_URL: env.VITE_WAMP_WT_URL ?? 'https://localhost:8082/wamp',
          WAMP_WT_CERT_URL: env.VITE_WAMP_WT_CERT_URL ?? 'http://localhost:8083/wt-cert-hash',
          WEB_APP_URL: env.VITE_WEB_APP_URL ?? 'http://localhost:5173',
        }
        res.setHeader('Content-Type', 'application/javascript; charset=utf-8')
        res.end(`window.__APP_CONFIG__ = ${JSON.stringify(config)};`)
      })
      server.middlewares.use('/sw.js', async (_req, res) => {
        const result = await server.transformRequest('/src/sw.ts')
        res.setHeader('Content-Type', 'application/javascript; charset=utf-8')
        res.end(result?.code ?? '')
      })
    },
  }
}

export default defineConfig(({ mode }) => ({
  root: here('.'),
  envDir: here('..'),
  plugins: [vue(), devPlugin(loadEnv(mode, here('..'), ''))],
  // Served on port 5174 so it runs beside the web app (5173).
  server: { port: 5174 },
  // Its own dependency cache: the default is the repo's node_modules/.vite, the web app's, and
  // each dev server would replace the other's (504 Outdated Optimize Dep).
  cacheDir: here('../node_modules/.vite-share'),
  optimizeDeps: { exclude: ['@xconnio/xconn'] },
  // @ is the web app's src: the share site signs in with its authService.
  resolve: { alias: { '@': here('../src') } },
  build: {
    outDir: here('../dist-share'),
    emptyOutDir: true,
    rollupOptions: {
      input: { main: here('index.html'), sw: here('src/sw.ts') },
      output: { entryFileNames: (chunk) => (chunk.name === 'sw' ? 'sw.js' : 'assets/[name]-[hash].js') },
    },
  },
  test: { environment: 'node', include: ['tests/**/*.test.ts'] },
}))

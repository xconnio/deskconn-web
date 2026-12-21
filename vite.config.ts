import { fileURLToPath, URL } from 'node:url'

import { defineConfig, loadEnv } from 'vite'
import { configDefaults } from 'vitest/config'
import vue from '@vitejs/plugin-vue'
import vueDevTools from 'vite-plugin-vue-devtools'
import type { Plugin } from 'vite'

import { CONFIG_DEFAULTS } from './src/config.defaults'

export function runtimeConfig(env: Record<string, string>): Record<string, string> {
  return {
    WAMP_WT_URL: env.VITE_WAMP_WT_URL ?? CONFIG_DEFAULTS.WAMP_WT_URL,
    WAMP_WT_CERT_URL: env.VITE_WAMP_WT_CERT_URL ?? CONFIG_DEFAULTS.WAMP_WT_CERT_URL,
    WAMP_REALM: env.VITE_WAMP_REALM ?? CONFIG_DEFAULTS.WAMP_REALM,
    REGISTRATION_AUTHID: env.VITE_REGISTRATION_AUTHID ?? CONFIG_DEFAULTS.REGISTRATION_AUTHID,
  }
}

export function serviceWorkerDevPlugin(entry = '/src/sw-download.ts'): Plugin {
  return {
    name: 'sw-download-dev',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/sw-download.js', async (_req, res) => {
        const result = await server.transformRequest(entry)
        if (!result) { res.statusCode = 404; res.end(); return }
        res.setHeader('Content-Type', 'application/javascript; charset=utf-8')
        res.end(result.code)
      })
    },
  }
}

export function appConfigDevPlugin(env: Record<string, string>): Plugin {
  return {
    name: 'app-config-dev',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/config.js', (_req, res) => {
        res.setHeader('Content-Type', 'application/javascript; charset=utf-8')
        res.end(`window.__APP_CONFIG__ = ${JSON.stringify(runtimeConfig(env))};`)
      })
    },
  }
}

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url))

// The web app's apps on sites of their own, files.deskconn.com (files/), terminal.deskconn.com
// (terminal/) and review.deskconn.com (review/): built and deployed apart from the web app, each
// from its folder. What they share is src/site; the rest, the apps themselves too, is the web app's
// (src/, as @).
export function siteConfig(app: 'files' | 'terminal' | 'review', port: number) {
  return defineConfig(({ mode }) => ({
    root: here(app),
    envDir: here('.'),
    // The web app's: config.js, and the logo.
    publicDir: here('public'),
    plugins: [
      vue(),
      appConfigDevPlugin(loadEnv(mode, here('.'), '')),
      serviceWorkerDevPlugin(`/@fs${here('src/sw-download.ts')}`),
    ],
    server: { port },
    // Its own dependency cache, as the share site's: see share/vite.config.ts.
    cacheDir: here(`node_modules/.vite-${app}`),
    optimizeDeps: { exclude: ['@xconnio/xconn'] },
    resolve: { alias: { '@': here('src') } },
    build: {
      outDir: here(`dist-${app}`),
      emptyOutDir: true,
      rollupOptions: {
        input: {
          main: here(`${app}/index.html`),
          // Downloads, which only the Files app has.
          ...(app === 'files' && { 'sw-download': here('src/sw-download.ts') }),
        },
        output: {
          entryFileNames: (chunk) => (chunk.name === 'sw-download' ? '[name].js' : 'assets/[name]-[hash].js'),
        },
      },
    },
  }))
}

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')

  return {
    plugins: [
      vue(),
      vueDevTools(),
      appConfigDevPlugin(env),
      serviceWorkerDevPlugin(),
    ],
    optimizeDeps: {
      exclude: ['@xconnio/xconn'],
    },
    // share/, files/, terminal/ and review/ are their own apps, with their own configs (npm run share:test).
    test: {
      exclude: [...configDefaults.exclude, 'share/**', 'files/**', 'terminal/**', 'review/**'],
    },
    resolve: {
      alias: {
        '@': fileURLToPath(new URL('./src', import.meta.url)),
      },
    },
    build: {
      rollupOptions: {
        input: {
          main: fileURLToPath(new URL('./index.html', import.meta.url)),
          'sw-download': fileURLToPath(new URL('./src/sw-download.ts', import.meta.url)),
        },
        output: {
          entryFileNames: (chunk) =>
            chunk.name === 'sw-download' ? '[name].js' : 'assets/[name]-[hash].js',
        },
      },
    },
  }
})

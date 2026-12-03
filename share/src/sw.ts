// Saves downloads to disk as they arrive: the page asks for /_dl/<id> as a download, and this
// worker answers it with bytes it pulls from the page, one chunk per pull, through a MessagePort.
// It also plays audio and video previews by byte range (/_stream/), as the web app's worker does.
import { streamFetch, streamMessage } from '@/swStream'

const sw = self as unknown as ServiceWorkerGlobalScope
const pending = new Map<string, { filename: string; size: number; port: MessagePort }>()

sw.addEventListener('install', () => void sw.skipWaiting())
sw.addEventListener('activate', (event) => event.waitUntil(sw.clients.claim()))

sw.addEventListener('message', (event) => {
  if (streamMessage(event.data, event.ports)) return
  const { type, id, filename, size } = (event.data ?? {}) as Record<string, unknown>
  const port = event.ports[0]
  if (type === 'download' && typeof id === 'string' && port) {
    pending.set(id, { filename: String(filename), size: Number(size) || 0, port })
    port.postMessage({ type: 'ready' }) // the page starts the download once this arrives
  }
})

sw.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url)
  const streamed = streamFetch(url, event.request, sw.clients)
  if (streamed) return event.respondWith(streamed)
  if (!url.pathname.startsWith('/_dl/')) return
  const download = pending.get(url.pathname.slice(5))
  if (!download) return event.respondWith(new Response('Not found', { status: 404 }))
  pending.delete(url.pathname.slice(5))
  const { port, filename, size } = download

  const body = new ReadableStream<Uint8Array>({
    pull: (controller) =>
      new Promise<void>((resolve) => {
        port.onmessage = ({ data }) => {
          if (data.type === 'chunk') controller.enqueue(new Uint8Array(data.chunk as ArrayBuffer))
          else if (data.type === 'close') controller.close()
          else controller.error(new Error(String(data.message ?? 'Download failed')))
          resolve()
        }
        port.postMessage({ type: 'pull' })
      }),
    cancel: () => port.postMessage({ type: 'cancel' }),
  })
  event.respondWith(
    new Response(body, {
      headers: {
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
        ...(size > 0 ? { 'Content-Length': String(size) } : {}),
      },
    }),
  )
})

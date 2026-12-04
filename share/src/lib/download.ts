export interface Progress {
  received: number
  total: number
}

let worker: Promise<ServiceWorker | null> | undefined

/** Registered when the page loads, so it controls the page by the time a download starts. The
 * worker that controls the page now: after a deploy a new one takes over, and the old one no
 * longer gets the page's fetches. */
export async function registerSaver(): Promise<ServiceWorker | null> {
  const first = await registered()
  return first && (navigator.serviceWorker.controller ?? first)
}

function registered(): Promise<ServiceWorker | null> {
  worker ??= (async () => {
    if (!('serviceWorker' in navigator)) return null
    // In dev it's served unbundled, with imports: a module worker then (the build inlines them).
    await navigator.serviceWorker.register('/sw.js', { scope: '/', type: import.meta.env.DEV ? 'module' : 'classic' })
    await navigator.serviceWorker.ready
    if (navigator.serviceWorker.controller) return navigator.serviceWorker.controller
    // A first visit: the worker claims the page once active.
    return new Promise<ServiceWorker | null>((resolve) => {
      const timer = setTimeout(() => resolve(null), 3000)
      navigator.serviceWorker.addEventListener(
        'controllerchange',
        () => {
          clearTimeout(timer)
          resolve(navigator.serviceWorker.controller)
        },
        { once: true },
      )
    })
  })().catch(() => null)
  return worker
}

function trigger(href: string, filename: string) {
  const a = document.createElement('a')
  a.href = href
  a.download = filename
  a.rel = 'noopener'
  document.body.append(a)
  a.click()
  a.remove()
}

// Chrome sends a link with a download attribute straight to the network, past the service worker:
// an iframe's request goes through it. The worker's answer is an attachment, so it's saved.
function fromWorker(href: string) {
  const frame = document.createElement('iframe')
  frame.hidden = true
  frame.src = href
  document.body.append(frame)
  setTimeout(() => frame.remove(), 60_000)
}

/**
 * Saves stream as filename. Through the service worker the bytes go to disk as they arrive;
 * without one (Firefox in private windows) they're held in memory and saved at the end.
 */
const SAVE_STALLED_MS = 120_000

export async function save(
  filename: string,
  size: number,
  stream: ReadableStream<Uint8Array>,
  onProgress: (p: Progress) => void,
): Promise<void> {
  const progress = { received: 0, total: size }
  const counted = stream.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        progress.received += chunk.length
        onProgress({ ...progress })
        controller.enqueue(chunk)
      },
    }),
  )

  const sw = await registerSaver()
  if (!sw) {
    const blob = await new Response(counted).blob()
    const url = URL.createObjectURL(blob)
    trigger(url, filename)
    setTimeout(() => URL.revokeObjectURL(url), 60_000)
    return
  }

  const id = crypto.randomUUID()
  const channel = new MessageChannel()
  const reader = counted.getReader()
  const done = new Promise<void>((resolve, reject) => {
    // A worker that never takes the download (or stops asking for it) fails it, not hangs it. Long
    // enough for a browser's Save As dialog.
    let watchdog = 0
    const watch = () => {
      clearTimeout(watchdog)
      watchdog = window.setTimeout(() => {
        void reader.cancel().catch(() => {})
        reject(new Error('The browser stopped taking the download. Try again.'))
      }, SAVE_STALLED_MS)
    }
    watch()
    const settle = <T,>(fn: (v: T) => void) => (v: T) => {
      clearTimeout(watchdog)
      fn(v)
    }
    resolve = settle(resolve)
    reject = settle(reject)
    channel.port1.onmessage = async ({ data }) => {
      watch()
      if (data.type === 'ready') return fromWorker(`/_dl/${id}`)
      if (data.type === 'cancel') {
        await reader.cancel().catch(() => {})
        return reject(new Error('The download was cancelled.'))
      }
      try {
        const { done, value } = await reader.read()
        if (done) {
          channel.port1.postMessage({ type: 'close' })
          resolve()
        } else {
          const chunk = value.slice().buffer
          channel.port1.postMessage({ type: 'chunk', chunk }, [chunk])
        }
      } catch (err) {
        channel.port1.postMessage({ type: 'error', message: String(err) })
        reject(err)
      }
    }
  })
  sw.postMessage({ type: 'download', id, filename, size }, [channel.port2])
  return done
}

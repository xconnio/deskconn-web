// The page side of the service worker's range streaming (swStream.ts): a <video>/<audio> gets a
// same-origin /_stream/ URL, and each byte range the browser fetches from it is read with
// readRange — over a machine's file stream in the Files app, over a share stream on the share site.

export type RangeReader = (offset: number, length: number, signal: AbortSignal) => Promise<ReadableStream<Uint8Array>>

// Bridges range-request messages coming from the stream service worker to readRange.
// Multiple range requests (e.g. a browser probing both the start and end of an
// MP4 for its moov box) can be in flight concurrently, each tagged with its own
// reqID and served by its own read.
export function startStreamBridge(port: MessagePort, readRange: RangeReader): () => void {
  const controllers = new Map<number, AbortController>()

  async function handleRangeRequest(reqID: number, offset: number, length: number) {
    const controller = new AbortController()
    controllers.set(reqID, controller)
    try {
      const stream = await readRange(offset, length, controller.signal)
      const reader = stream.getReader()
      // A seek cancels a range while it's still being opened: the abort has fired by now, and a
      // listener added after it never runs, so the whole range would be read for nothing.
      const stop = () => void reader.cancel().catch(() => {})
      if (controller.signal.aborted) stop()
      else controller.signal.addEventListener('abort', stop, { once: true })
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        const buf = value.slice().buffer
        port.postMessage({ type: 'chunk', reqID, chunk: buf }, [buf])
      }
      port.postMessage({ type: 'range-done', reqID })
    } catch (err) {
      if (!controller.signal.aborted) {
        port.postMessage({ type: 'error', reqID, message: err instanceof Error ? err.message : 'Stream failed' })
      }
    } finally {
      controllers.delete(reqID)
    }
  }

  port.onmessage = (event: MessageEvent) => {
    const data = event.data ?? {}
    if (data.type === 'range-request') { void handleRangeRequest(data.reqID, data.offset, data.length); return }
    if (data.type === 'cancel') controllers.get(data.reqID)?.abort()
  }
  port.start()

  return () => {
    for (const controller of controllers.values()) controller.abort()
    port.close()
  }
}

/** Registers a file of size bytes with the service worker sw: its URL, and what stops it. */
export function openMediaStream(
  sw: ServiceWorker,
  name: string,
  size: number,
  mimeType: string,
  readRange: RangeReader,
): { url: string; close: () => void } {
  const id = `${Date.now()}-${Math.random().toString(36).slice(2)}`
  let stopBridge = () => {}
  const register = () => {
    stopBridge()
    const mc = new MessageChannel()
    stopBridge = startStreamBridge(mc.port1, readRange)
    // To the worker controlling the page now: after a deploy it's a new one, which lost the stream.
    ;(navigator.serviceWorker.controller ?? sw).postMessage({ type: 'stream-init', id, size, mimeType }, [mc.port2])
  }
  // A service worker the browser restarted has lost the stream, and asks for it again.
  const onLost = (event: MessageEvent) => {
    if (event.data?.type === 'stream-lost' && event.data.id === id) register()
  }
  navigator.serviceWorker.addEventListener('message', onLost)
  register()
  return {
    url: `/_stream/${id}/${encodeURIComponent(name)}`,
    close: () => {
      navigator.serviceWorker.removeEventListener('message', onLost)
      stopBridge()
      ;(navigator.serviceWorker.controller ?? sw).postMessage({ type: 'stream-close', id })
    },
  }
}

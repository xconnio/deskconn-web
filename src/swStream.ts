// Range-based streaming for <video>/<audio> (and anything else that fetches by
// byte range), shared by the web app's service worker (sw-download.ts) and the
// share site's (share/src/sw.ts). The page side is utils/mediaStream.ts.
//
// Unlike downloads, a stream serves many range requests over its lifetime (one
// per <video>/<audio> byte-range fetch, including seeks). The page registers a
// stream with `stream-init` and keeps the port open; each fetch to
// /_stream/<id>/... is tagged with a request id so multiple concurrent range
// fetches (e.g. a browser probing both the start and end of an MP4 for its
// moov box) can be multiplexed over the single port without mixing up chunks.

interface StreamEntry {
  size: number
  mimeType: string
  port: MessagePort | null
  responseReady: Promise<void>
  resolveResponse: () => void
  responseResolved: boolean
  // The page was asked to register it again: asked once, however many fetches wait for it, or
  // each re-registration would close the connection the one before it just opened.
  lostAsked?: boolean
}

const streams = new Map<string, StreamEntry>()
let nextRequestID = 1

function ensureStream(id: string): StreamEntry {
  let entry = streams.get(id)
  if (entry) return entry

  let resolveResponse!: () => void
  const responseReady = new Promise<void>((resolve) => { resolveResponse = resolve })

  entry = { size: 0, mimeType: 'application/octet-stream', port: null, responseReady, resolveResponse, responseResolved: false }
  streams.set(id, entry)
  return entry
}

// Media elements routinely issue open-ended range requests ("bytes=X-",
// meaning "give me the rest of the file", including implicitly via no Range
// header at all on the very first fetch) to let the browser manage its own
// buffering — then abort well before that arrives, the moment they have
// enough buffered or seek elsewhere. Declaring the true remaining length as
// Content-Length for those promises far more than we'll ever deliver, and
// the resulting abort-before-Content-Length-is-reached is what real media
// servers avoid by capping how much an open-ended range actually returns;
// mirror that here instead of promising size - start (or the whole file)
// up front.
const OPEN_ENDED_RANGE_CAP = 8 * 1024 * 1024 // 8MB

function parseRange(rangeHeader: string | null, size: number): { start: number; length: number; partial: boolean } | null {
  if (!rangeHeader) {
    if (size <= OPEN_ENDED_RANGE_CAP) return { start: 0, length: size, partial: false }
    return { start: 0, length: OPEN_ENDED_RANGE_CAP, partial: true }
  }

  const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim())
  if (!match) return null
  const startStr = match[1] ?? ''
  const endStr = match[2] ?? ''
  if (startStr === '' && endStr === '') return null

  let start: number
  let end: number
  if (startStr === '') {
    const suffixLength = parseInt(endStr, 10)
    if (!Number.isFinite(suffixLength) || suffixLength <= 0) return null
    start = Math.max(0, size - suffixLength)
    end = size - 1
  } else {
    start = parseInt(startStr, 10)
    end = endStr === '' ? Math.min(size - 1, start + OPEN_ENDED_RANGE_CAP - 1) : parseInt(endStr, 10)
  }

  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start > end) return null
  if (size > 0 && start >= size) return null
  end = Math.min(end, size - 1)
  return { start, length: end - start + 1, partial: true }
}

/** The pages a service worker controls: told when a stream they registered is gone. */
export type StreamClients = { matchAll(): Promise<readonly { postMessage(message: unknown): void }[]> }

const settledWithin = (ready: Promise<void>, ms: number) =>
  Promise.race([ready.then(() => true), new Promise<boolean>((resolve) => setTimeout(() => resolve(false), ms))])

async function handleStreamFetch(id: string, request: Request, clients: StreamClients): Promise<Response> {
  const entry = ensureStream(id)
  // Not registered yet, or no longer: the browser stops an idle service worker, and the streams
  // with it, so a paused video's next fetch reaches a new one. The page registers it again when
  // asked; without it, the fetch fails rather than waiting forever.
  if (!(await settledWithin(entry.responseReady, 1000))) {
    if (!entry.lostAsked) {
      entry.lostAsked = true
      for (const client of await clients.matchAll()) client.postMessage({ type: 'stream-lost', id })
    }
    if (!(await settledWithin(entry.responseReady, 10_000))) {
      streams.delete(id)
      return Response.error()
    }
  }
  const port = entry.port
  if (!port) return Response.error()

  const range = parseRange(request.headers.get('Range'), entry.size)
  if (!range) {
    return new Response(null, {
      status: 416,
      headers: { 'Content-Range': `bytes */${entry.size}`, 'Accept-Ranges': 'bytes' },
    })
  }

  const reqID = nextRequestID++
  let streamController: ReadableStreamDefaultController<Uint8Array> | null = null
  let settled = false

  const onMessage = (messageEvent: MessageEvent) => {
    const data = messageEvent.data ?? {}
    if (data.reqID !== reqID) return
    if (data.type === 'chunk' && data.chunk instanceof ArrayBuffer) {
      streamController?.enqueue(new Uint8Array(data.chunk as ArrayBuffer))
      return
    }
    if (data.type === 'range-done') {
      settled = true
      port.removeEventListener('message', onMessage)
      try { streamController?.close() } catch { /* already closed */ }
      return
    }
    if (data.type === 'error') {
      settled = true
      port.removeEventListener('message', onMessage)
      streamController?.error(new Error((data.message as string) || 'Stream failed'))
    }
  }
  port.addEventListener('message', onMessage)

  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      streamController = controller
    },
    cancel() {
      if (settled) return
      settled = true
      port.removeEventListener('message', onMessage)
      port.postMessage({ type: 'cancel', reqID })
    },
  })

  port.postMessage({ type: 'range-request', reqID, offset: range.start, length: range.length })

  const headers: Record<string, string> = {
    'Content-Type': entry.mimeType,
    'Accept-Ranges': 'bytes',
    'Content-Length': String(range.length),
  }
  if (range.partial) {
    headers['Content-Range'] = `bytes ${range.start}-${range.start + range.length - 1}/${entry.size}`
  }

  return new Response(body, { status: range.partial ? 206 : 200, headers })
}

/** Handles a page's stream-init / stream-close message; false if it's neither. */
export function streamMessage(data: Record<string, unknown> | null, ports: readonly MessagePort[]): boolean {
  if (data?.type === 'stream-init') {
    const id = data.id as string
    const entry = ensureStream(id)
    const port = ports[0]
    if (!port) return true
    entry.port = port
    entry.size = typeof data.size === 'number' ? (data.size as number) : 0
    entry.mimeType = typeof data.mimeType === 'string' ? (data.mimeType as string) : entry.mimeType
    port.start()
    if (!entry.responseResolved) {
      entry.responseResolved = true
      entry.resolveResponse()
    }
    return true
  }
  if (data?.type === 'stream-close') {
    const id = data.id as string
    const entry = streams.get(id)
    entry?.port?.close()
    streams.delete(id)
    return true
  }
  return false
}

/** The response to a /_stream/<id>/<name> fetch, or null for any other URL. */
export function streamFetch(url: URL, request: Request, clients: StreamClients): Promise<Response> | null {
  if (!url.pathname.startsWith('/_stream/')) return null
  const id = url.pathname.slice('/_stream/'.length).split('/')[0] ?? ''
  return handleStreamFetch(id, request, clients)
}

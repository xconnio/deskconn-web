// Client side of deskconnd's persistent terminal protocol (com.deskconn.terminal.stream,
// see deskconn's common/terminal.go): a session runs on the machine in a worker of its
// own and outlives the stream attached to it, so a refresh or a dropped connection
// attaches to it again instead of starting a new shell. Same envelopes as shellStream.ts:
// [kind_byte] + encryptPayload(...), kind 0 control JSON, kind 1 terminal data.
import type { WampSession } from './wamp'
import { encryptedEnvelope, openRPCFeatureStream, closeFeatureStream, writeFrame, type FrameReader } from './fileStream'
import { decryptPayload } from '@/utils/encryption'

const msgControl = 0
const msgData = 1
// The machine drops an attachment after ShellIdleTimeout (30s) without traffic.
const PING_INTERVAL_MS = 10_000
const REPLY_TIMEOUT_MS = 30_000

// What a terminal is to be sent before an attachment's snapshot: cancels an interrupted
// escape sequence and turns off the input modes (mouse reporting, bracketed paste,
// application keys, ...) the snapshot only turns on if the session has them on.
export const PREPARE_SNAPSHOT = '\x18\x1b>\x1b[20l\x1b[?1;5;9;1000;1001;1002;1003;1004;1005;1006;1015;1016;2004l'

export interface TerminalRequest {
  op: 'create' | 'attach' | 'list' | 'terminate'
  session?: string
  cols?: number
  rows?: number
  dir?: string
  /** Attach: displace an attachment elsewhere. */
  takeover?: boolean
  /** Attach: an earlier attachment's token, to replace it as the same client. */
  token?: string
  /** Attach: the output offset the client has seen up to; only what it missed is restored. */
  since?: number
  /** Create: start in this session's directory. */
  prev_session?: string
}

interface ControlMsg {
  op?: string
  session?: string
  token?: string
  offset?: number
  snapshot?: number
  history_gap?: boolean
  exit_code?: number
  code?: string
  error?: string
  sessions?: TerminalSessionInfo[]
}

export interface TerminalSessionInfo {
  id: string
  command: string
  created: string
  attached: boolean
  /** A program other than the shell has the terminal. Unset if the machine can't tell
   * (Windows, or a session an older deskconnd started). */
  busy?: boolean
}

/** The machine refused a request: code is one of deskconnd's TerminalErr codes. */
export class TerminalRefusedError extends Error {
  constructor(public code: string, message: string) {
    super(message || code)
  }
}

/** How an attachment ended: the shell exited (denied: as the user's access was revoked),
 * another attachment took over, or the stream was lost with the session still running. */
export type TerminalEnd =
  | { kind: 'exit'; code: number; denied: boolean }
  | { kind: 'displaced' }
  | { kind: 'lost' }

export interface TerminalAttachment {
  session: string
  token: string
  historyGap: boolean
  /** The output offset the client has seen up to: since, to attach again. */
  readonly seen: number
  /** Starts output: a create's snapshot is left out (its terminal is new), an attach's
   * is passed on to redraw the screen and the history. */
  start(onOutput: (bytes: Uint8Array) => void, onEnd: (end: TerminalEnd) => void): void
  send(bytes: Uint8Array): void
  resize(cols: number, rows: number): void
  /** Ends this attachment, leaving the session running. */
  detach(): void
  /** Drops the stream: the machine takes it as a detach. */
  close(): void
}

function decode(frame: Uint8Array, key: Uint8Array): { kind: number; plaintext: Uint8Array } {
  const kind = frame[0]
  if (kind === undefined) throw new Error('empty message')
  return { kind, plaintext: decryptPayload(frame.slice(1), key) }
}

function readControl(reader: FrameReader, key: Uint8Array): Promise<ControlMsg> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('the machine didn\'t answer in time')), REPLY_TIMEOUT_MS)
  })
  const read = (async () => {
    const { kind, plaintext } = decode(await reader.readFrame(), key)
    if (kind !== msgControl) throw new Error('unexpected terminal reply')
    return JSON.parse(new TextDecoder().decode(plaintext)) as ControlMsg
  })()
  return Promise.race([read, timeout]).finally(() => clearTimeout(timer))
}

// Opens a stream, makes req and reads the reply; a refusal throws TerminalRefusedError.
// signal gives up on it, even while the stream is still being opened: on a session that's
// dead without having noticed, that never ends on its own.
async function request(session: WampSession, realm: string, req: TerminalRequest, signal?: AbortSignal) {
  const cancelled = new Promise<never>((_, reject) => {
    if (signal?.aborted) reject(new Error('cancelled'))
    signal?.addEventListener('abort', () => reject(new Error('cancelled')), { once: true })
  })
  cancelled.catch(() => {})
  // A stream opened late is closed by openRPCFeatureStream, as signal is aborted by then.
  const stream = await Promise.race([openRPCFeatureStream(session, realm, 'terminal', signal), cancelled])
  const control = (msg: object) =>
    encryptedEnvelope(msgControl, new TextEncoder().encode(JSON.stringify(msg)), stream.keys.encryptKey)
  const onAbort = () => closeFeatureStream(stream.raw)
  signal?.addEventListener('abort', onAbort, { once: true })
  try {
    await writeFrame(stream.writer, control(req))
    const reply = await readControl(stream.reader, stream.keys.decryptKey)
    if (reply.code || reply.error) throw new TerminalRefusedError(reply.code ?? '', reply.error ?? '')
    return { ...stream, reply, control }
  } catch (err) {
    closeFeatureStream(stream.raw)
    throw err
  } finally {
    signal?.removeEventListener('abort', onAbort)
  }
}

/** Creates a session or attaches to one (TerminalRequest op create or attach). */
export async function openTerminal(
  session: WampSession, realm: string, req: TerminalRequest, signal?: AbortSignal,
): Promise<TerminalAttachment> {
  const { writer, reader, raw, keys, reply, control } = await request(session, realm, req, signal)
  const send = (frame: Uint8Array) => { void writeFrame(writer, frame).catch(() => { /* the read loop notices */ }) }
  const offset = reply.offset ?? 0
  let snapshotLeft = reply.snapshot ?? 0
  const showSnapshot = req.op === 'attach'
  let live = 0
  let ended = false
  let pingTimer: ReturnType<typeof setInterval> | undefined
  const stop = () => {
    ended = true
    clearInterval(pingTimer)
  }

  return {
    session: reply.session ?? req.session ?? '',
    token: reply.token ?? '',
    historyGap: !!reply.history_gap,
    get seen() { return offset + live },
    start(onOutput, onEnd) {
      pingTimer = setInterval(() => send(control({ op: 'ping' })), PING_INTERVAL_MS)
      const end = (e: TerminalEnd) => {
        if (ended) return
        stop()
        closeFeatureStream(raw)
        onEnd(e)
      }
      void (async () => {
        try {
          while (!ended) {
            // A frame that doesn't decrypt is a broken stream: skipping it would throw the
            // output offset off, so it's lost, and attached again from what was shown.
            const msg = decode(await reader.readFrame(), keys.decryptKey)
            if (msg.kind === msgData) {
              const n = Math.min(snapshotLeft, msg.plaintext.length)
              snapshotLeft -= n
              live += msg.plaintext.length - n
              const shown = showSnapshot ? msg.plaintext : msg.plaintext.subarray(n)
              if (shown.length) onOutput(shown)
              continue
            }
            const ctl = JSON.parse(new TextDecoder().decode(msg.plaintext)) as ControlMsg
            if (ctl.op === 'exit') return end({ kind: 'exit', code: ctl.exit_code ?? 0, denied: ctl.code === 'denied' })
            if (ctl.op === 'displaced') return end({ kind: 'displaced' })
          }
        } catch {
          end({ kind: 'lost' })
        }
      })()
    },
    send: (bytes) => send(encryptedEnvelope(msgData, bytes, keys.encryptKey)),
    resize: (cols, rows) => send(control({ op: 'size', cols, rows })),
    detach() {
      if (ended) return
      stop()
      // The machine closes the stream once the session has let go of it; dropping it
      // right after works too (it's then a detach anyway), so don't wait on it.
      void writeFrame(writer, control({ op: 'detach' })).catch(() => {}).finally(() => closeFeatureStream(raw))
    },
    close() {
      stop()
      closeFeatureStream(raw)
    },
  }
}

/** A deskconnd without persistent sessions refusing the stream (its message is in
 * ApplicationError's args, which only toString() shows). */
export function isUnsupported(err: unknown): boolean {
  return /no_such_procedure|not a stream endpoint/i.test(String(err))
}

/** Ends a session and its processes. */
export async function terminateTerminal(session: WampSession, realm: string, id: string): Promise<void> {
  const { raw } = await request(session, realm, { op: 'terminate', session: id })
  closeFeatureStream(raw)
}

/** The caller's sessions on the machine. */
export async function listTerminals(
  session: WampSession, realm: string, signal?: AbortSignal,
): Promise<TerminalSessionInfo[]> {
  const { raw, reply } = await request(session, realm, { op: 'list' }, signal)
  closeFeatureStream(raw)
  return reply.sessions ?? []
}

// A session's last attachment's token, kept for this browser tab only (sessionStorage
// survives a refresh, not other tabs): with it, a refresh replaces its own attachment the
// machine hasn't noticed is gone yet, while another tab or browser has to take it over.
const TOKEN_PREFIX = 'terminal_token_'

export function savedToken(id: string): string {
  return sessionStorage.getItem(TOKEN_PREFIX + id) ?? ''
}

export function saveToken(id: string, token: string) {
  if (token) sessionStorage.setItem(TOKEN_PREFIX + id, token)
  else sessionStorage.removeItem(TOKEN_PREFIX + id)
}

/** Forgets every saved token, on signing out. */
export function forgetTokens() {
  for (let i = sessionStorage.length - 1; i >= 0; i--) {
    const key = sessionStorage.key(i)
    if (key?.startsWith(TOKEN_PREFIX)) sessionStorage.removeItem(key)
  }
}

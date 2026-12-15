import { afterEach, describe, expect, it, vi } from 'vitest'
import { Terminal } from '@xterm/headless'

import type { FrameReader } from '../fileStream'
import { decryptPayload } from '@/utils/encryption'
import {
  openTerminal, terminateTerminal, listTerminals, TerminalRefusedError, PREPARE_SNAPSHOT,
  saveToken, savedToken, forgetTokens, isUnsupported, type TerminalEnd,
} from '../terminalStream'
import { ApplicationError } from '@xconnio/xconn'
import type { WampSession } from '../wamp'

// A machine keeping persistent sessions as deskconnd does (common/terminal.go), over
// in-memory streams: a session's output is what was typed into it; its snapshot is
// "<snap since=N>" followed by that output since N.
const machine = vi.hoisted(() => ({
  sessions: new Map<string, { output: string; token: string; send: ((kind: number, msg: object | string) => void) | null }>(),
  nextId: 1,
  // Every stream the client opens: drop() loses it, as a network change does.
  streams: [] as Array<{ drop: () => void }>,
  // A session dead without having noticed: opening a stream on it never answers.
  hang: false,
}))

// Node has no sessionStorage.
const store = new Map<string, string>()
vi.stubGlobal('sessionStorage', {
  get length() { return store.size },
  key: (i: number) => [...store.keys()][i] ?? null,
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => store.set(k, v),
  removeItem: (k: string) => store.delete(k),
})

const toServer = new Uint8Array(32).fill(1)
const toClient = new Uint8Array(32).fill(2)
const enc = new TextEncoder()
const dec = new TextDecoder()

vi.mock('../fileStream', async (importOriginal) => {
  const orig = await importOriginal<typeof import('../fileStream')>()
  return {
    ...orig,
    openRPCFeatureStream: async (_s: unknown, _r: string, op: string) => {
      expect(op).toBe('terminal')
      if (machine.hang) return new Promise(() => {})
      const up = new TransformStream<Uint8Array, Uint8Array>()
      const down = new TransformStream<Uint8Array, Uint8Array>()
      const serverWriter = down.writable.getWriter()
      const serverReader = new orig.FrameReader(up.readable.getReader())
      const raw = { readable: down.readable, writable: up.writable }
      let open = true
      machine.streams.push({ drop: () => { open = false; void serverWriter.abort().catch(() => {}) } })
      const send = (kind: number, msg: object | string) => {
        if (!open) return
        const bytes = typeof msg === 'string' ? enc.encode(msg) : enc.encode(JSON.stringify(msg))
        void orig.writeFrame(serverWriter, orig.encryptedEnvelope(kind, bytes, toClient)).catch(() => {})
      }
      void serve(serverReader, send, () => { open = false; void serverWriter.close().catch(() => {}) })
      return {
        writer: up.writable.getWriter(),
        reader: new orig.FrameReader(down.readable.getReader()),
        raw,
        keys: { encryptKey: toServer, decryptKey: toClient },
      }
    },
    closeFeatureStream: (raw: { readable: ReadableStream; writable: WritableStream }) => {
      void raw.readable.cancel().catch(() => {})
    },
  }
})

async function serve(reader: FrameReader, send: (kind: number, msg: object | string) => void, close: () => void) {
  const recv = async () => {
    const frame = await reader.readFrame()
    return { kind: frame[0], body: dec.decode(decryptPayload(frame.slice(1), toServer)) }
  }
  const req = JSON.parse((await recv()).body)
  let id: string = req.session
  if (req.op === 'list') {
    send(0, { sessions: [...machine.sessions.keys()].map((id) => ({ id, attached: !!machine.sessions.get(id)!.send })) })
    return close()
  }
  if (req.op === 'terminate') {
    const s = machine.sessions.get(id)
    if (!s) return send(0, { code: 'not_found', error: 'no such session' })
    machine.sessions.delete(id)
    s.send?.(0, { op: 'exit', exit_code: 0 })
    send(0, { session: id })
    return close()
  }
  if (req.op === 'create') {
    id = `s${machine.nextId++}`
    machine.sessions.set(id, { output: '', token: '', send: null })
  }
  const s = machine.sessions.get(id)
  if (!s) return send(0, { code: 'not_found', error: 'no such session' })
  if (s.send && !req.takeover && req.token !== s.token) return send(0, { code: 'attached', error: 'attached elsewhere' })
  s.send?.(0, { op: 'displaced' })
  s.token = `t${machine.nextId++}`
  s.send = send
  const since = req.since ?? 0
  const snapshot = `<snap since=${since}>` + s.output.slice(since)
  send(0, { session: id, token: s.token, offset: s.output.length, snapshot: snapshot.length })
  send(1, snapshot)
  for (;;) {
    let msg: { kind: number | undefined; body: string }
    try { msg = await recv() } catch { break }
    if (msg.kind === 1) {
      s.output += msg.body
      send(1, msg.body)
    } else if (JSON.parse(msg.body).op === 'detach') {
      break
    }
  }
  if (s.send === send) s.send = null
  close()
}

const session = {} as WampSession

async function open(req: Parameters<typeof openTerminal>[2]) {
  const conn = await openTerminal(session, 'realm', req)
  const out: string[] = []
  const ends: TerminalEnd[] = []
  conn.start((b) => out.push(dec.decode(b)), (e) => ends.push(e))
  return { conn, out, ends, text: () => out.join('') }
}

const settle = () => new Promise((r) => setTimeout(r, 20))

afterEach(() => {
  machine.sessions.clear()
  machine.streams = []
})

describe('terminal sessions', () => {
  it('creates a new session per request, without showing a new terminal a snapshot', async () => {
    const a = await open({ op: 'create', cols: 80, rows: 24 })
    const b = await open({ op: 'create', cols: 80, rows: 24 })
    expect(a.conn.session).not.toBe(b.conn.session)
    a.conn.send(enc.encode('echo hi'))
    await settle()
    expect(a.text()).toBe('echo hi')
    expect(a.conn.seen).toBe(7)
    expect(b.text()).toBe('')
  })

  it('refresh: attaches again to the same session, with its token, while the old attachment is still up', async () => {
    const a = await open({ op: 'create' })
    a.conn.send(enc.encode('top'))
    await settle()
    saveToken(a.conn.session, a.conn.token)

    // A reloaded page: the machine hasn't noticed the old stream is gone yet.
    const b = await open({ op: 'attach', session: a.conn.session, token: savedToken(a.conn.session) })
    await settle()
    expect(b.conn.session).toBe(a.conn.session)
    // An empty terminal: the whole history is restored.
    expect(b.text()).toBe('<snap since=0>top')
    expect(b.conn.seen).toBe(3)
    expect(a.ends).toEqual([{ kind: 'displaced' }])
  })

  it('takeover: refuses a session attached elsewhere unless asked to take it over', async () => {
    const a = await open({ op: 'create' })
    const attach = openTerminal(session, 'realm', { op: 'attach', session: a.conn.session })
    await expect(attach).rejects.toBeInstanceOf(TerminalRefusedError)
    await expect(attach).rejects.toMatchObject({ code: 'attached' })

    const b = await open({ op: 'attach', session: a.conn.session, takeover: true })
    await settle()
    expect(a.ends).toEqual([{ kind: 'displaced' }])
    b.conn.send(enc.encode('x'))
    await settle()
    expect(b.text()).toContain('x')
    expect(a.text()).toBe('')
  })

  it('reconnect: a lost stream reports lost; attaching with since restores only what was missed', async () => {
    const a = await open({ op: 'create' })
    a.conn.send(enc.encode('make'))
    await settle()
    const seen = a.conn.seen
    machine.streams.at(-1)!.drop()
    await settle()
    expect(a.ends).toEqual([{ kind: 'lost' }])

    // Output meanwhile, e.g. from another transport's attachment.
    machine.sessions.get(a.conn.session)!.output += ' done'
    const b = await open({ op: 'attach', session: a.conn.session, token: a.conn.token, since: seen })
    await settle()
    expect(b.text()).toBe('<snap since=4> done')
    expect(b.conn.seen).toBe(9)
  })

  it('detach leaves the session running; terminate ends it', async () => {
    const a = await open({ op: 'create' })
    const id = a.conn.session
    a.conn.detach()
    await settle()
    expect(a.ends).toEqual([])
    expect(await listTerminals(session, 'realm')).toEqual([{ id, attached: false }])

    const b = await open({ op: 'attach', session: id })
    await terminateTerminal(session, 'realm', id)
    await settle()
    expect(b.ends).toEqual([{ kind: 'exit', code: 0, denied: false }])
    await expect(openTerminal(session, 'realm', { op: 'attach', session: id })).rejects.toMatchObject({ code: 'not_found' })
  })

  it('tells a deskconnd without persistent sessions, for a plain shell instead', () => {
    expect(isUnsupported(new ApplicationError('wamp.error.no_such_procedure'))).toBe(true)
    expect(isUnsupported(new ApplicationError('com.deskconn.error.not_authorized', { args: ['not a stream endpoint'] }))).toBe(true)
    expect(isUnsupported(new TerminalRefusedError('failed', 'the shell didn\'t start'))).toBe(false)
  })

  it('gives up on a request stuck on a dead session once told to', async () => {
    machine.hang = true
    const abort = new AbortController()
    const attach = openTerminal(session, 'realm', { op: 'attach', session: 's1' }, abort.signal)
    const list = listTerminals(session, 'realm', abort.signal)
    abort.abort()
    await expect(attach).rejects.toThrow('cancelled')
    await expect(list).rejects.toThrow('cancelled')
    machine.hang = false
  })

  it('forgets saved tokens on sign-out', () => {
    saveToken('s1', 't1')
    sessionStorage.setItem('unrelated', 'x')
    forgetTokens()
    expect(savedToken('s1')).toBe('')
    expect(sessionStorage.getItem('unrelated')).toBe('x')
  })
})

// Snapshots deskconnd's terminal.screen makes (internal/terminal/snapshot.go) for a 20x5
// terminal, shown on xterm.js's parser as TerminalPanel shows them.
const fixtures = {
  reconnect: {
    raw1: 'bGluZSAxDQpsaW5lIDINCmxpbmUgMw0KbGluZSA0DQpsaW5lIDUNCmxpbmUgNg0KG1szMW1yZWQbWzBtICQg',
    raw2: 'bHMNCmxpbmUgNw0KbGluZSA4DQobWz8yMDA0aBtbPzFoG1sxOzMybWdyZWVuG1swbSAkIBtbMzs1SA==',
    snapshot: 'G1swbRtbPzEwNDlsG1tyG1s/NmwbWz83aBtbNGwbKEIbKUIPG1tIG1sySmxpbmUgMw0KbGluZSA0DQpsaW5lIDUNCmxpbmUgNg0KG1swOzMxbXJlZBtbMG0gJCBscw0KbGluZSA3DQpsaW5lIDgNChtbMDsxOzMybWdyZWVuG1swbSAkIBtbMG0bWz8xaBtbPzIwMDRoG1szOzVIG1swbRtbPzI1aA==',
    full: 'G1swbRtbPzEwNDlsG1tyG1s/NmwbWz83aBtbNGwbKEIbKUIPG1tIG1sySmxpbmUgMQ0KbGluZSAyDQpsaW5lIDMNCmxpbmUgNA0KbGluZSA1DQpsaW5lIDYNChtbMDszMW1yZWQbWzBtICQgbHMNCmxpbmUgNw0KbGluZSA4DQobWzA7MTszMm1ncmVlbhtbMG0gJCAbWzBtG1s/MWgbWz8yMDA0aBtbMzs1SBtbMG0bWz8yNWg=',
  },
  alt: {
    raw: 'b25lDQp0d28NCnRocmVlDQokIHRvcA0KG1s/MTA0OWgbWz8xMDAwaBtbPzEwMDZoG1tIG1sySlRPUBtbMjszSGNwdSA1JRtbNDs3SA==',
    full: 'G1swbRtbPzEwNDlsG1tyG1s/NmwbWz83aBtbNGwbKEIbKUIPG1tIG1sySm9uZQ0KdHdvDQp0aHJlZQ0KJCB0b3ANChtbMG0bWzU7MUgbWzBtG1s/MTA0OWgbW0gbWzJKG1sxOzFIVE9QG1syOzFIICBjcHUgNSUbWzM7MUgbWzQ7MUgbWzU7MUgbWz8xMDAwaBtbPzEwMDZoG1s0OzdIG1swbRtbPzI1aA==',
  },
}

const bytes = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))

function term() {
  // TerminalPanel's options that bear on what's drawn.
  return new Terminal({ cols: 20, rows: 5, scrollback: 10000, convertEol: true, allowProposedApi: true })
}

const write = (t: Terminal, data: string | Uint8Array) => new Promise<void>((r) => t.write(data, r))

// Everything a terminal shows: its scrollback and screen, its cursor and its modes.
function state(t: Terminal) {
  const b = t.buffer.active
  const lines: string[] = []
  for (let y = 0; y < b.length; y++) lines.push(b.getLine(y)!.translateToString(true))
  while (lines.at(-1) === '') lines.pop()
  return { type: b.type, lines, cursor: [b.cursorX, b.cursorY], modes: { ...t.modes } }
}

describe('terminal display restoration', () => {
  it('reconnect: the client shows what one that never lost the connection does', async () => {
    const f = fixtures.reconnect
    const continuous = term()
    await write(continuous, bytes(f.raw1))
    await write(continuous, bytes(f.raw2))

    const client = term()
    await write(client, bytes(f.raw1))
    // Left on by a program that has since exited: the snapshot doesn't turn it back on.
    await write(client, '\x1b[?1000h\x1b[?1h')
    await write(client, PREPARE_SNAPSHOT)
    await write(client, bytes(f.snapshot))

    expect(state(client)).toEqual(state(continuous))
    expect(client.modes.bracketedPasteMode).toBe(true)
    expect(client.modes.mouseTrackingMode).toBe('none')
  })

  it('refresh: a new terminal gets the history, the screen, the cursor and the modes', async () => {
    const f = fixtures.reconnect
    const continuous = term()
    await write(continuous, bytes(f.raw1))
    await write(continuous, bytes(f.raw2))

    const client = term()
    await write(client, PREPARE_SNAPSHOT)
    await write(client, bytes(f.full))
    expect(state(client)).toEqual(state(continuous))
    // Live output goes on from there as it would have.
    await write(continuous, 'more\r\nand more\r\n')
    await write(client, 'more\r\nand more\r\n')
    expect(state(client)).toEqual(state(continuous))
  })

  it('refresh: a full-screen program comes back on the alternate screen, the shell under it', async () => {
    const f = fixtures.alt
    const continuous = term()
    await write(continuous, bytes(f.raw))

    const client = term()
    await write(client, PREPARE_SNAPSHOT)
    await write(client, bytes(f.full))
    expect(state(client)).toEqual(state(continuous))
    expect(client.buffer.active.type).toBe('alternate')
    expect(client.modes.mouseTrackingMode).toBe('vt200')

    // The program exits: the shell's screen is as it was.
    await write(continuous, '\x1b[?1049l')
    await write(client, '\x1b[?1049l')
    expect(state(client)).toEqual(state(continuous))
  })
})

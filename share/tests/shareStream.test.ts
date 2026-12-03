import { describe, expect, it } from 'vitest'

import type { Session } from '../src/lib/connection'
import {
  base64,
  clientSigned,
  decrypt,
  deriveKey,
  encrypt,
  fromBase64,
  keyPair,
  serverSigned,
  sharedSecret,
  sign,
  signingKeyPair,
  verify,
  concat,
} from '../src/lib/shareCrypto'
import { openShare, ShareError, type ShareContent, type ShareEntry } from '../src/lib/shareStream'

// Bytes queued for a reader, as one end of an RPC stream.
class Pipe {
  private chunks: Uint8Array[] = []
  private waiting: ((c: Uint8Array | undefined) => void) | null = null
  closed = false
  push(chunk: Uint8Array | undefined) {
    if (this.waiting) {
      const w = this.waiting
      this.waiting = null
      w(chunk)
    } else if (chunk) this.chunks.push(chunk)
    else this.closed = true
  }
  read(): Promise<Uint8Array | undefined> {
    if (this.chunks.length) return Promise.resolve(this.chunks.shift())
    if (this.closed) return Promise.resolve(undefined)
    return new Promise((resolve) => (this.waiting = resolve))
  }
}

// The daemon's side of com.deskconn.share.open (deskconn internal/userd/share.go), over Pipes.
function fakeMachine(
  content: ShareContent,
  files: Record<string, Uint8Array>,
  opts: {
    contentKey?: Uint8Array
    machineKey?: { privateKey: string }
    recipientKey?: string
    refuse?: string
    folders?: Record<string, ShareEntry[]>
    thumbnails?: Record<string, string>
  },
) {
  const toClient = new Pipe()
  const toServer = new Pipe()
  let buffer = new Uint8Array(0)
  const readFrame = async () => {
    for (;;) {
      if (buffer.length >= 4) {
        const n = new DataView(buffer.buffer, buffer.byteOffset).getUint32(0)
        if (buffer.length >= 4 + n) {
          const frame = buffer.slice(4, 4 + n)
          buffer = buffer.slice(4 + n)
          return frame
        }
      }
      const chunk = await toServer.read()
      if (!chunk) return null
      buffer = concat(buffer, chunk) as Uint8Array<ArrayBuffer>
    }
  }
  // Frames split across writes, as a network delivers them.
  const writeFrame = (data: Uint8Array) => {
    const frame = new Uint8Array(4 + data.length)
    new DataView(frame.buffer).setUint32(0, data.length)
    frame.set(data, 4)
    const cut = Math.min(3, frame.length)
    toClient.push(frame.slice(0, cut))
    toClient.push(frame.slice(cut))
  }
  const json = (v: unknown) => new TextEncoder().encode(JSON.stringify(v))

  const served = (async () => {
    const hello = JSON.parse(new TextDecoder().decode((await readFrame())!))
    if (opts.refuse) return writeFrame(json({ error: opts.refuse, message: 'no' }))
    const clientPublic = fromBase64(hello.public_key)
    if (opts.recipientKey) {
      const ok =
        hello.client_key === opts.recipientKey &&
        verify(fromBase64(hello.client_signature), clientSigned(hello.share_id, clientPublic), opts.recipientKey)
      if (!ok) return writeFrame(json({ error: 'wamp.error.not_authorized' }))
    }
    const ours = keyPair()
    const shared = sharedSecret(ours.privateKey, clientPublic)
    const secret = opts.contentKey ? concat(shared, opts.contentKey) : shared
    const send = await deriveKey(secret, 'backendToFrontend')
    const receive = await deriveKey(secret, 'frontendToBackend')
    const reply: Record<string, string> = { public_key: base64(ours.publicKey) }
    if (opts.machineKey) {
      reply.signature = base64(sign(serverSigned(hello.share_id, clientPublic, ours.publicKey), opts.machineKey.privateKey))
    }
    writeFrame(json(reply))
    writeFrame(encrypt(json(content), send))
    for (;;) {
      const frame = await readFrame()
      if (!frame) return
      const req = JSON.parse(new TextDecoder().decode(decrypt(frame, receive)))
      if (req.op === 'list') {
        const entries = opts.folders?.[req.rel_path]
        if (!entries) {
          writeFrame(encrypt(json({ ok: false, error: 'not in the shared folder' }), send))
          continue
        }
        // Streamed: one entry per batch here, to see batches add up.
        writeFrame(encrypt(json({ ok: true }), send))
        for (const entry of entries) writeFrame(encrypt(json({ entries: [entry] }), send))
        writeFrame(encrypt(json({ done: true }), send))
        continue
      }
      if (req.op === 'thumbnails') {
        writeFrame(encrypt(json({ ok: true }), send))
        for (const path of req.paths as string[]) {
          const thumbnail = opts.thumbnails?.[path]
          if (thumbnail) writeFrame(encrypt(json({ rel_path: path, thumbnail }), send))
        }
        writeFrame(encrypt(json({ done: true }), send))
        continue
      }
      const file = files[req.rel_path]
      if (!file) {
        writeFrame(encrypt(json({ ok: false, error: 'not in the shared folder' }), send))
        continue
      }
      writeFrame(encrypt(json({ ok: true }), send))
      const bytes = file.slice(req.offset ?? 0, (req.offset ?? 0) + (req.length ?? 0))
      for (let i = 0; i < bytes.length; i += 4) writeFrame(encrypt(bytes.slice(i, i + 4), send))
    }
  })()

  const stream = {
    read: () => toClient.read(),
    write: async (data: Uint8Array) => toServer.push(data),
    writeEof: async () => toServer.push(undefined),
    close: async () => {
      toServer.push(undefined)
      toClient.push(undefined)
    },
  }
  const session = {
    call: () => ({ send: async () => ({ argStream: async () => stream }) }),
  } as unknown as Session
  return { session, served }
}

const text = (s: string) => new TextEncoder().encode(s)
const contentKey = new Uint8Array(32).fill(9)

describe('openShare', () => {
  it('downloads a public file', async () => {
    const data = text('the quick brown fox')
    const { session } = fakeMachine({ content_type: 'file', name: 'fox.txt', size: data.length }, { 'fox.txt': data }, { contentKey })
    const share = await openShare(session, 'id', { contentKey })
    expect(share.content.name).toBe('fox.txt')
    const stream = share.read(share.content.name, 0, share.content.size)
    expect(new Uint8Array(await new Response(stream).arrayBuffer())).toEqual(data)
  })

  it('refuses a public share opened without its content key', async () => {
    const { session } = fakeMachine({ content_type: 'file', name: 'f', size: 0 }, {}, { contentKey })
    await expect(openShare(session, 'id', { contentKey: new Uint8Array(32) })).rejects.toMatchObject({ uri: 'invalid_link' })
  })

  it('browses a folder one folder at a time, and reads its files', async () => {
    const files = { 'docs/a.txt': text('alpha'), 'docs/sub/b.txt': text('bravo bravo') }
    const folders = {
      docs: [
        { rel_path: 'docs/a.txt', size: 5, mode: 0o644, is_dir: false },
        { rel_path: 'docs/sub', size: 0, mode: 0o755, is_dir: true },
      ],
      'docs/sub': [{ rel_path: 'docs/sub/b.txt', size: 11, mode: 0o644, is_dir: false }],
    }
    const content: ShareContent = { content_type: 'folder', name: 'docs', size: 16 }
    const thumbnails = { 'docs/a.txt': 'AAAA' }
    const { session } = fakeMachine(content, files, { contentKey, folders, thumbnails })
    const share = await openShare(session, 'id', { contentKey })
    const listed = async (relPath: string) => {
      const batches: ShareEntry[][] = []
      await share.list(relPath, (batch) => batches.push(batch))
      return batches
    }
    // As the machine reads the folder, batch by batch.
    expect(await listed('docs')).toEqual(folders.docs.map((entry) => [entry]))
    expect((await listed('docs/sub')).flat()).toEqual(folders['docs/sub'])
    const b = await new Response(share.read('docs/sub/b.txt', 0, 11)).text()
    expect(b).toBe('bravo bravo')
    // After a read, the stream still lists, and gives thumbnails as they come.
    expect((await listed('docs')).flat()).toEqual(folders.docs)
    const got: [string, string][] = []
    await share.thumbnails(['docs/a.txt', 'docs/sub'], (path, jpeg) => got.push([path, jpeg]))
    expect(got).toEqual([['docs/a.txt', 'AAAA']])
    await expect(listed('docs/..')).rejects.toThrow('not in the shared folder')
  })

  it('reads a range the machine refuses as an error', async () => {
    const { session } = fakeMachine({ content_type: 'folder', name: 'd', size: 0 }, {}, { contentKey })
    const share = await openShare(session, 'id', { contentKey })
    await expect(new Response(share.read('d/../x', 0, 3)).arrayBuffer()).rejects.toThrow('not in the shared folder')
  })

  it('signs for a named user and checks the machine', async () => {
    const login = signingKeyPair()
    const machine = signingKeyPair()
    const secret: ShareContent = { content_type: 'secret', name: 'wifi', size: 0, secret: 'hunter2' }
    const ok = fakeMachine(secret, {}, { machineKey: machine, recipientKey: login.publicKey })
    const share = await openShare(ok.session, 'id', { login, machinePublicKey: machine.publicKey })
    expect(share.content.secret).toBe('hunter2')

    const impostor = fakeMachine(secret, {}, { machineKey: signingKeyPair(), recipientKey: login.publicKey })
    await expect(openShare(impostor.session, 'id', { login, machinePublicKey: machine.publicKey })).rejects.toMatchObject({
      uri: 'invalid_signature',
    })

    const stranger = fakeMachine(secret, {}, { machineKey: machine, recipientKey: signingKeyPair().publicKey })
    await expect(openShare(stranger.session, 'id', { login, machinePublicKey: machine.publicKey })).rejects.toMatchObject({
      uri: 'wamp.error.not_authorized',
    })
  })

  it('passes on the machine’s refusal', async () => {
    const { session } = fakeMachine({ content_type: 'file', name: 'f', size: 0 }, {}, { refuse: 'io.xconn.error.share_exhausted' })
    const err = await openShare(session, 'id', { contentKey }).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ShareError)
    expect((err as ShareError).uri).toBe('io.xconn.error.share_exhausted')
  })
})

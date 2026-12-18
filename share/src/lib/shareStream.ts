// com.deskconn.share.open, the downloader's side (deskconn-share's SPEC.md, "Daemon"). The
// machine sends the content itself; the router only relays ciphertext it can't read.
import type { Session } from './connection'
import {
  base64,
  clientSigned,
  decrypt,
  encrypt,
  fromBase64,
  keyPair,
  serverSigned,
  sharedSecret,
  sign,
  streamKeys,
  verify,
  type StreamKeys,
} from './shareCrypto'

type RPCStream = Awaited<ReturnType<Awaited<ReturnType<ReturnType<Session['call']>['send']>>['argStream']>>

/** One entry of a shared folder. rel_path starts with the folder's name, as reads take it. */
export interface ShareEntry {
  rel_path: string
  size: number
  mode: number
  is_dir: boolean
}

export interface ShareContent {
  content_type: 'file' | 'folder' | 'secret'
  name: string
  size: number
  secret?: string
  /** Keys of the secret's KEY=value lines whose values the sender lets show at once. */
  visible?: string[]
}

/** At most this many paths per thumbnails request. */
export const MAX_THUMBNAILS = 100

interface Streamed {
  entries?: ShareEntry[]
  rel_path?: string
  thumbnail?: string
  done?: boolean
  error?: string
}

/** A refusal from the machine or the share service: uri is the WAMP error URI. */
export class ShareError extends Error {
  constructor(
    readonly uri: string,
    message?: string,
  ) {
    super(message || uri)
  }
}

/** How the downloader proves it may open the share. */
export type ShareProof =
  | { contentKey: Uint8Array }
  | { login: { privateKey: string; publicKey: string }; machinePublicKey: string }

const HANDSHAKE_TIMEOUT = 15_000
const MAX_FRAME = 16 * 1024 * 1024
const encoder = new TextEncoder()
const decoder = new TextDecoder()

class Frames {
  // What's arrived and not yet read, as it arrived: joined only into the bytes a read takes, so
  // a big frame's chunks are each copied once, not the whole buffer again on every chunk.
  private chunks: Uint8Array[] = []
  private buffered = 0

  constructor(private readonly stream: RPCStream) {}

  private async fill(n: number) {
    while (this.buffered < n) {
      const chunk = await this.stream.read()
      if (!chunk) throw new ShareError('stream_closed', 'The connection to the machine closed.')
      this.chunks.push(chunk)
      this.buffered += chunk.length
    }
  }

  // The next n buffered bytes (fill(n) first).
  private take(n: number): Uint8Array {
    const first = this.chunks[0]!
    if (first.length >= n) {
      const taken = first.subarray(0, n)
      if (first.length === n) this.chunks.shift()
      else this.chunks[0] = first.subarray(n)
      this.buffered -= n
      return taken
    }
    const taken = new Uint8Array(n)
    let at = 0
    while (at < n) {
      const chunk = this.chunks[0]!
      const part = chunk.subarray(0, n - at)
      taken.set(part, at)
      at += part.length
      if (part.length === chunk.length) this.chunks.shift()
      else this.chunks[0] = chunk.subarray(part.length)
    }
    this.buffered -= n
    return taken
  }

  async read(): Promise<Uint8Array> {
    await this.fill(4)
    const header = this.take(4)
    const length = new DataView(header.buffer, header.byteOffset, 4).getUint32(0)
    if (length > MAX_FRAME) throw new ShareError('invalid_frame', 'The machine sent a frame too large.')
    await this.fill(length)
    return this.take(length)
  }

  write(data: Uint8Array): Promise<void> {
    const frame = new Uint8Array(4 + data.length)
    new DataView(frame.buffer).setUint32(0, data.length)
    frame.set(data, 4)
    return this.stream.write(frame)
  }
}

function withTimeout<T>(promise: Promise<T>, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new ShareError('timeout', message)), HANDSHAKE_TIMEOUT)
  })
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}

export class OpenShare {
  constructor(
    private readonly stream: RPCStream,
    private readonly frames: Frames,
    private readonly keys: StreamKeys,
    readonly content: ShareContent,
  ) {}

  /**
   * The entries of one folder in a shared folder (relPath: the folder's name, or an entry's),
   * given to onEntries in batches as the machine reads the folder.
   */
  list(relPath: string, onEntries: (entries: ShareEntry[]) => void): Promise<void> {
    return this.streamed({ op: 'list', rel_path: relPath }, (m) => m.entries && onEntries(m.entries))
  }

  /**
   * Thumbnails (base64 JPEG) of the images, videos and PDFs among relPaths, at most
   * MAX_THUMBNAILS, given to onThumbnail as the machine makes them. A share with a download limit
   * has none (the machine refuses: they'd show its files for free).
   */
  thumbnails(relPaths: string[], onThumbnail: (relPath: string, jpeg: string) => void): Promise<void> {
    return this.streamed({ op: 'thumbnails', paths: relPaths }, (m) => {
      if (m.rel_path && m.thumbnail) onThumbnail(m.rel_path, m.thumbnail)
    })
  }

  // A request answered {ok}, then messages until one is done.
  private async streamed(request: object, onMessage: (message: Streamed) => void): Promise<void> {
    await this.frames.write(encrypt(encoder.encode(JSON.stringify(request)), this.keys.encryptKey))
    const answer = this.decode<{ ok: boolean; error?: string }>(
      await withTimeout(this.frames.read(), 'The machine stopped answering.'),
    )
    if (!answer.ok) throw new ShareError('request_failed', answer.error)
    for (;;) {
      const message = this.decode<Streamed>(await this.frames.read())
      if (message.done) {
        if (message.error) throw new ShareError('request_failed', message.error)
        return
      }
      onMessage(message)
    }
  }

  /** The file's size now (an empty read answers it): a folder's listing may be out of date. */
  async size(relPath: string): Promise<number> {
    const request = { op: 'read', rel_path: relPath, offset: 0, length: 0 }
    await this.frames.write(encrypt(encoder.encode(JSON.stringify(request)), this.keys.encryptKey))
    const answer = this.decode<{ ok: boolean; error?: string; size?: number }>(
      await withTimeout(this.frames.read(), 'The machine stopped answering.'),
    )
    if (!answer.ok) throw new ShareError('read_failed', answer.error)
    return answer.size ?? 0
  }

  /**
   * Bytes offset..offset+length of the file (relPath: a folder's entry). The machine answers one
   * read at a time, so read the returned stream to its end before asking for the next.
   */
  read(relPath: string, offset: number, length: number): ReadableStream<Uint8Array> {
    let received = 0
    let started = false
    return new ReadableStream<Uint8Array>({
      pull: async (controller) => {
        if (!started) {
          started = true
          const request = { op: 'read', rel_path: relPath, offset, length }
          await this.frames.write(encrypt(encoder.encode(JSON.stringify(request)), this.keys.encryptKey))
          const answer = this.decode<{ ok: boolean; error?: string }>(
            await withTimeout(this.frames.read(), 'The machine stopped answering.'),
          )
          if (!answer.ok) throw new ShareError('read_failed', answer.error)
        }
        if (received < length) {
          const chunk = decrypt(await this.frames.read(), this.keys.decryptKey)
          if (chunk.length === 0 || chunk.length > length - received) throw new ShareError('invalid_frame')
          received += chunk.length
          controller.enqueue(chunk)
        }
        if (received === length) controller.close()
      },
      // A part-read range leaves the stream mid-frame: it can't serve another read.
      cancel: () => this.close(),
    })
  }

  private decode<T>(frame: Uint8Array): T {
    return JSON.parse(decoder.decode(decrypt(frame, this.keys.decryptKey))) as T
  }

  async close() {
    await this.stream.close().catch(() => {})
  }
}

/**
 * Opens a stream of share shareId on session, a session on the machine's realm. The machine checks
 * the proof and asks the share service whether a download may start; one session is one download,
 * however many streams it opens.
 */
export async function openShare(
  session: Session,
  shareId: string,
  proof: ShareProof,
): Promise<OpenShare> {
  // Bounded like the rest of the handshake: streams open one at a time (ShareDownload.open), so
  // one that hung would hold up every request after it. One that turns up late is closed.
  const opening = session.call('com.deskconn.share.open').send().then((result) => result.argStream(1))
  const stream = await withTimeout(opening, 'The machine didn\'t answer.').catch((err) => {
    void opening.then((late) => late.close()).catch(() => {})
    throw err
  })
  const frames = new Frames(stream)
  try {
    const ours = keyPair()
    const hello: Record<string, string> = { share_id: shareId, public_key: base64(ours.publicKey) }
    if ('login' in proof) {
      hello.client_key = proof.login.publicKey
      hello.client_signature = base64(sign(clientSigned(shareId, ours.publicKey), proof.login.privateKey))
    }
    await frames.write(encoder.encode(JSON.stringify(hello)))

    const reply = JSON.parse(
      decoder.decode(await withTimeout(frames.read(), 'The machine didn\'t answer.')),
    ) as { public_key?: string; signature?: string; error?: string; message?: string }
    if (reply.error) throw new ShareError(reply.error, reply.message)
    const theirs = fromBase64(reply.public_key ?? '')
    if (theirs.length !== 32) throw new ShareError('invalid_reply', 'The machine sent an invalid key.')
    if ('login' in proof) {
      const signature = fromBase64(reply.signature ?? '')
      if (!verify(signature, serverSigned(shareId, ours.publicKey, theirs), proof.machinePublicKey)) {
        throw new ShareError('invalid_signature', 'The machine couldn\'t prove it is the sender\'s.')
      }
    }

    const keys = await streamKeys(
      sharedSecret(ours.privateKey, theirs),
      'contentKey' in proof ? proof.contentKey : null,
    )
    let content: ShareContent
    try {
      const sealed = await withTimeout(frames.read(), 'The machine didn\'t answer.')
      content = JSON.parse(decoder.decode(decrypt(sealed, keys.decryptKey))) as ShareContent
    } catch (err) {
      if (err instanceof ShareError) throw err
      throw new ShareError('invalid_link', 'The link is incomplete or wrong: copy the whole link and try again.')
    }
    return new OpenShare(stream, frames, keys, content)
  } catch (err) {
    await stream.close().catch(() => {})
    throw err
  }
}

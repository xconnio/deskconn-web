// Opening a share: a login on the cloud realm to look the share up, then on the machine's realm,
// only to connect to the machine directly (WebRTC) and download it over that. A public link's
// ticket logs in on all three; a named user's login key does too.
import type { ClientAuthenticator } from '@xconnio/xconn'

import type { Login } from './auth'
import { CLOUD_REALM, connect, connectDirect, join, keyLogin, ticketLogin, type Session } from './connection'
import { linkKeys } from './shareCrypto'
import { openShare, ShareError, type OpenShare, type ShareEntry, type ShareProof } from './shareStream'

export interface ShareInfo {
  id: string
  status: 'available' | 'not_yet' | 'expired' | 'exhausted' | 'revoked'
  content_type: 'file' | 'folder' | 'secret'
  name: string
  size: number | null
  sender_name: string
  sender_email: string
  realm: string
  machine_public_key: string
  online: boolean | null
  link: string | null
  not_before: string | null
  not_after: string
  max_downloads: number | null
  downloads: number
}

/** The router refused the saved login key: sign in again. */
export const LOGIN_EXPIRED = 'login_expired'

export type Access = { shareId: string; secret: Uint8Array } | { shareId: string; login: Login }

/**
 * A download: one session on the machine, counted by the share service once, however many streams
 * it opens. Each listing and each file opens a stream of its own: the machine closes an idle one.
 */
export class ShareDownload {
  private opening: Promise<unknown> = Promise.resolve()

  constructor(
    private readonly session: Session,
    private readonly shareId: string,
    private readonly proof: ShareProof,
    private readonly transport: { close(): Promise<void> },
  ) {}

  /** One stream. Opened one at a time: two first streams at once would be counted twice. */
  open(): Promise<OpenShare> {
    const next = this.opening.then(() => openShare(this.session, this.shareId, this.proof))
    this.opening = next.catch(() => {})
    return next
  }

  /** Runs use on a stream of its own, closed after. */
  async with<T>(use: (stream: OpenShare) => Promise<T>): Promise<T> {
    const stream = await this.open()
    try {
      return await use(stream)
    } finally {
      await stream.close()
    }
  }

  list(relPath: string, onEntries: (entries: ShareEntry[]) => void): Promise<void> {
    return this.with((stream) => stream.list(relPath, onEntries))
  }

  thumbnails(relPaths: string[], onThumbnail: (relPath: string, jpeg: string) => void): Promise<void> {
    return this.with((stream) => stream.thumbnails(relPaths, onThumbnail))
  }

  /** relPath's size now: a folder's listing may be out of date. */
  size(relPath: string): Promise<number> {
    return this.with((stream) => stream.size(relPath))
  }

  /** Bytes offset..offset+length of relPath, on a stream of its own, closed once read or cancelled. */
  async read(relPath: string, offset: number, length: number): Promise<ReadableStream<Uint8Array>> {
    const stream = await this.open()
    const bytes = stream.read(relPath, offset, length)
    const reader = bytes.getReader()
    return new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const { done, value } = await reader.read()
          if (done) {
            controller.close()
            await stream.close()
          } else controller.enqueue(value)
        } catch (err) {
          await stream.close()
          controller.error(err)
        }
      },
      cancel: () => reader.cancel(),
    })
  }

  /** Whether the machine session is still up: a failed request doesn't end it. */
  get connected(): boolean {
    return this.session.isConnected()
  }

  close(): Promise<void> {
    return this.transport.close().catch(() => {})
  }
}

/**
 * A page's download: connected to the machine when first needed, and again after reset() (when
 * something failed: the machine may have gone offline meanwhile).
 */
export class Machine {
  private download: Promise<ShareDownload> | null = null

  constructor(private readonly visit: () => ShareVisit) {}

  get(): Promise<ShareDownload> {
    this.download ??= this.visit()
      .open()
      .catch((err) => {
        this.download = null
        throw err
      })
    return this.download
  }

  /** After something failed: connects again only when the connection did. A file that can't be
   * read leaves the session up, and a new one would be a new download (a one-download share's
   * recipient would be locked out of the rest of the folder). */
  async failed(): Promise<void> {
    const download = await this.download?.catch(() => null)
    if (!download?.connected) await this.reset()
  }

  async reset(): Promise<void> {
    const download = this.download
    this.download = null
    await (await download?.catch(() => null))?.close()
  }
}

/**
 * A share looked up; open() starts downloading it. Each uses a connection of its own: only the
 * first session on a WebTransport connection carries RPC streams, and the download needs them.
 */
export class ShareVisit {
  private constructor(
    private readonly access: Access,
    private readonly authenticator: () => ClientAuthenticator,
    private readonly contentKey: Uint8Array | null,
    readonly info: ShareInfo,
  ) {}

  static async start(access: Access): Promise<ShareVisit> {
    let contentKey: Uint8Array | null = null
    let authenticator: () => ClientAuthenticator
    if ('secret' in access) {
      const keys = await linkKeys(access.secret)
      contentKey = keys.contentKey
      authenticator = () => ticketLogin(access.shareId, keys.ticket)
    } else {
      authenticator = () => keyLogin(access.login.email, access.login.privateKey)
    }

    const transport = await connect()
    try {
      const cloud = await join(transport, CLOUD_REALM, authenticator()).catch(() => {
        // Reached the router but refused: a ticket whose link is wrong or whose share is gone,
        // or a login key that expired or was removed.
        throw new ShareError('secret' in access ? 'io.xconn.error.share_not_found' : LOGIN_EXPIRED)
      })
      const result = await cloud.call('com.deskconn.share.info').args(access.shareId).send()
      return new ShareVisit(access, authenticator, contentKey, result.args[0] as ShareInfo)
    } finally {
      await transport.close().catch(() => {})
    }
  }

  /** Connects to the machine. The download is counted once a file's bytes (or the secret) are sent. */
  async open(): Promise<ShareDownload> {
    const transport = await connect()
    try {
      const signaling = await join(transport, this.info.realm, this.authenticator()).catch(() => {
        // Not a password problem: the share stopped since it was looked up, or its sender may no
        // longer share from that computer.
        throw new ShareError('machine_refused')
      })
      const direct = await connectDirect(signaling, this.info.realm, this.authenticator())
      return new ShareDownload(
        direct,
        this.access.shareId,
        this.contentKey
          ? { contentKey: this.contentKey }
          : { login: (this.access as { login: Login }).login, machinePublicKey: this.info.machine_public_key },
        {
          close: async () => {
            await direct.connection.close().catch(() => {})
            await transport.close()
          },
        },
      )
    } catch (err) {
      await transport.close().catch(() => {})
      throw err
    }
  }
}

/** Shares sent to the signed-in user. */
export async function received(login: Login): Promise<ShareInfo[]> {
  const transport = await connect()
  try {
    const cloud = await join(transport, CLOUD_REALM, keyLogin(login.email, login.privateKey)).catch(() => {
      throw new ShareError(LOGIN_EXPIRED)
    })
    const result = await cloud.call('com.deskconn.share.received').send()
    return result.args as ShareInfo[] // one argument per share
  } finally {
    await transport.close().catch(() => {})
  }
}

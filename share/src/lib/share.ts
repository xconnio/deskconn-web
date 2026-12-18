// Opening a share: a login on the cloud realm to look the share up, then a ticket login on the
// machine's realm, only to connect to the machine directly (WebRTC) and download it over that. A
// public link's holder looks it up anonymously with the link's ticket and joins the machine with
// it; a named user looks it up with their key and joins with the guest ticket share.info gives.
import type { ClientAuthenticator } from '@xconnio/xconn'

import type { Share } from '@/services/shares'

import { LOGIN_AUTHID, type Login } from './auth'
import { CLOUD_REALM, anonymousLogin, connect, connectDirect, join, keyLogin, ticketLogin, type Session } from './connection'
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
  // A named user's login to the machine's realm, valid for 10 minutes.
  guest_authid: string | null
  guest_ticket: string | null
  link: string | null
  not_before: string | null
  not_after: string
  max_downloads: number | null
  downloads: number
}

/** The router refused the saved login key: sign in again. */
export const LOGIN_EXPIRED = 'login_expired'

// Looked up again before joining the machine once its guest ticket is this old.
const GUEST_TICKET_REFRESH_MS = 5 * 60 * 1000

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
  private lookedUp = Date.now()

  private constructor(
    private readonly access: Access,
    private readonly ticket: string | null,
    private readonly contentKey: Uint8Array | null,
    public info: ShareInfo,
  ) {}

  static async start(access: Access): Promise<ShareVisit> {
    if ('secret' in access) {
      const keys = await linkKeys(access.secret)
      return new ShareVisit(access, keys.ticket, keys.contentKey, await lookUp(access, keys.ticket))
    }
    return new ShareVisit(access, null, null, await lookUp(access, null))
  }

  /** The machine realm's login: the link's ticket, or a named user's guest ticket. */
  private async machineLogin(): Promise<() => ClientAuthenticator> {
    if (this.ticket !== null) {
      const ticket = this.ticket
      return () => ticketLogin(this.access.shareId, ticket)
    }
    if (Date.now() - this.lookedUp > GUEST_TICKET_REFRESH_MS) {
      this.info = await lookUp(this.access, null)
      this.lookedUp = Date.now()
    }
    const { guest_authid, guest_ticket } = this.info
    if (!guest_authid || !guest_ticket) throw new ShareError('io.xconn.error.share_not_found')
    return () => ticketLogin(guest_authid, guest_ticket)
  }

  /** Connects to the machine. The download is counted once a file's bytes (or the secret) are sent. */
  async open(): Promise<ShareDownload> {
    const login = await this.machineLogin()
    const transport = await connect()
    try {
      const signaling = await join(transport, this.info.realm, login()).catch((err) => {
        // The router serves the machine's realm only while the machine is connected.
        if (String(err).includes('resource_offline')) throw new ShareError('machine_offline')
        // Otherwise the share stopped since it was looked up, or its sender may no longer share
        // from that computer.
        throw new ShareError('machine_refused')
      })
      const direct = await connectDirect(signaling, this.info.realm, login())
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

/** share.info: anonymously with a public link's ticket, or with a named user's key. */
async function lookUp(access: Access, ticket: string | null): Promise<ShareInfo> {
  const transport = await connect()
  try {
    const login =
      'login' in access ? keyLogin(access.login.email, access.login.privateKey) : anonymousLogin(LOGIN_AUTHID)
    const cloud = await join(transport, CLOUD_REALM, login).catch((err) => {
      // Reached the router but refused: a login key that expired or was removed.
      throw 'login' in access ? new ShareError(LOGIN_EXPIRED) : err
    })
    const result = await cloud
      .call('com.deskconn.share.info')
      .args(access.shareId)
      .kwargs(ticket ? { ticket } : {})
      .send()
    return result.args[0] as ShareInfo
  } finally {
    await transport.close().catch(() => {})
  }
}

/** Calls the share service as the signed-in user. */
async function callAs(login: Login, procedure: string, ...args: unknown[]): Promise<unknown[]> {
  const transport = await connect()
  try {
    const cloud = await join(transport, CLOUD_REALM, keyLogin(login.email, login.privateKey)).catch(() => {
      throw new ShareError(LOGIN_EXPIRED)
    })
    const result = await cloud.call(procedure).args(...args).send()
    return result.args ?? []
  } finally {
    await transport.close().catch(() => {})
  }
}

// Lists answer with one argument per share.

/** Shares sent to the signed-in user. */
export const received = (login: Login) => callAs(login, 'com.deskconn.share.received') as Promise<ShareInfo[]>

/** Shares the signed-in user made, newest first. */
export const mine = (login: Login) => callAs(login, 'com.deskconn.share.list') as Promise<Share[]>

/** Stops a share the signed-in user made, for good. */
export async function revoke(login: Login, shareId: string): Promise<void> {
  await callAs(login, 'com.deskconn.share.revoke', shareId)
}

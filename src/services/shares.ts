// Sharing a machine's files (deskconn-services' docs/shares.md): the machine is told what to serve, then
// the share service records who may download it. The same steps as `desk share` in deskconn.
import { ApplicationError, type Session } from '@/services/xconn'
import type { WampSession } from '@/services/wamp'
import { encryptedCall } from '@/utils/encryptedCall'

export interface ShareOptions {
  /** Emails the share is for. None: anyone with the link. */
  recipients: string[]
  expiresInDays: number
  maxDownloads: number | null
}

export interface Share {
  id: string
  content_type: 'file' | 'folder' | 'secret'
  name: string
  size: number | null
  desktop_name: string
  recipients: string[]
  link: string | null
  not_before: string | null
  not_after: string
  max_downloads: number | null
  downloads: number
  status: 'available' | 'not_yet' | 'expired' | 'exhausted' | 'revoked'
  created_at: string
  revoked_at: string | null
}

const enc = new TextEncoder()

function base64url(bytes: Uint8Array): string {
  let binary = ''
  for (const b of bytes) binary += String.fromCharCode(b)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

async function deriveKey(secret: Uint8Array, info: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('raw', secret as Uint8Array<ArrayBuffer>, 'HKDF', false, ['deriveBits'])
  const bits = await crypto.subtle.deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: enc.encode(info) },
    key,
    256,
  )
  return new Uint8Array(bits)
}

/** A public link's secret, and what the machine and the share service keep of it. */
export async function publicLinkKeys(rawId: Uint8Array, secret: Uint8Array) {
  const ticket = base64url(await deriveKey(secret, 'deskconn-share-auth'))
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(ticket)))
  const token = new Uint8Array(rawId.length + secret.length)
  token.set(rawId)
  token.set(secret, rawId.length)
  return {
    authTokenHash: Array.from(hash, (b) => b.toString(16).padStart(2, '0')).join(''),
    contentKey: await deriveKey(secret, 'deskconn-share-content'),
    /** The public link's fragment: the link is `${share site}/#${token}`. */
    token: base64url(token),
  }
}

/**
 * Shares path on the machine (machine: its session and realm; desktopAuthid: its ID with the
 * account service). Returns the link to send.
 */
export async function createShare(
  cloud: WampSession,
  machine: Session,
  realm: string,
  desktopAuthid: string,
  path: string,
  options: ShareOptions,
): Promise<string> {
  const rawId = newShareId()
  const id = base64url(rawId)
  const notAfter = new Date(Date.now() + options.expiresInDays * 86_400_000).toISOString()
  // The machine forgets the share when it ends, without waiting to hear from the share service.
  const add: Record<string, unknown> = { id, path, not_after: notAfter }
  const kwargs: Record<string, unknown> = { not_after: notAfter }
  if (options.maxDownloads) kwargs.max_downloads = options.maxDownloads

  let link = (site: string) => `${site}/s/${id}`
  if (options.recipients.length) {
    kwargs.recipients = options.recipients
  } else {
    const keys = await publicLinkKeys(rawId, crypto.getRandomValues(new Uint8Array(32)))
    add.auth_token_hash = keys.authTokenHash
    // Go's encoding/json reads []byte as standard base64.
    add.content_key = btoa(String.fromCharCode(...keys.contentKey))
    kwargs.auth_token_hash = keys.authTokenHash
    link = (site) => `${site}/#${keys.token}`
  }

  // Signed in before the machine has the share: a share.create that can't be sent leaves nothing to undo.
  if (!cloud.native.isConnected()) throw new ShareServiceError('Signed out of DeskConn. Sign in again to share.')
  const added = await encryptedCall<{ content_type: string; name: string; size: number }>(
    machine,
    realm,
    'com.deskconn.admin.share.add',
    add,
  )
  kwargs.size = added.size
  let created
  try {
    created = await cloudCall(cloud, 'com.deskconn.share.create', [id, desktopAuthid, added.content_type, added.name], kwargs)
  } catch (err) {
    // Only when the share service refused it: after a timeout it may have it, and the share would
    // then be listed but never served. The machine drops one the service doesn't have when it
    // next syncs.
    if (err instanceof ShareServiceError) await machine.call('com.deskconn.admin.share.remove', [id]).catch(() => {})
    throw err
  }
  // The share site of the share service's deployment (production, staging, a test).
  const site = (created.args?.[0] as { share_url?: string } | undefined)?.share_url ?? DEFAULT_SHARE_SITE
  return link(site.replace(/\/+$/, ''))
}

const DEFAULT_SHARE_SITE = 'https://share.deskconn.com'

/** A share ID's 16 random bytes, never ones whose base64url starts with "-" (a first byte
 * 0xf8-0xfb), which `desk share revoke <id>` would take for a flag. */
export function newShareId(): Uint8Array {
  for (;;) {
    const id = crypto.getRandomValues(new Uint8Array(16))
    if (id[0]! < 0xf8 || id[0]! > 0xfb) return id
  }
}

/** The share service's answer to a call: it refused it (or isn't there), as opposed to no answer. */
export class ShareServiceError extends Error {}

const NO_ANSWER = ['wamp.error.canceled', 'wamp.error.timeout']

// The share service's errors as sentences: its message, or why it didn't answer.
async function cloudCall(cloud: WampSession, procedure: string, args: unknown[] = [], kwargs = {}) {
  try {
    return await cloud.call(procedure, args, kwargs)
  } catch (err) {
    if (!(err instanceof ApplicationError) || NO_ANSWER.includes(err.message)) throw err
    if (err.message.endsWith('no_such_procedure')) {
      throw new ShareServiceError('Sharing isn’t available right now. Try again later.')
    }
    throw new ShareServiceError(String(err.args?.[0] ?? err.message))
  }
}

export async function listShares(cloud: WampSession): Promise<Share[]> {
  const result = await cloudCall(cloud, 'com.deskconn.share.list')
  return (result.args ?? []) as Share[]
}

export async function revokeShare(cloud: WampSession, id: string): Promise<void> {
  await cloudCall(cloud, 'com.deskconn.share.revoke', [id])
}

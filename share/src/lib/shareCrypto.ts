// Keys and signatures of deskconn-services' docs/shares.md. The test vectors there are pinned in
// tests/shareCrypto.test.ts, as they are in deskconn-services (Python) and deskconn (Go).
import { x25519, ed25519 } from '@noble/curves/ed25519.js'
import { chacha20poly1305 } from '@noble/ciphers/chacha.js'
import { randomBytes } from '@noble/ciphers/utils.js'

const SHARE_ID_SIZE = 16
const SECRET_SIZE = 32
const encoder = new TextEncoder()

export function base64url(bytes: Uint8Array): string {
  return base64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function fromBase64url(text: string): Uint8Array {
  return fromBase64(text.replace(/-/g, '+').replace(/_/g, '/'))
}

// Standard base64, as Go's encoding/json writes []byte.
export function base64(bytes: Uint8Array): string {
  let binary = ''
  for (const b of bytes) binary += String.fromCharCode(b)
  return btoa(binary)
}

export function fromBase64(text: string): Uint8Array {
  const binary = atob(text + '='.repeat((4 - (text.length % 4)) % 4))
  return Uint8Array.from(binary, (c) => c.charCodeAt(0))
}

export function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

export function fromHex(text: string): Uint8Array {
  if (!/^([0-9a-f]{2})*$/i.test(text)) throw new Error('invalid hex')
  return Uint8Array.from(text.match(/../g) ?? [], (b) => parseInt(b, 16))
}

/** A public link's token: the share's 16-byte ID and its 32-byte secret, in one string. */
export function parseToken(token: string): { shareId: string; secret: Uint8Array } | null {
  if (!/^[A-Za-z0-9_-]{64}$/.test(token)) return null
  const raw = fromBase64url(token)
  if (raw.length !== SHARE_ID_SIZE + SECRET_SIZE) return null
  return { shareId: base64url(raw.slice(0, SHARE_ID_SIZE)), secret: raw.slice(SHARE_ID_SIZE) }
}

/** HKDF-SHA256 with no salt, 32 bytes: xconn-crypto's derive_key. */
export async function deriveKey(secret: Uint8Array, info: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('raw', secret as Uint8Array<ArrayBuffer>, 'HKDF', false, ['deriveBits'])
  const bits = await crypto.subtle.deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: encoder.encode(info) },
    key,
    256,
  )
  return new Uint8Array(bits)
}

/** What a public link's secret gives: the ticket that logs in, and the key mixed into the streams. */
export async function linkKeys(secret: Uint8Array): Promise<{ ticket: string; contentKey: Uint8Array }> {
  const [auth, contentKey] = await Promise.all([
    deriveKey(secret, 'deskconn-share-auth'),
    deriveKey(secret, 'deskconn-share-content'),
  ])
  return { ticket: base64url(auth), contentKey }
}

export interface StreamKeys {
  encryptKey: Uint8Array
  decryptKey: Uint8Array
}

/** The downloader's stream keys from the X25519 result, with a public share's content key mixed in. */
export async function streamKeys(shared: Uint8Array, contentKey: Uint8Array | null): Promise<StreamKeys> {
  const secret = contentKey ? concat(shared, contentKey) : shared
  const [encryptKey, decryptKey] = await Promise.all([
    deriveKey(secret, 'frontendToBackend'),
    deriveKey(secret, 'backendToFrontend'),
  ])
  return { encryptKey, decryptKey }
}

export function keyPair(): { publicKey: Uint8Array; privateKey: Uint8Array } {
  const privateKey = randomBytes(32)
  return { publicKey: x25519.getPublicKey(privateKey), privateKey }
}

export function sharedSecret(privateKey: Uint8Array, peerPublic: Uint8Array): Uint8Array {
  return x25519.getSharedSecret(privateKey, peerPublic)
}

export function clientSigned(shareId: string, clientPublic: Uint8Array): Uint8Array {
  return concat(encoder.encode('deskconn-share-client'), encoder.encode(shareId), clientPublic)
}

export function serverSigned(shareId: string, clientPublic: Uint8Array, serverPublic: Uint8Array): Uint8Array {
  return concat(encoder.encode('deskconn-share-server'), encoder.encode(shareId), clientPublic, serverPublic)
}

export function sign(message: Uint8Array, privateKeyHex: string): Uint8Array {
  return ed25519.sign(message, fromHex(privateKeyHex))
}

export function verify(signature: Uint8Array, message: Uint8Array, publicKeyHex: string): boolean {
  try {
    return ed25519.verify(signature, message, fromHex(publicKeyHex))
  } catch {
    return false
  }
}

export function signingKeyPair(): { privateKey: string; publicKey: string } {
  const privateKey = ed25519.utils.randomSecretKey()
  return { privateKey: hex(privateKey), publicKey: hex(ed25519.getPublicKey(privateKey)) }
}

/** ChaCha20-Poly1305, nonce first: DeskConn's encrypted payloads. */
export function encrypt(plaintext: Uint8Array, key: Uint8Array): Uint8Array {
  const nonce = randomBytes(12)
  return concat(nonce, chacha20poly1305(key, nonce).encrypt(plaintext))
}

export function decrypt(packet: Uint8Array, key: Uint8Array): Uint8Array {
  if (packet.length < 12) throw new Error('payload too short')
  return chacha20poly1305(key, packet.subarray(0, 12)).decrypt(packet.subarray(12))
}

export function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

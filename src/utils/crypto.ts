import * as ed from '@noble/ed25519'

export function toHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}

export interface KeyPair {
  privateKey: string
  publicKey: string
}

export async function generateKeys(): Promise<KeyPair> {
  const privateKey = ed.utils.randomSecretKey()
  const publicKey = await ed.getPublicKeyAsync(privateKey)
  return {
    privateKey: toHex(privateKey),
    publicKey: toHex(publicKey),
  }
}

import { defineStore } from 'pinia'
import type { Session } from '@/services/xconn'
import { createX25519KeyPair, deriveSessionKeys, type EncryptionKeys } from '@/utils/encryption'

const procedureKeyExchange = 'com.deskconn.key.exchange'

// The backend keeps one key per session and key exchange (see d.keys), so each routed and
// direct session has its own here too, shared so no window redoes the handshake behind
// another's back and invalidates it. By key exchange procedure: deskconnd's, or another
// app's (see capabilities.ts). They go with the session, as the backend's half does.
const cache = new WeakMap<Session['native'], Map<string, Promise<EncryptionKeys>>>()

async function exchange(session: Session, procedure: string): Promise<EncryptionKeys> {
  const { publicKey, privateKey } = createX25519KeyPair()
  const result = await session.call(procedure, [publicKey])
  const serverPublicKey = result.args?.[0] as Uint8Array
  if (!serverPublicKey?.length) throw new Error('Invalid key exchange response')
  return deriveSessionKeys(privateKey, serverPublicKey)
}

/** A session picked for one operation, with the keys the backend has for it. */
export interface SecureSession {
  /** Make the encrypted request on this, not on the session it was picked from: that may
   * move to another one, with other keys, at any time. */
  session: Session
  keys: EncryptionKeys
  /** The backend no longer has these keys: exchange new ones next time. */
  discard: () => void
}

export const useSessionEncryptionStore = defineStore('sessionEncryption', () => {
  async function secure(from: Session, procedure = procedureKeyExchange): Promise<SecureSession> {
    const session = from.pin()
    let exchanges = cache.get(session.native)
    if (!exchanges) cache.set(session.native, (exchanges = new Map()))

    // Only these: someone else may have exchanged new ones by then.
    const discard = () => {
      if (exchanges.get(procedure) === pending) exchanges.delete(procedure)
    }
    const pending = exchanges.get(procedure) ?? exchange(session, procedure)
    exchanges.set(procedure, pending)
    try {
      return { session, keys: await pending, discard }
    } catch (err) {
      discard()
      throw err
    }
  }

  return { secure }
})

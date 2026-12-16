import type { Session } from '@/services/xconn'
import { useSessionEncryptionStore, type SecureSession } from '@/stores/sessionEncryption'
import { encryptPayload, decryptPayload } from '@/utils/encryption'
import { isKeysRejectedError } from '@/utils/desktopError'

// Runs an encrypted operation on one session, with that session's keys. Only if the
// backend no longer has those does it run again, with new ones on the same session: it
// rejected the first before doing anything. Any other failure, a lost session's
// included, may have come after it was done, so it's the caller's to handle.
export async function withKeys<T>(
  session: Session,
  operation: (secure: SecureSession) => Promise<T>,
  keyExchange?: string,
): Promise<T> {
  const encryption = useSessionEncryptionStore()
  const secure = await encryption.secure(session, keyExchange)
  try {
    return await operation(secure)
  } catch (e) {
    if (!isKeysRejectedError(e)) throw e
    secure.discard()
    return await operation(await encryption.secure(secure.session, keyExchange))
  }
}

// Calls an end-to-end encrypted procedure with a raw payload, if any; undefined if it
// answered with nothing.
export function encryptedRequest(
  session: Session,
  procedure: string,
  payload?: string,
  keyExchange?: string,
): Promise<string | undefined> {
  return withKeys(session, async ({ session, keys }) => {
    const args = payload === undefined ? [] : [encryptPayload(new TextEncoder().encode(payload), keys.encryptKey)]
    const encrypted = (await session.call(procedure, args)).args?.[0] as Uint8Array | undefined
    return encrypted?.length ? new TextDecoder().decode(decryptPayload(encrypted, keys.decryptKey)) : undefined
  }, keyExchange)
}

// Calls one of deskconnd's end-to-end encrypted procedures, or another app's
// with that app's keyExchange (see capabilities.ts). Its argument, if any, and
// its result are each a single JSON value encrypted with the key-exchange keys.
export async function encryptedCall<T>(
  session: Session,
  procedure: string,
  arg?: unknown,
  keyExchange?: string,
): Promise<T> {
  const result = await encryptedRequest(
    session, procedure, arg === undefined ? undefined : JSON.stringify(arg), keyExchange)
  if (result === undefined) throw new Error(`Empty response from ${procedure}`)
  return JSON.parse(result) as T
}

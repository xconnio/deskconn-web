/** App transport ownership and compatibility with DeskConn's RPC call sites. */
import { markRaw, type Raw } from 'vue'
import {
  AnonymousAuthenticator,
  MsgPackSerializer,
  CryptoSignAuthenticator,
  WAMPCRAAuthenticator,
  connect,
  type Session as CoreSession,
  type ClientAuthenticator,
  type Result,
  type RPCStream,
} from '@xconnio/xconn'
export {
  ApplicationError,
  MsgPackSerializer,
  CryptoSignAuthenticator,
  WAMPCRAAuthenticator,
} from '@xconnio/xconn'
export type { ClientAuthenticator } from '@xconnio/xconn'
export type WebTransportCertHash = WebTransportHash

type Dictionary = Record<string, unknown>

export type Session = Pick<OwnedSession, keyof OwnedSession>

export class OwnedSession {
  constructor(native: CoreSession) {
    markRaw(this)
    this.native = markRaw(native)
  }

  readonly native: Raw<CoreSession>
  private closing?: Promise<void>

  /** Whether the machine's deskconnd is older than the terminal site's key's role (user:shell), and so
   * refuses all it does. */
  async refusesKey(): Promise<boolean> {
    return false
  }

  /** The one session an operation runs on, for all it does: a desktop's session picks the direct
   * or the routed one (see managedSession.ts), any other is its own. */
  pin(): Session {
    return this
  }

  async call(uri: string, args: unknown[] = [], kwargs: Dictionary = {}, options: Dictionary = {}) {
    return await this.native
      .call(uri)
      .args(...args)
      .kwargs(kwargs)
      .options(options)
  }

  async callProgress(uri: string, args: unknown[] = [], kwargs: Dictionary = {}) {
    const call = await this.native
      .call(uri)
      .args(...args)
      .kwargs(kwargs)
      .stream()
    let receiver: ((result: Result) => void) | undefined
    const buffered: Result[] = []
    const finalResultPromise = (async () => {
      for await (const result of call.results()) {
        if (!result.progress) return result
        if (receiver) receiver(result)
        else {
          if (buffered.length >= 32) throw new Error('Progress callback was not attached')
          buffered.push(result)
        }
      }
      throw new Error('Progressive call ended without a result')
    })()
    void finalResultPromise.catch(() => {})
    return {
      finalResultPromise,
      registerProgress(callback: (result: Result) => void) {
        receiver = callback
        for (const result of buffered.splice(0)) callback(result)
      },
      cancel: () => call.close(),
    }
  }

  isConnected() {
    return this.native.isConnected()
  }

  onDisconnect(callback: (reason: string) => void | Promise<void>) {
    this.native.onDisconnect((reason) => callback(reason ?? 'Connection closed'))
  }

  leave(): Promise<void> {
    return (this.closing ??= this.native.close())
  }

  close() {
    return this.leave()
  }

  id() {
    return this.native.details.sessionID
  }

  realm() {
    return this.native.details.realm
  }

  authid() {
    return this.native.details.authid
  }

  getSessionDetails() {
    return this.native.details
  }

  async openRPCStream(procedure: string, input = false): Promise<ReadableWritablePair<Uint8Array, Uint8Array>> {
    const cancellation = new AbortController()
    let stream: RPCStream
    let failure: unknown
    if (input) {
      const offered = await this.native.offerStream()
      stream = offered.stream
      void this.native.call(procedure).arg(null).arg(offered.reference).signal(cancellation.signal).send()
        .catch((error: unknown) => {
          failure = error
          return stream.close()
        })
    } else {
      const result = await this.native.call(procedure).signal(cancellation.signal)
      stream = await result.argStream(1)
    }
    const close = async () => {
      cancellation.abort()
      await stream.close()
    }
    return {
      readable: new ReadableStream<Uint8Array>({
        async pull(controller) {
          try {
            const value = await stream.read()
            if (value === undefined && failure !== undefined) controller.error(failure)
            else if (value === undefined) controller.close()
            else controller.enqueue(value)
          } catch (error) {
            controller.error(failure ?? error)
          }
        },
        cancel: close,
      }),
      writable: new WritableStream<Uint8Array>({
        write: (data) => stream.write(data),
        close: () => stream.writeEof(),
        abort: close,
      }),
    }
  }
}

export async function connectTransport(
  url: string,
  realm: string,
  authenticator: ClientAuthenticator,
  hashes?: WebTransportCertHash[],
) {
  const session = await connect(url, realm, {
    authenticator,
    serializer: new MsgPackSerializer(),
    serverCertificateHashes: hashes,
  })
  return new OwnedSession(session)
}

export function connectCRA(
  url: string,
  realm: string,
  authId: string,
  secret: string,
  hashes?: WebTransportCertHash[],
) {
  return connectTransport(url, realm, new WAMPCRAAuthenticator(authId, secret), hashes)
}

export function connectAnonymous(
  url: string,
  realm: string,
  authId: string,
  hashes?: WebTransportCertHash[],
) {
  return connectTransport(url, realm, new AnonymousAuthenticator(authId, {}), hashes)
}

export function connectCryptosign(
  url: string,
  realm: string,
  authId: string,
  key: string,
  hashes?: WebTransportCertHash[],
) {
  return connectTransport(url, realm, new CryptoSignAuthenticator(authId, key), hashes)
}

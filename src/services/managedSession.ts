// A desktop's session: routed through the Hub from the start, with XConn's managed peer
// negotiating a direct (WebRTC) one in the background. Each new operation (a call, a
// progressive call or a stream) runs on the direct session if there is one, else on the
// routed one, and stays on it: if that session is lost the operation fails, and is never
// sent again on the other. Whoever started it decides what's next (a terminal attaches
// again, a download reports its error).
//
// Subscriptions go on `native`, the routed session: they last as long as it does, whatever
// happens to the direct one, and end with this session.
import { ManagedPeer, MsgPackSerializer, type ClientAuthenticator } from '@xconnio/xconn'
import { ApplicationError, OwnedSession, type Session } from './xconn'

const PROBE_TIMEOUT_MS = 3_000
// How long refusesKey waits for a direct session to tell.
const KEY_CHECK_TIMEOUT_MS = 3_000
// How a machine's router refuses the key; before XConn's WAMP spec fixes, with the second.
const KEY_REFUSED = ['wamp.error.not_authorized', 'wamp.error.authorization_failed']

// A network change kills both sessions, but each notices on its own schedule. One short
// call tells whether the remaining one still reaches the desktop. deskconnd always
// answers ping, so any error means it doesn't: over routed, typically the router's
// no_such_procedure for a desktop that is asleep or offline.
async function reachable(session: Session): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('probe timeout')), PROBE_TIMEOUT_MS)
  })
  try {
    await Promise.race([session.call('com.deskconn.ping'), timeout])
    return true
  } catch {
    return false
  } finally {
    clearTimeout(timer)
  }
}

export class ManagedSession extends OwnedSession {
  private readonly peer: ManagedPeer
  private readonly callbacks: Array<(reason: string) => void | Promise<void>> = []
  private ended?: Promise<void>
  private refused = false
  private keyChecked!: () => void
  private readonly keyCheck = new Promise<void>((resolve) => { this.keyChecked = resolve })

  constructor(
    private readonly routed: Session,
    authenticator: () => Promise<ClientAuthenticator>,
    onDirect: (direct: boolean) => void = () => {},
  ) {
    super(routed.native)
    this.peer = new ManagedPeer(routed.native, {
      authenticator,
      serializer: () => new MsgPackSerializer(),
    })

    setTimeout(this.keyChecked, KEY_CHECK_TIMEOUT_MS)
    let watched: unknown
    this.peer.onPathChange((path) => {
      onDirect(path === 'direct')
      const { direct } = this.peer
      // Again after an interruption, the direct session may be the same one.
      if (!direct || direct === watched) return
      watched = direct
      void this.checkKey(new OwnedSession(direct))
      direct.onDisconnect(async (reason) => {
        // Direct again already: negotiated through the routed session, so that works.
        if (!(await reachable(routed)) && this.peer.path !== 'direct') this.end(reason)
      })
    })
    routed.onDisconnect(async (reason) => {
      const { direct } = this.peer
      if (!direct || !(await reachable(new OwnedSession(direct)))) this.end(reason)
    })
  }

  override pin(): Session {
    const native = this.peer.sessionFor()
    return native === this.routed.native ? this.routed : new OwnedSession(native)
  }

  override async call(...args: Parameters<Session['call']>) {
    return this.pin().call(...args)
  }

  override async callProgress(...args: Parameters<Session['callProgress']>) {
    return this.pin().callProgress(...args)
  }

  override async openRPCStream(...args: Parameters<Session['openRPCStream']>) {
    return this.pin().openRPCStream(...args)
  }

  private async checkKey(direct: Session) {
    try {
      await direct.call('com.deskconn.ping')
      this.refused = false
    } catch (err) {
      // Any other error, such as the session being lost, tells nothing.
      if (!(err instanceof ApplicationError) || !KEY_REFUSED.includes(err.message)) return
      this.refused = true
    }
    this.keyChecked()
  }

  // ponytail: only a direct session can tell; without one in time, the machine passes for a
  // current one. deskconnd saying which sites it serves, in its ping, would tell routed too.
  override async refusesKey() {
    await this.keyCheck
    return this.refused
  }

  override isConnected() {
    return !this.ended && this.peer.path !== 'closed'
  }

  /** Once neither session reaches the desktop, or on leave(): not on losing just one. */
  override onDisconnect(callback: (reason: string) => void | Promise<void>) {
    this.callbacks.push(callback)
  }

  override leave(): Promise<void> {
    return this.end('wamp.close.close_realm')
  }

  private end(reason: string): Promise<void> {
    // Set before anything runs: closing the sessions, or a callback, may come back here.
    return (this.ended ??= Promise.resolve().then(async () => {
      const closing = Promise.allSettled([this.peer.close(), this.routed.leave()])
      for (const callback of this.callbacks) {
        try {
          await callback(reason)
        } catch (err) {
          console.error(err)
        }
      }
      await closing
    }))
  }
}

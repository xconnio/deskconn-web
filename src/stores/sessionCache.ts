import { ref, shallowRef } from 'vue'
import { defineStore } from 'pinia'
import type { Session } from '@/services/xconn'
import type { WebRTCSession } from '@/services/xconn'
import { registerWebRTCSession } from '../services/rtcRegistry'
import { useAuthStore } from './auth'
import { useSessionEncryptionStore } from './sessionEncryption'

const DIRECT_TIMEOUT_MS = 10_000
const REUPGRADE_DELAYS_MS = [1_000, 5_000, 15_000]
const PROBE_TIMEOUT_MS = 3_000
// How long refusesKey waits for a direct session to tell.
const KEY_CHECK_TIMEOUT_MS = 3_000

// Realm -> the session currently upgraded to direct. Keyed to the session (not
// just the realm) so an old session dropping can't clear a newer one's flag.
const directSessions = shallowRef(new Map<string, Session>())

// A network change kills both paths, but each notices on its own schedule: routed's
// WebTransport at once, direct only after ICE gives up (~45s in Chrome). One short
// call tells whether the remaining path still reaches the desktop. deskconnd always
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

function setDirect(realm: string, session: Session, on: boolean) {
  const has = directSessions.value.get(realm) === session
  if (on === has) return
  const next = new Map(directSessions.value)
  if (on) next.set(realm, session)
  else next.delete(realm)
  directSessions.value = next
}

// Both live outside the store so they persist across hot reloads / resets
const cache = new Map<string, Session>()
// De-dupes concurrent acquire() calls for the same realm so two callers never
// race separate authStore.shell() attempts against each other.
const pending = new Map<string, Promise<Session | null>>()

export const useSessionCacheStore = defineStore('sessionCache', () => {
  // Individual panels (terminal, files, ...) notice a dead desktop as soon as
  // their next call fails — well before the session's own transport-level
  // onDisconnect fires, which for plain WAMP can lag far behind since the
  // browser's socket to the router stays open. Reactive so DesktopSessionHost
  // can blur immediately instead of waiting on the slower session-level signal.
  const unreachableRealms = ref(new Set<string>())

  // When each realm's machine was last found gone: streams to it may not notice for a
  // long while (a direct path only gives up after ~45s), so terminals reattach on this.
  const lostAt = ref<Record<string, number>>({})

  function reportLost(realm: string) {
    lostAt.value = { ...lostAt.value, [realm]: Date.now() }
  }

  // session, if given, is the one a call failed on: one already replaced says nothing
  // about the realm's current session, which another panel may just have reconnected.
  function reportUnreachable(realm: string, session?: Session | null) {
    if (session && cache.get(realm) !== session) return
    reportLost(realm)
    if (!unreachableRealms.value.has(realm)) {
      unreachableRealms.value = new Set(unreachableRealms.value).add(realm)
    }
    invalidate(realm)
  }

  // When something last reached each realm's machine again (a desktop's check, a
  // terminal reattaching): whoever is still waiting for it to be back, the desktop's
  // offline overlay or another terminal, goes on at once instead of at its next retry.
  const reachedAt = ref<Record<string, number>>({})

  function reportReachable(realm: string) {
    clearUnreachable(realm)
    reachedAt.value = { ...reachedAt.value, [realm]: Date.now() }
  }

  function clearUnreachable(realm: string) {
    if (unreachableRealms.value.has(realm)) {
      const next = new Set(unreachableRealms.value)
      next.delete(realm)
      unreachableRealms.value = next
    }
  }

  async function acquire(realm: string): Promise<Session | null> {
    const existing = cache.get(realm)
    if (existing?.isConnected()) return existing
    cache.delete(realm)

    const inFlight = pending.get(realm)
    if (inFlight) return inFlight

    const attempt = (async (): Promise<Session | null> => {
      const authStore = useAuthStore()
      const routed = await authStore.shellWamp(realm)
      if (!routed) return null

      const session = upgradable(realm, routed as Session)
      cache.set(realm, session)

      // Only a loss while it's still the realm's session: one already replaced, or one
      // invalidate() threw away on purpose, says nothing about the current one.
      session.onDisconnect(async () => {
        if (cache.get(realm) !== session) return
        cache.delete(realm)
        reportLost(realm)
      })

      return session
    })()

    pending.set(realm, attempt)
    try {
      return await attempt
    } finally {
      if (pending.get(realm) === attempt) pending.delete(realm)
    }
  }

  function invalidateAll() {
    for (const [realm, session] of [...cache]) {
      cache.delete(realm)
      session.leave().catch(() => {})
    }
  }

  // Discards a realm's cached session even if it's still "connected" at the
  // router level (e.g. deskconnd itself is unreachable) so the next acquire()
  // reconnects from scratch instead of reusing a stale fallback session.
  function invalidate(realm: string) {
    const session = cache.get(realm)
    if (!session) return
    cache.delete(realm)
    session.leave().catch(() => {})
  }

  function isActive(realm: string): boolean {
    return cache.get(realm)?.isConnected() ?? false
  }

  function isAnyActive(): boolean {
    for (const session of cache.values()) {
      if (session.isConnected()) return true
    }
    return false
  }

  // Reactive: flips once the background direct upgrade lands (see upgradable()).
  function isDirect(realm: string): boolean {
    return directSessions.value.has(realm)
  }

  return {
    acquire,
    isDirect,
    invalidateAll,
    invalidate,
    isActive,
    isAnyActive,
    unreachableRealms,
    reportUnreachable,
    clearUnreachable,
    reachedAt,
    reportReachable,
    lostAt,
  }
})

// Routed first so the desktop is usable right away; direct is negotiated over
// that same session in the background and swapped in once it's up. Callers
// keep this one stable object, so the upgrade is invisible to them. The
// routed session stays open after the swap: it carries the WebRTC signaling
// and any WebTransport streams opened before the upgrade. If direct later
// drops (e.g. a network change), calls fall back to routed and direct is
// negotiated again.
function upgradable(realm: string, routed: Session): Session {
  let current = routed
  let closed = false
  let inflight = 0
  const callbacks: Array<(reason: string) => Promise<void>> = []
  // ponytail: only a direct session can tell; without one in time, the machine passes for a
  // current one. deskconnd saying which sites it serves, in its ping, would tell routed too.
  let refused = false
  let keyChecked!: () => void
  const keyCheck = new Promise<void>((resolve) => { keyChecked = resolve })
  setTimeout(keyChecked, KEY_CHECK_TIMEOUT_MS)

  async function drop(reason: string) {
    if (closed) return
    closed = true
    setDirect(realm, session, false)
    for (const s of new Set([routed, current])) if (s.isConnected()) s.leave().catch(() => {})
    for (const cb of callbacks) await cb(reason).catch(() => {})
  }

  function track<T>(p: Promise<T>): Promise<T> {
    inflight++
    return p.finally(() => inflight--)
  }

  const overrides: Record<string | symbol, unknown> = {
    call: (...args: Parameters<Session['call']>) => track(current.call(...args)),
    callProgress: async (...args: Parameters<Session['callProgress']>) => {
      inflight++
      try {
        const result = await current.callProgress(...args)
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        ;(result as any).finalResultPromise.catch(() => {}).finally(() => inflight--)
        return result
      } catch (err) {
        inflight--
        throw err
      }
    },
    refusesKey: () => keyCheck.then(() => refused),
    isConnected: () => !closed && current.isConnected(),
    onDisconnect: (cb: (reason: string) => Promise<void>) => { callbacks.push(cb) },
    leave: () => drop('wamp.close.close_realm'),
  }

  const session = new Proxy(routed, {
    get(_, prop) {
      if (prop in overrides) return overrides[prop]
      const target = current
      const value = Reflect.get(target, prop)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })

  routed.onDisconnect(async (reason) => {
    if (current === routed) await drop(reason)
    else if (!closed && !(await reachable(current))) await drop(reason)
  })

  // Resolves true once calls run over direct.
  async function upgrade(): Promise<boolean> {
    const authStore = useAuthStore()
    const encryption = useSessionEncryptionStore()
    const attempt = authStore.shellWebRTC(realm, routed)
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('WebRTC connection timeout')), DIRECT_TIMEOUT_MS)
    })
    let direct: Session
    let webrtc: WebRTCSession
    try {
      const result = await Promise.race([attempt, timeout])
      if (!result) return false
      ;[direct, webrtc] = result as [Session, WebRTCSession]
    } catch {
      // Timed out or failed: stay routed, and close a late direct session if it shows up.
      attempt.then((r) => { if (r) r[0].leave().catch(() => {}) }).catch(() => {})
      return false
    } finally {
      clearTimeout(timer)
    }

    try {
      // Fails on deskconnd builds without key exchange — nothing to re-key then.
      const keys = await encryption.exchange(direct).catch((err: unknown) => {
        if (err instanceof Error && err.message === 'wamp.error.authorization_failed') refused = true
        return null
      })
      if (keys) refused = false
      keyChecked()
      // Swap only while nothing is in flight on routed: an encrypted call or
      // key exchange straddling the swap would decrypt with the wrong keys.
      while (!closed && (inflight > 0 || encryption.isExchanging(realm))) {
        await new Promise((r) => setTimeout(r, 50))
      }
      if (closed || !direct.isConnected()) throw new Error('session closed during upgrade')

      // deskconnd keeps routed's keys while routed is open: kept to switch back to.
      const routedKeys = encryption.keys(realm)
      if (keys) encryption.adopt(realm, keys)
      else encryption.invalidate(realm)
      registerWebRTCSession(session, webrtc)
      current = direct
      direct.onDisconnect(async (reason) => {
        if (closed || current !== direct) return
        current = routed
        setDirect(realm, session, false)
        if (!routed.isConnected()) return drop(reason)
        if (routedKeys) encryption.adopt(realm, routedKeys)
        else encryption.invalidate(realm)
        if (!(await reachable(routed))) return drop(reason)
        void reupgrade()
      })
      setDirect(realm, session, true)
      return true
    } catch {
      direct.leave().catch(() => {})
      return false
    }
  }

  // Direct just dropped, likely on a network change: give the new network a
  // moment, then a few spaced-out attempts before settling on routed.
  async function reupgrade() {
    for (const delay of REUPGRADE_DELAYS_MS) {
      await new Promise((r) => setTimeout(r, delay))
      if (closed || current !== routed || !routed.isConnected()) return
      if (await upgrade()) return
    }
  }

  // Failed, it can't tell: no use waiting on.
  void upgrade().finally(keyChecked)

  return session
}

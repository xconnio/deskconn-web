import { ref, shallowRef } from 'vue'
import { defineStore } from 'pinia'
import type { Session } from '@/services/xconn'
import { ManagedSession } from '@/services/managedSession'
import { useAuthStore } from './auth'

// Realm -> the session currently upgraded to direct. Keyed to the session (not
// just the realm) so an old session dropping can't clear a newer one's flag.
const directSessions = shallowRef(new Map<string, Session>())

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

      // Routed right away; direct once it's negotiated, and routed again if that's lost.
      const session: Session = new ManagedSession(routed, authStore.desktopAuthenticator, (direct) =>
        setDirect(realm, session, direct))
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

  // Reactive: whether new operations use the direct session (see ManagedSession).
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

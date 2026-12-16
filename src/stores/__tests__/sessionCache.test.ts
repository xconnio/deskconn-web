import { ApplicationError } from '@xconnio/xconn'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fake = vi.hoisted(() => {
  function session(name: string) {
    const handlers: Array<(reason: string) => Promise<void>> = []
    let connected = true
    const s = {
      name,
      calls: [] as string[],
      // Dead without having noticed: calls never answer.
      silent: false,
      pingError: null as Error | null,
      call: async (procedure: string) => {
        if (!connected) throw new Error(`${name} closed`)
        if (s.silent) return new Promise(() => {})
        if (procedure === 'com.deskconn.ping' && s.pingError) throw s.pingError
        s.calls.push(procedure)
        return { args: [name] }
      },
      isConnected: () => connected,
      onDisconnect: (cb: (reason: string) => Promise<void>) => { handlers.push(cb) },
      leave: async () => s.lose('wamp.close.close_realm'),
      lose: async (reason = 'wamp.close.network') => {
        if (!connected) return
        connected = false
        for (const handler of handlers) await handler(reason)
      },
    }
    return s
  }
  return {
    session,
    routed: null as ReturnType<typeof session> | null,
    directs: [] as ReturnType<typeof session>[],
    failDirect: false,
    refuseKey: false,
    keys: new Map<string, { encryptKey: string; decryptKey: string }>(),
  }
})
type FakeSession = ReturnType<typeof fake.session>

vi.mock('../auth', () => ({
  useAuthStore: () => ({
    shellWamp: async () => fake.routed,
    shellWebRTC: async () => {
      if (fake.failDirect) throw new Error('ICE failed')
      const direct = fake.session(`direct${fake.directs.length + 1}`)
      fake.directs.push(direct)
      return [direct, { isConnected: () => direct.isConnected() }]
    },
  }),
}))

// deskconnd's keys are per session: each fake session's keys carry its name.
vi.mock('../sessionEncryption', () => ({
  useSessionEncryptionStore: () => ({
    exchange: async (session: FakeSession) => {
      if (fake.refuseKey) throw new ApplicationError('wamp.error.authorization_failed')
      return { encryptKey: session.name, decryptKey: session.name }
    },
    isExchanging: () => false,
    adopt: (realm: string, keys: { encryptKey: string; decryptKey: string }) => fake.keys.set(realm, { ...keys }),
    invalidate: (realm: string) => fake.keys.delete(realm),
    keys: (realm: string) => {
      const existing = fake.keys.get(realm)
      return existing && { ...existing }
    },
  }),
}))

const { useSessionCacheStore } = await import('../sessionCache')
const realm = 'desktop-1'

async function connect() {
  const store = useSessionCacheStore()
  const session = (await store.acquire(realm))!
  let disconnects = 0
  session.onDisconnect(async () => { disconnects++ })
  await vi.advanceTimersByTimeAsync(0)
  return { store, session, disconnects: () => disconnects }
}

async function callOn(session: { call: (procedure: string) => Promise<{ args?: unknown[] }> }) {
  return (await session.call('com.deskconn.ping')).args?.[0]
}

describe('upgradable desktop session', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    setActivePinia(createPinia())
    fake.routed = fake.session('routed')
    fake.directs = []
    fake.failDirect = false
    fake.refuseKey = false
    fake.keys.clear()
    fake.keys.set(realm, { encryptKey: 'routed', decryptKey: 'routed' })
  })

  afterEach(() => {
    useSessionCacheStore().invalidateAll()
    vi.useRealTimers()
  })

  it('reports a lost machine only for its current session', async () => {
    const { store, session } = await connect()
    // Thrown away on purpose: nothing was lost.
    store.invalidate(realm)
    await vi.advanceTimersByTimeAsync(0)
    expect(store.lostAt[realm]).toBeUndefined()

    fake.routed = fake.session('routed2')
    // Kept on routed, so losing it loses the machine.
    fake.failDirect = true
    await store.acquire(realm)
    await vi.advanceTimersByTimeAsync(0)
    // A call failing on the replaced session leaves the fresh one alone.
    store.reportUnreachable(realm, session)
    expect(store.isActive(realm)).toBe(true)
    expect(store.lostAt[realm]).toBeUndefined()

    await fake.routed.lose()
    await vi.advanceTimersByTimeAsync(0)
    expect(store.lostAt[realm]).toBeDefined()
    expect(store.isActive(realm)).toBe(false)
  })

  it('moves calls to direct once it is up', async () => {
    const { store, session } = await connect()

    expect(store.isDirect(realm)).toBe(true)
    expect(await callOn(session)).toBe('direct1')
    expect(fake.keys.get(realm)?.encryptKey).toBe('direct1')
  })

  it('tells a machine that refuses the key from one that takes it or has no direct', async () => {
    expect(await (await connect()).session.refusesKey()).toBe(false)

    useSessionCacheStore().invalidateAll()
    fake.routed = fake.session('routed2')
    fake.refuseKey = true
    expect(await (await connect()).session.refusesKey()).toBe(true)

    useSessionCacheStore().invalidateAll()
    fake.routed = fake.session('routed3')
    fake.failDirect = true
    expect(await (await connect()).session.refusesKey()).toBe(false)
  })

  it('falls back to routed with its keys when direct drops, without disconnecting', async () => {
    const { store, session, disconnects } = await connect()

    await fake.directs[0]!.lose()

    expect(session.isConnected()).toBe(true)
    expect(disconnects()).toBe(0)
    expect(store.isDirect(realm)).toBe(false)
    expect(await callOn(session)).toBe('routed')
    expect(fake.keys.get(realm)?.encryptKey).toBe('routed')
  })

  it('clears keys on fallback when routed had none', async () => {
    fake.keys.clear()
    const { session } = await connect()

    await fake.directs[0]!.lose()

    expect(fake.keys.has(realm)).toBe(false)
    expect(await callOn(session)).toBe('routed')
  })

  it('negotiates direct again after falling back', async () => {
    const { store, session } = await connect()
    await fake.directs[0]!.lose()

    await vi.advanceTimersByTimeAsync(1_000)

    expect(store.isDirect(realm)).toBe(true)
    expect(await callOn(session)).toBe('direct2')
    expect(fake.keys.get(realm)?.encryptKey).toBe('direct2')

    // And again on the next drop.
    await fake.directs[1]!.lose()
    expect(await callOn(session)).toBe('routed')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(await callOn(session)).toBe('direct3')
  })

  it('stays routed after the retries fail', async () => {
    const { store, session } = await connect()
    fake.failDirect = true
    await fake.directs[0]!.lose()

    await vi.advanceTimersByTimeAsync(60_000)
    fake.failDirect = false
    await vi.advanceTimersByTimeAsync(60_000)

    expect(fake.directs).toHaveLength(1)
    expect(store.isDirect(realm)).toBe(false)
    expect(session.isConnected()).toBe(true)
    expect(await callOn(session)).toBe('routed')
  })

  it('disconnects when direct drops onto a routed session that is dead but has not noticed', async () => {
    const { session, disconnects } = await connect()
    fake.routed!.silent = true

    const lost = fake.directs[0]!.lose()
    await vi.advanceTimersByTimeAsync(3_000)
    await lost

    expect(session.isConnected()).toBe(false)
    expect(disconnects()).toBe(1)
  })

  it('disconnects when direct drops because the desktop went away', async () => {
    const { session, disconnects } = await connect()
    // The browser's own connection is fine; the router answers for the missing desktop.
    fake.routed!.pingError = new ApplicationError('wamp.error.no_such_procedure')

    await fake.directs[0]!.lose()

    expect(session.isConnected()).toBe(false)
    expect(disconnects()).toBe(1)
  })

  it('disconnects when routed drops and direct is dead but has not noticed', async () => {
    const { session, disconnects } = await connect()
    fake.directs[0]!.silent = true

    const lost = fake.routed!.lose()
    await vi.advanceTimersByTimeAsync(3_000)
    await lost

    expect(session.isConnected()).toBe(false)
    expect(disconnects()).toBe(1)
  })

  it('stays direct when routed drops and direct still answers', async () => {
    const { session, disconnects } = await connect()

    await fake.routed!.lose()

    expect(session.isConnected()).toBe(true)
    expect(disconnects()).toBe(0)
    expect(await callOn(session)).toBe('direct1')
  })

  it('disconnects when direct drops after routed already went', async () => {
    const { session, disconnects } = await connect()

    await fake.routed!.lose()
    expect(session.isConnected()).toBe(true)
    await fake.directs[0]!.lose()

    expect(session.isConnected()).toBe(false)
    expect(disconnects()).toBe(1)
  })

  it('still disconnects when routed drops before direct is up', async () => {
    fake.failDirect = true
    const { session, disconnects } = await connect()

    await fake.routed!.lose()

    expect(session.isConnected()).toBe(false)
    expect(disconnects()).toBe(1)
  })

  it('leave closes both sessions and stops negotiating direct', async () => {
    const { session, disconnects } = await connect()

    await session.leave()
    await vi.advanceTimersByTimeAsync(60_000)

    expect(fake.routed!.isConnected()).toBe(false)
    expect(fake.directs[0]!.isConnected()).toBe(false)
    expect(fake.directs).toHaveLength(1)
    expect(disconnects()).toBe(1)
  })
})

describe('session encryption keys()', () => {
  it('returns a copy that a later adopt() does not change', async () => {
    const { useSessionEncryptionStore } = await vi.importActual<typeof import('../sessionEncryption')>(
      '../sessionEncryption',
    )
    setActivePinia(createPinia())
    const encryption = useSessionEncryptionStore()
    const routed = { encryptKey: new Uint8Array([1]), decryptKey: new Uint8Array([2]) }
    encryption.adopt(realm, routed)

    const saved = encryption.keys(realm)
    encryption.adopt(realm, { encryptKey: new Uint8Array([3]), decryptKey: new Uint8Array([4]) })

    expect(saved).toEqual({ encryptKey: new Uint8Array([1]), decryptKey: new Uint8Array([2]) })
    expect(encryption.keys('other')).toBeUndefined()
  })
})

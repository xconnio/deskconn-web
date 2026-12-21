import { ApplicationError } from '@xconnio/xconn'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createX25519KeyPair, decryptPayload, deriveSessionKeys, encryptPayload, type EncryptionKeys } from '@/utils/encryption'

// A WAMP session to a machine that, as deskconnd does, keeps one encryption key per session.
// Its calls are in `calls`; `answers` can stand in for what the machine does with one.
const fake = vi.hoisted(() => {
  class Native {
    calls: string[] = []
    answers: Record<string, (args: unknown[]) => unknown> = {}
    // Dead without having noticed: calls never answer.
    silent = false
    connected = true
    keys: unknown
    private handlers: Array<(reason: string) => unknown> = []
    private pending: Array<(err: Error) => void> = []
    constructor(readonly name: string) {}

    call(procedure: string) {
      let sent: unknown[] = []
      const request = {
        args: (...args: unknown[]) => { sent = args; return request },
        kwargs: () => request,
        options: () => request,
        then: (ok: (v: unknown) => unknown, fail: (e: unknown) => unknown) => this.run(procedure, sent).then(ok, fail),
      }
      return request
    }

    private async run(procedure: string, args: unknown[]) {
      if (!this.connected) throw new Error(`${this.name} closed`)
      this.calls.push(procedure)
      const lost = new Promise<never>((_, reject) => this.pending.push(reject))
      lost.catch(() => {})
      const answer = this.silent ? new Promise(() => {}) : (this.answers[procedure]?.(args) ?? this.name)
      return { args: [await Promise.race([answer, lost])] }
    }

    isConnected() { return this.connected }
    onDisconnect(handler: (reason: string) => unknown) { this.handlers.push(handler) }
    async close() { await this.lose('wamp.close.close_realm') }
    async lose(reason = 'wamp.close.network') {
      if (!this.connected) return
      this.connected = false
      for (const reject of this.pending) reject(new Error(`${this.name} closed`))
      for (const handler of this.handlers) await handler(reason)
    }
  }

  // Negotiation and retries are XConn's, and tested there: here a test brings direct up itself.
  class ManagedPeer {
    current?: Native
    closed = false
    callbacks: Array<(path: string) => void> = []
    constructor(readonly hub: Native) { state.peer = this }
    get direct() { return !this.closed && this.current?.connected ? this.current : undefined }
    get path() {
      if (this.closed || !(this.hub.connected || this.direct)) return 'closed'
      return this.direct ? 'direct' : 'routed'
    }
    sessionFor() {
      if (this.path === 'closed') throw new Error('Peer is closed')
      return this.direct ?? this.hub
    }
    onPathChange(callback: (path: string) => void) { this.callbacks.push(callback) }
    changed() { for (const callback of this.callbacks) callback(this.path) }
    connect(native: Native) {
      this.current = native
      native.onDisconnect(() => this.changed())
      this.changed()
    }
    async close() {
      this.closed = true
      this.changed()
      await this.current?.close()
    }
  }

  const state = { Native, ManagedPeer, peer: null as ManagedPeer | null, routed: null as Native | null }
  return state
})
type Native = InstanceType<typeof fake.Native>

vi.mock('@xconnio/xconn', async (original) => ({
  ...(await original<typeof import('@xconnio/xconn')>()),
  ManagedPeer: fake.ManagedPeer,
}))

const { OwnedSession } = await import('@/services/xconn')
vi.mock('../auth', () => ({
  useAuthStore: () => ({
    shellWamp: async () => new OwnedSession(fake.routed as never),
    desktopAuthenticator: async () => null,
  }),
}))

const { useSessionCacheStore } = await import('../sessionCache')
const { encryptedCall } = await import('@/utils/encryptedCall')
const realm = 'desktop-1'

function machine(name: string): Native {
  const native = new fake.Native(name)
  native.answers['com.deskconn.key.exchange'] = async ([clientKey]) => {
    const { publicKey, privateKey } = createX25519KeyPair()
    native.keys = await deriveSessionKeys(privateKey, clientKey as Uint8Array)
    return publicKey
  }
  // Answers which session served it, if it was encrypted with that session's keys.
  native.answers.secret = ([payload]) => {
    const keys = native.keys as EncryptionKeys | undefined
    if (!keys) throw new ApplicationError('wamp.error.operation_failed', { args: ['no session keys found'] })
    const arg = JSON.parse(new TextDecoder().decode(decryptPayload(payload as Uint8Array, keys.encryptKey)))
    return encryptPayload(new TextEncoder().encode(JSON.stringify(`${name}:${arg}`)), keys.decryptKey)
  }
  return native
}

async function connect() {
  const store = useSessionCacheStore()
  const session = (await store.acquire(realm))!
  let disconnects = 0
  session.onDisconnect(() => { disconnects++ })
  return { store, session, peer: fake.peer!, disconnects: () => disconnects }
}

const servedBy = async (session: { call: (procedure: string) => Promise<{ args: unknown[] }> }) =>
  (await session.call('which')).args[0]

beforeEach(() => {
  setActivePinia(createPinia())
  fake.routed = machine('routed')
})

afterEach(() => {
  useSessionCacheStore().invalidateAll()
  vi.useRealTimers()
})

describe('desktop session', () => {
  it('works routed, moves new calls to direct, and falls back when direct is lost', async () => {
    const { store, session, peer, disconnects } = await connect()
    expect(await servedBy(session)).toBe('routed')
    expect(store.isDirect(realm)).toBe(false)

    const first = machine('direct1')
    peer.connect(first)
    expect(store.isDirect(realm)).toBe(true)
    expect(await servedBy(session)).toBe('direct1')

    await first.lose()
    expect(store.isDirect(realm)).toBe(false)
    expect(await servedBy(session)).toBe('routed')

    peer.connect(machine('direct2'))
    expect(await servedBy(session)).toBe('direct2')
    expect(session.isConnected()).toBe(true)
    expect(disconnects()).toBe(0)
    expect(await store.acquire(realm)).toBe(session)
  })

  it('fails an interrupted call without sending it again on routed', async () => {
    const { session, peer } = await connect()
    const direct = machine('direct')
    direct.answers.write = () => new Promise(() => {})
    peer.connect(direct)

    const write = session.call('write')
    await vi.waitFor(() => expect(direct.calls).toContain('write'))
    await direct.lose()

    await expect(write).rejects.toThrow('direct closed')
    expect(fake.routed!.calls).not.toContain('write')
  })

  it.each(['wamp.error.not_authorized', 'wamp.error.authorization_failed'])('tells a machine that refuses the key with %s, once direct, from one that takes it or has no direct', async (uri) => {
    const outdated = await connect()
    const refusing = machine('direct')
    refusing.answers['com.deskconn.ping'] = () => { throw new ApplicationError(uri) }
    const refuses = outdated.session.refusesKey()
    outdated.peer.connect(refusing)
    expect(await refuses).toBe(true)

    outdated.store.invalidate(realm)
    fake.routed = machine('routed2')
    const current = await connect()
    current.peer.connect(machine('direct2'))
    expect(await current.session.refusesKey()).toBe(false)

    current.store.invalidate(realm)
    fake.routed = machine('routed3')
    vi.useFakeTimers()
    const routedOnly = (await connect()).session.refusesKey()
    await vi.advanceTimersByTimeAsync(3_000)
    expect(await routedOnly).toBe(false)
  })

  it('disconnects when direct is lost and routed is dead but has not noticed', async () => {
    const { session, peer, disconnects } = await connect()
    const direct = machine('direct')
    peer.connect(direct)
    fake.routed!.silent = true
    vi.useFakeTimers()

    const lost = direct.lose()
    await vi.advanceTimersByTimeAsync(3_000)
    await lost

    expect(session.isConnected()).toBe(false)
    expect(disconnects()).toBe(1)
  })

  it('disconnects when direct is lost because the desktop went away', async () => {
    const { session, peer, disconnects } = await connect()
    const direct = machine('direct')
    peer.connect(direct)
    // The browser's own connection is fine; the router answers for the missing desktop.
    fake.routed!.answers['com.deskconn.ping'] = () => { throw new ApplicationError('wamp.error.no_such_procedure') }

    await direct.lose()

    expect(session.isConnected()).toBe(false)
    expect(disconnects()).toBe(1)
  })

  it('stays direct when routed is lost, until direct is too', async () => {
    const { session, peer, disconnects } = await connect()
    const direct = machine('direct')
    peer.connect(direct)

    await fake.routed!.lose()
    expect(session.isConnected()).toBe(true)
    expect(disconnects()).toBe(0)
    expect(await servedBy(session)).toBe('direct')

    await direct.lose()
    expect(session.isConnected()).toBe(false)
    expect(disconnects()).toBe(1)
  })

  it('disconnects when routed is lost and direct is dead but has not noticed', async () => {
    const { session, peer, disconnects } = await connect()
    const direct = machine('direct')
    peer.connect(direct)
    direct.silent = true
    vi.useFakeTimers()

    const lost = fake.routed!.lose()
    await vi.advanceTimersByTimeAsync(3_000)
    await lost

    expect(session.isConnected()).toBe(false)
    expect(disconnects()).toBe(1)
  })

  it('leave closes both sessions', async () => {
    const { session, peer, disconnects } = await connect()
    const direct = machine('direct')
    peer.connect(direct)

    await session.leave()

    expect(fake.routed!.connected).toBe(false)
    expect(direct.connected).toBe(false)
    expect(disconnects()).toBe(1)
  })

  it('reports a lost machine only for its current session', async () => {
    const { store, session } = await connect()
    // Thrown away on purpose: nothing was lost.
    store.invalidate(realm)
    expect(store.lostAt[realm]).toBeUndefined()

    fake.routed = machine('routed2')
    await store.acquire(realm)
    // A call failing on the replaced session leaves the fresh one alone.
    store.reportUnreachable(realm, session)
    expect(store.isActive(realm)).toBe(true)
    expect(store.lostAt[realm]).toBeUndefined()

    await fake.routed.lose()
    expect(store.lostAt[realm]).toBeDefined()
    expect(store.isActive(realm)).toBe(false)
  })
})

describe('encrypted calls', () => {
  const secret = (session: Parameters<typeof encryptedCall>[0], arg: number) => encryptedCall<string>(session, 'secret', arg)
  const exchanges = (native: Native) => native.calls.filter((c) => c === 'com.deskconn.key.exchange').length

  it('use the keys of the session that carries them, through upgrade and fallback', async () => {
    const { session, peer } = await connect()
    expect(await secret(session, 1)).toBe('routed:1')

    const direct = machine('direct')
    peer.connect(direct)
    expect(await Promise.all([secret(session, 2), secret(session, 3)])).toEqual(['direct:2', 'direct:3'])

    await direct.lose()
    expect(await secret(session, 4)).toBe('routed:4')
    // Once per session, also when asked for at the same time.
    expect([exchanges(fake.routed!), exchanges(direct)]).toEqual([1, 1])
  })

  it('stay on their session when direct comes up during the key exchange', async () => {
    const { session, peer } = await connect()
    const exchange = fake.routed!.answers['com.deskconn.key.exchange']!
    let go!: () => void
    const held = new Promise<void>((resolve) => { go = resolve })
    fake.routed!.answers['com.deskconn.key.exchange'] = async (args) => { await held; return exchange(args) }

    const call = secret(session, 1)
    await vi.waitFor(() => expect(exchanges(fake.routed!)).toBe(1))
    peer.connect(machine('direct'))
    go()

    expect(await call).toBe('routed:1')
    expect(await secret(session, 2)).toBe('direct:2')
  })

  it('exchange new keys once when the machine lost theirs', async () => {
    const { session } = await connect()
    await secret(session, 1)
    fake.routed!.keys = undefined

    expect(await Promise.all([secret(session, 2), secret(session, 3)])).toEqual(['routed:2', 'routed:3'])
    expect(exchanges(fake.routed!)).toBe(2)
  })

  it('are not sent again when their session is lost', async () => {
    const { session, peer } = await connect()
    const direct = machine('direct')
    direct.answers.secret = () => new Promise(() => {})
    peer.connect(direct)

    const call = secret(session, 1)
    await vi.waitFor(() => expect(direct.calls).toContain('secret'))
    await direct.lose()

    await expect(call).rejects.toThrow('direct closed')
    expect(fake.routed!.calls).not.toContain('secret')
  })
})

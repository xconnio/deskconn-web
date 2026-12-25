import { ApplicationError } from '@xconnio/xconn'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// The router, as connection.ts reaches it: joins and calls are recorded and answered here.
const router = vi.hoisted(() => ({
  joins: [] as { realm: string; login: string; connection: number }[],
  connections: 0,
  failure: undefined as Error | undefined,
  calls: [] as { realm: string; uri: string; args: unknown[]; kwargs?: unknown }[],
  refuse: new Set<string>(), // realms whose login is refused
  offline: new Set<string>(), // machines' realms, not served while the machine is away
  answers: {} as Record<string, unknown[]>,
  closed: 0,
  connected: true,
  // Direct (WebRTC) sessions to machines: over which signaling session, and closed how often.
  direct: [] as { realm: string; login: string; signaling: unknown }[],
  directClosed: 0,
}))

vi.mock('../src/lib/connection', () => ({
  CLOUD_REALM: 'com.deskconn',
  config: { WEB_APP_URL: 'https://web.example' },
  ticketLogin: (id: string, ticket: string) => `ticket ${id} ${ticket}`,
  anonymousLogin: (authid: string) => `anonymous ${authid}`,
  connectDirect: async (signaling: unknown, realm: string, login: string) => {
    router.direct.push({ realm, login, signaling })
    return {
      direct: true,
      isConnected: () => router.connected,
      connection: { close: async () => void router.directClosed++ },
    }
  },
  keyLogin: (email: string, key: string) => `key ${email} ${key}`,
  join: async (realm: string, login: string) => {
    if (router.failure) throw router.failure
    router.joins.push({ realm, login, connection: ++router.connections })
    if (router.refuse.has(realm)) throw new Error('wamp.error.authentication_failed')
    if (router.offline.has(realm)) throw new Error('received ABORT: io.xconn.error.resource_offline')
    return {
      call: (uri: string) => ({
        args: (...args: unknown[]) => ({
          send: () => answer(realm, uri, args),
          kwargs: (kwargs: unknown) => ({ send: () => answer(realm, uri, args, kwargs) }),
        }),
        send: () => answer(realm, uri, []),
      }),
      isConnected: () => router.connected,
      close: async () => void router.closed++,
    }
  },
}))

// The web app's sessions, which sign-in uses through its authService.
vi.mock('@/services/wamp', () => {
  const session = (realm: string, login: string) => {
    router.joins.push({ realm, login, connection: 0 })
    return {
      call: (uri: string, args: unknown[] = []) => answer(realm, uri, args),
      leave: async () => void router.closed++,
    }
  }
  return {
    wampService: {
      connectWithCRA: async (email: string, password: string) => session('com.deskconn', `password ${email} ${password}`),
      connectWithCryptosign: async (email: string, key: string, realm: string) => session(realm, `key ${email} ${key}`),
    },
  }
})
// The web app's config reads its runtime settings from window.
vi.stubGlobal('window', {})
const page = { pathname: '/s/abc', hash: '', assigned: '' }
vi.stubGlobal('location', {
  get pathname() { return page.pathname },
  get hash() { return page.hash },
  assign: (url: string) => void (page.assigned = url),
})
vi.stubGlobal('history', { replaceState: (_: unknown, __: string, path: string) => void (page.pathname = path) })

async function answer(realm: string, uri: string, args: unknown[], kwargs?: unknown) {
  router.calls.push({ realm, uri, args, ...(kwargs === undefined ? {} : { kwargs }) })
  const result = router.answers[uri]
  if (!result) throw new ApplicationError('wamp.error.no_such_procedure')
  return { args: result }
}

// openShare itself is tested in shareStream.test.ts: here, only what it's given.
const opened = vi.hoisted(() => ({ with: [] as unknown[] }))
vi.mock('../src/lib/shareStream', async (actual) => ({
  ...(await actual<typeof import('../src/lib/shareStream')>()),
  openShare: async (...args: unknown[]) => {
    opened.with.push(args)
    return { content: { content_type: 'secret' }, close: async () => {} }
  },
}))

const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
})
const tabStore = new Map<string, string>()
vi.stubGlobal('sessionStorage', {
  getItem: (k: string) => tabStore.get(k) ?? null,
  setItem: (k: string, v: string) => void tabStore.set(k, v),
  removeItem: (k: string) => void tabStore.delete(k),
})

const { LOGIN_EXPIRED, Machine, ShareVisit, mine, received, revoke } = await import('../src/lib/share')
const { ShareError } = await import('../src/lib/shareStream')
const { currentLogin, finishSignIn, startSignIn } = await import('../src/lib/auth')
const { messageFor } = await import('../src/lib/messages')
const { parseToken } = await import('../src/lib/shareCrypto')

const INFO = { id: 'oKGio6SlpqeoqaqrrK2urw', realm: 'realm-1', machine_public_key: 'cd'.repeat(32), status: 'available' }
// A named user's share.info: with the guest login to the machine's realm.
const NAMED = { ...INFO, guest_authid: `${INFO.id}.0123`, guest_ticket: 'guest-ticket' }
const login = { email: 'a@example.com', privateKey: 'ab'.repeat(32), publicKey: 'ef'.repeat(32) }
const guest = (ticket = 'guest-ticket') => `ticket ${NAMED.guest_authid} ${ticket}`

beforeEach(() => {
  Object.assign(router, {
    failure: undefined, joins: [], calls: [], refuse: new Set(), offline: new Set(), answers: {}, closed: 0, connections: 0, connected: true, direct: [], directClosed: 0,
  })
  opened.with = []
  store.clear()
  tabStore.clear()
})

describe('ShareVisit', () => {
  it('looks a public link up with its ticket, joins the machine with it, and has its content key', async () => {
    router.answers['com.deskconn.share.info'] = [INFO]
    const token = parseToken('oKGio6SlpqeoqaqrrK2urwABAgMEBQYHCAkKCwwNDg8QERITFBUWFxgZGhscHR4f')!
    const visit = await ShareVisit.start(token)
    expect(visit.info.realm).toBe('realm-1')
    const ticket = 'cpgYcwIQ-_HowGvRJhaOkuWyG8YL1JL07WCGAdYgqC0'
    expect(router.calls).toEqual([
      { realm: 'com.deskconn', uri: 'com.deskconn.share.info', args: [INFO.id], kwargs: { ticket } },
    ])

    // Looking it up used a connection of its own, closed once done.
    expect(router.closed).toBe(1)

    const download = await visit.open()
    const machineLogin = `ticket ${INFO.id} ${ticket}`
    // Looked up anonymously; the machine's realm is joined through the router only to connect to
    // the machine directly, with the ticket: the download goes over that.
    expect(router.joins).toEqual([
      { realm: 'com.deskconn', login: 'anonymous deskconn-cli', connection: 1 },
      { realm: 'realm-1', login: machineLogin, connection: 2 },
    ])
    expect(router.direct).toEqual([{ realm: 'realm-1', login: machineLogin, signaling: expect.anything() }])
    // Its streams all go over that session; closing a stream leaves the connection open.
    const [first, second] = await Promise.all([download.open(), download.open()])
    await first.close()
    await second.close()
    expect(opened.with).toHaveLength(2)
    const [[sessionA], [sessionB]] = opened.with as unknown[][]
    expect(sessionA).toBe(sessionB)
    expect(sessionA).toMatchObject({ direct: true })
    expect(router.closed).toBe(1)
    // Closing the download closes the direct connection, and the router's.
    await download.close()
    expect(router.directClosed).toBe(1)
    expect(router.closed).toBe(2)
    const [, shareId, proof] = opened.with[0] as [unknown, string, { contentKey: Uint8Array }]
    expect(shareId).toBe(INFO.id)
    expect(Buffer.from(proof.contentKey).toString('hex')).toBe(
      'eb884a7bcf4110ef71d3d22189938cc71cdc037184af105b2cb1fdf4c100e9c1',
    )
  })

  it('keeps one connection to the machine for the page, and makes a new one after reset', async () => {
    router.answers['com.deskconn.share.info'] = [NAMED]
    const visit = await ShareVisit.start({ shareId: INFO.id, login })
    const machine = new Machine(() => visit)
    const [a, b] = await Promise.all([machine.get(), machine.get()])
    expect(a).toBe(b)
    expect(router.connections).toBe(2) // the look-up's, and the machine's
    await machine.reset()
    expect(router.closed).toBe(2)
    expect(await machine.get()).not.toBe(a)
    expect(router.connections).toBe(3)

    // A failed request (a file that can't be read) keeps the session: a new one is a new download.
    const c = await machine.get()
    await machine.failed()
    expect(await machine.get()).toBe(c)
    // A connection that failed is made again.
    router.connected = false
    await machine.failed()
    router.connected = true
    expect(await machine.get()).not.toBe(c)
    expect(router.connections).toBe(4)
  })

  it('looks a named share up with the login key and joins the machine as its guest', async () => {
    router.answers['com.deskconn.share.info'] = [NAMED]
    const visit = await ShareVisit.start({ shareId: INFO.id, login })
    expect(router.calls[0]).toMatchObject({ args: [INFO.id], kwargs: {} })
    await (await visit.open()).open()
    expect(router.joins.map((j) => j.login)).toEqual([`key ${login.email} ${login.privateKey}`, guest()])
    expect(router.direct.map((d) => d.login)).toEqual([guest()])
    // The machine checks the key exchange is signed with the login key, and proves its own.
    expect(opened.with[0]).toEqual([
      expect.anything(),
      INFO.id,
      { login, machinePublicKey: INFO.machine_public_key },
    ])
  })

  it('looks a named share up again for a fresh guest ticket before it expires', async () => {
    vi.useFakeTimers()
    try {
      router.answers['com.deskconn.share.info'] = [NAMED]
      const visit = await ShareVisit.start({ shareId: INFO.id, login })
      await visit.open()
      vi.advanceTimersByTime(6 * 60 * 1000)
      router.answers['com.deskconn.share.info'] = [{ ...NAMED, guest_ticket: 'fresh' }]
      await visit.open()
      expect(router.calls).toHaveLength(2)
      expect(router.joins.map((j) => j.login).at(-1)).toBe(guest('fresh'))
    } finally {
      vi.useRealTimers()
    }
  })

  it('says the machine is offline when its realm isn’t served', async () => {
    router.answers['com.deskconn.share.info'] = [NAMED]
    const visit = await ShareVisit.start({ shareId: INFO.id, login })
    router.offline.add('realm-1')
    await expect(visit.open()).rejects.toMatchObject({ uri: 'machine_offline' })
    router.offline.clear()
    router.refuse.add('realm-1')
    await expect(visit.open()).rejects.toMatchObject({ uri: 'machine_refused' })
    expect(messageFor(new ShareError('machine_offline'))).toContain('offline')
  })

  it('keeps a network failure distinct from an expired login', async () => {
    const failure = new ShareError('unreachable')
    router.failure = failure
    await expect(received(login)).rejects.toBe(failure)
  })

  it('says why a login was refused', async () => {
    router.refuse.add('com.deskconn')
    const token = parseToken('oKGio6SlpqeoqaqrrK2urwABAgMEBQYHCAkKCwwNDg8QERITFBUWFxgZGhscHR4f')!
    // A public link isn't signed in: it's no reason to sign in again.
    await expect(ShareVisit.start(token)).rejects.not.toMatchObject({ uri: LOGIN_EXPIRED })
    await expect(ShareVisit.start({ shareId: INFO.id, login })).rejects.toMatchObject({ uri: LOGIN_EXPIRED })
    await expect(received(login)).rejects.toMatchObject({ uri: LOGIN_EXPIRED })
  })

  it('lists what’s been shared with the user, one share per argument', async () => {
    router.answers['com.deskconn.share.received'] = [{ id: 'a' }, { id: 'b' }]
    expect((await received(login)).map((s) => s.id)).toEqual(['a', 'b'])
  })

  it('lists the user’s own shares, and revokes one, with their key', async () => {
    router.answers['com.deskconn.share.list'] = [{ id: 'a' }, { id: 'b' }]
    router.answers['com.deskconn.share.revoke'] = []
    expect((await mine(login)).map((s) => s.id)).toEqual(['a', 'b'])
    await revoke(login, 'a')
    expect(router.calls.at(-1)).toEqual({ realm: 'com.deskconn', uri: 'com.deskconn.share.revoke', args: ['a'] })
    expect(router.joins.map((j) => j.login)).toEqual(Array(2).fill(`key ${login.email} ${login.privateKey}`))
    expect(router.closed).toBe(2)
    router.refuse.add('com.deskconn')
    await expect(revoke(login, 'a')).rejects.toMatchObject({ uri: LOGIN_EXPIRED })
  })
})

describe('sign-in', () => {
  // Back from the web app at /signin, with what it put in the fragment.
  async function comeBack(code: string, state: string) {
    page.pathname = '/signin'
    page.hash = `#${new URLSearchParams({ code, state })}`
    return finishSignIn()
  }

  it('signs in through the web app, and keeps the key until it expires', async () => {
    await startSignIn()
    const sent = new URL(page.assigned)
    expect(sent.origin + sent.pathname).toBe('https://web.example/share/authorize')
    const challenge = sent.searchParams.get('challenge')!
    const state = sent.searchParams.get('state')!
    // Only sha256 of the verifier leaves the tab, and never the key.
    expect(challenge).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(page.assigned).not.toContain(JSON.parse(tabStore.get('deskconn-share-signin')!).publicKey)

    const expires = new Date(Date.now() + 3_600_000).toISOString()
    router.answers['com.deskconn.share.signin.redeem'] = [{ authid: 'a@example.com', expires_at: expires }]
    expect(await comeBack('the-code', state)).toBe('/s/abc')

    expect(router.joins[0]).toMatchObject({ realm: 'com.deskconn', login: 'anonymous deskconn-cli' })
    const [code, verifier, publicKey] = router.calls[0]!.args as string[]
    expect(code).toBe('the-code')
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)))
    expect(Buffer.from(digest).toString('base64url')).toBe(challenge)
    const saved = currentLogin()!
    expect(saved).toMatchObject({ email: 'a@example.com', publicKey, expiresAt: expires })
    expect(router.closed).toBe(1)
    // The code is gone from the address bar.
    expect(page.pathname).toBe('/')

    store.set('deskconn-share-login', JSON.stringify({ ...saved, expiresAt: new Date(Date.now() - 1).toISOString() }))
    expect(currentLogin()).toBeNull()
    expect(store.size).toBe(0)
    store.set('deskconn-share-login', 'not json')
    expect(currentLogin()).toBeNull()
  })

  it('takes no code this tab didn’t ask for', async () => {
    router.answers['com.deskconn.share.signin.redeem'] = [{ authid: 'a@example.com', expires_at: '' }]
    // A code someone else got, sent to this tab: no sign-in was started here.
    await expect(comeBack('their-code', 'their-state')).rejects.toThrow('sign_in_invalid')
    // One started here, but answered with another state.
    await startSignIn()
    await expect(comeBack('their-code', 'their-state')).rejects.toThrow('sign_in_invalid')
    expect(router.calls).toEqual([])
    expect(currentLogin()).toBeNull()
    expect(messageFor(new Error('sign_in_invalid'))).toMatch(/Sign in again/)
  })
})

describe('messageFor', () => {
  it('turns errors into sentences', () => {
    expect(messageFor(new ShareError('io.xconn.error.share_expired'))).toBe('This share has expired.')
    expect(messageFor(new ShareError('wamp.error.not_authorized'))).toMatch(/isn’t for the account/)
    expect(messageFor(new Error('unreachable: Opening handshake failed.'))).toMatch(/Couldn’t reach Deskconn/)
    expect(messageFor(new Error('no_direct_connection: timeout'))).toMatch(/straight to the sender’s computer/)
    // Unknown errors keep their own words.
    expect(messageFor(new ShareError('read_failed', 'not in the shared folder'))).toBe('not in the shared folder')
    expect(messageFor(new ApplicationError('io.xconn.error.other', { args: ['Something specific'] }))).toBe('Something specific')
    expect(messageFor('?')).toBe('Something went wrong. Try again.')
  })
})

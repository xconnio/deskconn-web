import { ref, computed } from 'vue'
import { defineStore } from 'pinia'
import { ApplicationError, CryptoSignAuthenticator } from '@/services/xconn'
import {
  wampService,
  normalizeStandaloneURL,
  standaloneAuthenticator,
  type StandaloneCreds,
  type WampSession,
} from '../services/wamp'
import { STANDALONE_REALM } from '../config'
import { authService } from '../services/authService'
import { SecureStorage } from '../services/storageService'
import { generateKeys } from '../utils/crypto'
import { type User } from '../types'
import { useSessionCacheStore } from './sessionCache'
import { useSettingsStore } from './settings'
import { forgetTokens } from '../services/terminalStream'

const STANDALONE_CREDS_KEY = 'standalone_credentials'

// The key from signing in, stored per user. A renewal stores its new key as `pending` until
// it's confirmed: renewing ends the old key's sessions, possibly before the reply arrives.
interface PrincipalCreds {
  privateKey: string
  publicKey: string
  // Milliseconds since the epoch; an ISO string in keys saved before xconn-iam. null: never
  // expires; missing: not known, so it's renewed, which tells.
  expiresAt?: number | string | null
  // Renewing no longer moves the expiry later: the key has reached its longest lifetime.
  capped?: boolean
  pending?: { privateKey: string; publicKey: string }
}

const principalKey = (userId: string) => `principal_credentials_${userId}`

async function readPrincipal(userId: string): Promise<PrincipalCreds | null> {
  const stored = await SecureStorage.getItem(principalKey(userId))
  return stored ? JSON.parse(stored) : null
}

async function savePrincipal(userId: string, creds: PrincipalCreds) {
  await SecureStorage.setItem(principalKey(userId), JSON.stringify(creds))
}

// Tells this user's other tabs that the key changed, as their sessions with the old one end.
const renewals = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('deskconn-principal')

export const useAuthStore = defineStore('auth', () => {
  // State

  const user = ref<User | null>(JSON.parse(localStorage.getItem('currentUser') || 'null'))
  const session = ref<WampSession | null>(null)
  const pendingUsername = ref<string | null>(localStorage.getItem('pending_verification_user'))
  const pendingLoginUsername = ref<string | null>(null)
  const pendingLoginPassword = ref<string | null>(null)
  // Set while logged in to a standalone machine (no cloud account, no `session`).
  const standalone = ref<StandaloneCreds | null>(null)

  // Getters
  const isAuthenticated = computed(() => !!user.value)

  // Helper: Persist user state
  function setUser(userData: User | null) {
    user.value = userData
    if (userData) {
      localStorage.setItem('currentUser', JSON.stringify(userData))
    } else {
      localStorage.removeItem('currentUser')
    }
  }

  // Actions
  async function register(form: { username: string; name: string; password: string }) {
    try {
      const { result, session: s } = await authService.register(form)
      console.dir(result)

      // Store session and username for verification step
      session.value = s
      pendingUsername.value = form.username
      localStorage.setItem('pending_verification_user', form.username)

      // A stale login-OTP flow must not shadow this new pending verification
      pendingLoginUsername.value = null
      pendingLoginPassword.value = null

      return result
    } catch (err) {
      session.value = null
      throw err
    }
  }

  async function verifyAccount(code: string) {
    const username = pendingUsername.value
    if (!username) {
      throw new Error('No pending registration found.')
    }

    let s = session.value
    let createdNewSession = false
    if (!s) {
      console.log('Restoring registrar session for verification...')
      s = await authService.getRegistrarSession()
      createdNewSession = true
    }

    // Principal keypair — same account-level identity used at login (see
    // verifyLoginOtp), so verification can log the user straight in.
    const { privateKey: principalPrivateKey, publicKey: principalPublicKey } = await generateKeys()

    let verifyResult
    try {
      verifyResult = await authService.verifyAccount(s, username, code, principalPublicKey)
      console.dir(verifyResult)
    } finally {
      await s.leave().catch(console.error)
      if (session.value === s || createdNewSession) {
        session.value = null
      }
    }

    pendingUsername.value = null
    localStorage.removeItem('pending_verification_user')

    const principalExpiresAt = verifyResult?.args?.[0]?.principal?.expires_at

    // Verified — the freshly-registered principal key logs the user in
    // immediately, no separate login step required.
    const { session: authSession, result } = await authService.autoLogin(username, principalPrivateKey)
    session.value = authSession

    const userDetails = result.args[0]
    if (!userDetails || !userDetails.id) {
      await authSession.leave()
      throw new Error('Invalid user details received')
    }

    await completeAuthSession(
      userDetails,
      principalPrivateKey,
      principalPublicKey,
      principalExpiresAt,
    )

    return verifyResult
  }

  async function resendOtp() {
    const username = pendingUsername.value
    if (!username) {
      throw new Error('No pending registration found.')
    }

    try {
      const { result, session: s } = await authService.resendOtp(session.value, username)
      console.dir(result)

      // Update session if it was restored/created
      if (!session.value) {
        session.value = s
      }
      return result
    } catch (err) {
      throw err
    }
  }

  async function forgotPassword(email: string) {
    try {
      const { result, session: s, error } = await authService.forgotPassword(email)
      if (error) throw error

      session.value = s
      return result
    } catch (err) {
      session.value = null
      throw err
    }
  }

  async function resetPassword(email: string, password: string, otp: string) {
    const s = session.value
    try {
      const { result, session: newSession } = await authService.resetPassword(
        s,
        email,
        password,
        otp,
      )

      if (newSession) {
        await newSession.leave().catch(console.error)
      }
      session.value = null
      return result
    } catch (err) {
      throw err
    }
  }

  async function login(username: string, password: string) {
    // Password checked server-side; on success an OTP is emailed and login
    // completes in verifyLoginOtp once the code is confirmed.
    const { session: s } = await authService.requestLoginOtp(username, password)
    await s.leave().catch(console.error)

    pendingLoginUsername.value = username
    pendingLoginPassword.value = password

    // A stale registration-verify flow must not shadow this new pending login
    pendingUsername.value = null
    localStorage.removeItem('pending_verification_user')
  }

  // Persists the principal keypair and marks the user as logged in. Shared by
  // login and registration verification, since both end the same way: a
  // freshly-verified principal key and an authenticated session.
  async function completeAuthSession(
    userDetails: User,
    principalPrivateKey: string,
    principalPublicKey: string,
    principalExpiresAt: number | null | undefined,
  ) {
    const userId = userDetails.id

    await SecureStorage.setItem(
      `principal_credentials_${userId}`,
      JSON.stringify({
        privateKey: principalPrivateKey,
        publicKey: principalPublicKey,
        expiresAt: principalExpiresAt,
      }),
    )

    // Keys from before xconn-iam, which machines no longer accept.
    await SecureStorage.removeItem(`device_credentials_${userId}`)

    localStorage.setItem('last_active_user', String(userId))
    setUser(userDetails)
  }

  async function verifyLoginOtp(code: string) {
    const username = pendingLoginUsername.value
    const password = pendingLoginPassword.value
    if (!username || !password) {
      throw new Error('No pending login found.')
    }

    // Principal keypair: the account-level identity used to re-establish the
    // session on reload (autoLogin), and to sign in to machines. Short-lived
    // (server-side expiry), renewed while in use, and removed again on logout.
    const { privateKey: principalPrivateKey, publicKey: principalPublicKey } = await generateKeys()

    const verifyResult = await authService.verifyLoginOtp(null, username, password, code, principalPublicKey)
    const principalExpiresAt = verifyResult?.args?.[0]?.expires_at

    // OTP confirmed, continue as the principal just registered, via cryptosign.
    const { session: s, result } = await authService.autoLogin(username, principalPrivateKey)
    session.value = s

    const userDetails = result.args[0]
    if (!userDetails || !userDetails.id) {
      await s.leave()
      throw new Error('Invalid user details received')
    }

    console.dir(userDetails)

    await completeAuthSession(userDetails, principalPrivateKey, principalPublicKey, principalExpiresAt)

    pendingLoginUsername.value = null
    pendingLoginPassword.value = null
  }

  // Signs in with a key granted elsewhere: the files or terminal site's, signed in through the web app.
  // expiresAt: ISO; null, never.
  async function signInWithKey(email: string, privateKey: string, publicKey: string, expiresAt: string | null) {
    const { session: s, result } = await authService.autoLogin(email, privateKey)
    const userDetails = result.args[0]
    if (!userDetails || !userDetails.id) {
      await s.leave()
      throw new Error('Invalid user details received')
    }
    await completeAuthSession(userDetails, privateKey, publicKey, expiresAt ? Date.parse(expiresAt) : null)
    session.value = s
  }

  async function getStoredCreds(storagePrefix: string) {
    const lastUserId = localStorage.getItem('last_active_user')
    const storedUserStr = localStorage.getItem('currentUser')

    if (!lastUserId || !storedUserStr) return false

    // Direct SecureStorage access (No migration)
    const storedCredsStr = await SecureStorage.getItem(`${storagePrefix}_${lastUserId}`)

    const storedUser = JSON.parse(storedUserStr)
    const authId = storedUser.email

    if (!storedCredsStr || !authId) return false

    return { authId, ...(JSON.parse(storedCredsStr) as PrincipalCreds) }
  }

  // The keypair created at login: it signs in to the cloud and to machines, and is
  // renewed before it expires (renewIfExpiringSoon).
  async function getPrincipalCreds() {
    return getStoredCreds('principal_credentials')
  }

  // Logs straight in to one machine running `deskconnd --standalone`. Connecting once
  // checks the credentials; the desktop opens its own sessions via shellWamp.
  async function loginStandalone(input: StandaloneCreds) {
    const creds = { ...input, url: normalizeStandaloneURL(input.url) }
    const s = await wampService.connectStandalone(creds, STANDALONE_REALM)
    await s.leave().catch(console.error)

    await SecureStorage.setItem(STANDALONE_CREDS_KEY, JSON.stringify(creds))
    standalone.value = creds
    setUser({ id: 'standalone', name: creds.authId })
  }

  async function shellWamp(realm: string) {
    if (standalone.value) return wampService.connectStandalone(standalone.value, realm)

    const creds = await getPrincipalCreds()
    if (!creds) return false

    return await authService.shellDesktop(creds.authId, creds.privateKey, realm)
  }

  async function desktopAuthenticator() {
    if (standalone.value) return standaloneAuthenticator(standalone.value)

    const creds = await getPrincipalCreds()
    if (!creds) return null
    return new CryptoSignAuthenticator(creds.authId, creds.privateKey, {})
  }

  async function shellWebRTC(realm: string, routed: WampSession) {
    const authenticator = await desktopAuthenticator()
    if (!authenticator) return false
    return await authService.shellWebRTCDesktop(authenticator, realm, routed)
  }

  // Drops a principal key that's no longer good (expired/deleted/rejected)
  // instead of retrying it forever on every load, and clears the stale
  // "logged in" state so the router sends the user back to /login.
  async function clearStalePrincipal() {
    const staleUserId = localStorage.getItem('last_active_user')
    if (staleUserId) await SecureStorage.removeItem(`principal_credentials_${staleUserId}`)
    localStorage.removeItem('last_active_user')
    setUser(null)
  }

  // Renews the key once it's close enough to expiry that it might lapse before the
  // user's next visit; otherwise they'd be logged out with no chance to renew.
  const PRINCIPAL_ROTATE_THRESHOLD_MS = 5 * 24 * 60 * 60 * 1000

  function expiresSoon(creds: PrincipalCreds) {
    if (creds.capped || creds.expiresAt === null) return false
    if (creds.expiresAt === undefined) return true
    return new Date(creds.expiresAt).getTime() - Date.now() <= PRINCIPAL_ROTATE_THRESHOLD_MS
  }

  // Makes the pending key the one in use.
  async function promotePending(userId: string, creds: PrincipalCreds, expiresAt: number | null | undefined) {
    const old = creds.expiresAt ? new Date(creds.expiresAt).getTime() : null
    // Not known (undefined) rather than the old key's: that may be past already.
    await savePrincipal(userId, {
      ...creds.pending!,
      expiresAt,
      capped: expiresAt != null && old != null && expiresAt <= old,
    })
    renewals?.postMessage(userId)
  }

  async function pendingExpiry(s: WampSession, publicKey: string) {
    const principals = await authService.listPrincipals(s).catch(() => [])
    return principals.find((p) => p.public_key === publicKey)?.expires_at
  }

  // Returns the session to keep, signed in with whichever key is now in use, or null if
  // the old key's session ended and the new key couldn't sign in now (the next load will).
  // Tabs renew one at a time, and a tab that finds the key renewed already signs in with
  // the new one. Never throws: a failed renewal keeps the key.
  async function renewIfExpiringSoon(
    s: WampSession,
    authId: string,
    userId: string,
    signedInWith: string,
  ): Promise<WampSession | null> {
    const signIn = (privateKey: string) =>
      authService.autoLogin(authId, privateKey).then(
        ({ session }) => session,
        (e) => {
          console.error('Signing in with the renewed key failed', e)
          return null
        },
      )
    const renew = async (): Promise<WampSession | null> => {
      const creds = await readPrincipal(userId)
      if (!creds) return s
      // Renewed by another tab after this one signed in with the old key, which it ended.
      if (creds.publicKey !== signedInWith) {
        s.leave().catch(() => {})
        return signIn(creds.privateKey)
      }
      if (!expiresSoon(creds)) return s
      const next = await generateKeys()
      await savePrincipal(userId, { ...creds, pending: next })
      let reply
      try {
        reply = await authService.rotatePrincipal(s, creds.publicKey, next.publicKey)
      } catch (e) {
        if (e instanceof ApplicationError) {
          // Refused: nothing changed.
          console.error('Principal rotation refused', e)
          await savePrincipal(userId, creds)
          return s
        }
        // Possibly done, its reply lost: the new key stays pending, tried if the old one is gone.
        console.warn('Principal rotation got no reply', e)
        reply = null
      }
      let expiresAt: number | null | undefined = reply ? (reply.args?.[0]?.expires_at ?? null) : undefined
      const fresh = await signIn(next.privateKey)
      if (!fresh) {
        if (!reply) return s
        // Renewed, which ended the old key's sessions: the next load signs in with the new key.
        await promotePending(userId, { ...creds, pending: next }, expiresAt)
        return null
      }
      if (!reply) expiresAt = await pendingExpiry(fresh, next.publicKey)
      await promotePending(userId, { ...creds, pending: next }, expiresAt)
      s.leave().catch(() => {})
      // The old key's machine sessions ended too: they reconnect when next used.
      useSessionCacheStore().invalidateAll()
      return fresh
    }
    try {
      return await (navigator.locks ? navigator.locks.request(principalKey(userId), renew) : renew())
    } catch (e) {
      console.error('Renewing the key failed', e)
      return s
    }
  }

  // Another tab renewed the key, which ended this tab's sessions with the old one.
  renewals?.addEventListener('message', async ({ data: userId }) => {
    if (!session.value || localStorage.getItem('last_active_user') !== userId) return
    const creds = await getPrincipalCreds()
    if (!creds) return
    useSessionCacheStore().invalidateAll()
    const old = session.value
    try {
      session.value = (await authService.autoLogin(creds.authId, creds.privateKey)).session
    } catch (e) {
      console.error('Reconnecting with the renewed key failed', e)
      session.value = null
    }
    old.leave().catch(() => {})
  })

  // The router refused the key, rather than being out of reach.
  const refused = (e: unknown) => /authentication_failed|principal expired/.test(String(e))

  async function autoLogin(retried = false): Promise<boolean> {
    // Standalone: nothing to check up front, an unreachable machine shows as disconnected.
    const standaloneCreds = await SecureStorage.getItem(STANDALONE_CREDS_KEY)
    if (standaloneCreds) {
      standalone.value = JSON.parse(standaloneCreds)
      setUser({ id: 'standalone', name: standalone.value!.authId })
      return true
    }

    const creds = await getPrincipalCreds()
    if (!creds) {
      // No principal creds — either a fresh browser, or a session left over
      // from before principal creds existed. Either way `user` must not stay
      // stale-authenticated, or the router bounces /login back to / forever.
      await clearStalePrincipal()
      return false
    }

    const userId = localStorage.getItem('last_active_user')!
    try {
      let signedIn
      let signedInWith = creds.publicKey
      try {
        // An expired key would be refused anyway.
        if (creds.expiresAt && new Date(creds.expiresAt) <= new Date()) throw new Error('principal expired')
        signedIn = await authService.autoLogin(creds.authId, creds.privateKey)
      } catch (e) {
        // A renewal whose reply was lost: the old key is gone, the new one is pending.
        if (!creds.pending) throw e
        signedIn = await authService.autoLogin(creds.authId, creds.pending.privateKey)
        signedInWith = creds.pending.publicKey
        await promotePending(userId, creds, await pendingExpiry(signedIn.session, creds.pending.publicKey))
      }
      const { session: s, result } = signedIn

      const userDetails = result.args[0]
      if (!userDetails || !userDetails.id) {
        await s.leave()
        await clearStalePrincipal()
        return false
      }

      console.dir(userDetails)
      // Update local user state in case details changed on server
      setUser(userDetails)

      await SecureStorage.removeItem(`device_credentials_${userId}`)
      // Published only now: pages start calls on it, and renewing ends the old key's session.
      session.value = await renewIfExpiringSoon(s, creds.authId, userId, signedInWith)

      return true
    } catch (e) {
      console.error('Auto-login failed', e)
      // Another tab renewed the key meanwhile: try what it stored, once.
      const now = await getPrincipalCreds()
      const changed =
        now && (now.publicKey !== creds.publicKey || now.pending?.publicKey !== creds.pending?.publicKey)
      if (changed && !retried) return autoLogin(true)
      // Only a refused key is dropped: an unreachable router leaves it for the next load.
      if (refused(e)) await clearStalePrincipal()
      return false
    }
  }

  async function logout() {
    // The tokens that let this tab reattach to its terminal sessions without a takeover.
    forgetTokens()
    if (standalone.value) {
      await SecureStorage.removeItem(STANDALONE_CREDS_KEY)
      standalone.value = null
      useSessionCacheStore().invalidateAll()
      // A cloud login afterwards must not get bounced into the standalone realm.
      useSettingsStore().clearLastRealm()
      setUser(null)
      return
    }

    const s = session.value
    const lastUserId = localStorage.getItem('last_active_user')

    if (s && lastUserId) {
      const storedCredsStr = await SecureStorage.getItem(`principal_credentials_${lastUserId}`)
      if (storedCredsStr) {
        const { publicKey, pending } = JSON.parse(storedCredsStr) as PrincipalCreds
        await authService.deletePrincipal(s, publicKey).catch(console.error)
        // A renewal whose reply was lost may have made it the live key.
        if (pending) await authService.deletePrincipal(s, pending.publicKey).catch(() => {})
      }
    }

    if (lastUserId) await SecureStorage.removeItem(`principal_credentials_${lastUserId}`)

    useSessionCacheStore().invalidateAll()
    session.value?.leave().catch(console.error)
    session.value = null
    setUser(null)
    localStorage.removeItem('last_active_user')
  }

  async function updateProfile(name: string, password?: string) {
    if (!session.value) throw new Error('No active session')

    await authService.updateAccount(session.value, name, password)

    // Update local state if successful
    if (user.value) {
      const updatedUser = { ...user.value, name }
      setUser(updatedUser)
    }
  }

  return {
    user,
    isAuthenticated,
    pendingUsername,
    pendingLoginUsername,
    session,
    standalone,
    login,
    loginStandalone,
    signInWithKey,
    verifyLoginOtp,
    register,
    verifyAccount,
    resendOtp,
    autoLogin,
    forgotPassword,
    resetPassword,
    logout,
    updateProfile,
    shellWamp,
    shellWebRTC,
  }
})

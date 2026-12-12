// Signing in, for shares to named users, through the web app, as OAuth's authorization code with
// PKCE: this browser makes a key and a secret verifier, and sends the user to the web app's
// /share/authorize with sha256(verifier). Signed in there, the web app sends back a one-time code,
// always to this site, which redeems it with the verifier and the key. The key never travels in a
// link, and a code is no use without this tab's verifier. share.deskconn.com is its own origin,
// so it keeps its own key, which the router logs in with and the machine checks the key exchange
// is signed with.
import { randomBytes } from '@noble/ciphers/utils.js'

import { authService } from '@/services/authService'
import { wampService } from '@/services/wamp'

import { CLOUD_REALM, anonymousLogin, config, connect, join } from './connection'
import { base64url, signingKeyPair } from './shareCrypto'

export interface Login {
  email: string
  privateKey: string
  publicKey: string
  expiresAt?: string
}

// The anonymous identity `desk auth login` starts with: the router lets it redeem a code, and look
// a public link up with its ticket.
export const LOGIN_AUTHID = 'deskconn-cli'
// Where the web app sends the code back to.
export const SIGN_IN_PATH = '/signin'
// This tab's sign-in under way: the key, the verifier, and the page to come back to.
const PENDING_KEY = 'deskconn-share-signin'

const STORAGE_KEY = 'deskconn-share-login'

export function currentLogin(): Login | null {
  try {
    const login = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null') as Login | null
    if (login && (!login.expiresAt || new Date(login.expiresAt) > new Date())) return login
  } catch {
    // Not one we wrote: sign in again.
  }
  localStorage.removeItem(STORAGE_KEY)
  return null
}

/** Sends the user to the web app to sign in, to come back to this page. */
export async function startSignIn(): Promise<void> {
  const keys = signingKeyPair()
  const verifier = base64url(randomBytes(32))
  const state = base64url(randomBytes(16))
  const back = location.pathname
  sessionStorage.setItem(PENDING_KEY, JSON.stringify({ ...keys, verifier, state, back }))
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
  const challenge = base64url(new Uint8Array(digest))
  location.assign(`${config.WEB_APP_URL}/share/authorize?${new URLSearchParams({ challenge, state })}`)
}

/**
 * Finishes a sign-in the web app sent back to SIGN_IN_PATH: registers this tab's key with the
 * code, and gives the page it started on. Only the tab that started it can: another's state and
 * verifier don't match.
 */
export async function finishSignIn(): Promise<string> {
  const answer = new URLSearchParams(location.hash.slice(1))
  const saved = sessionStorage.getItem(PENDING_KEY)
  sessionStorage.removeItem(PENDING_KEY)
  history.replaceState(null, '', '/')
  let pending: { privateKey: string; publicKey: string; verifier: string; state: string; back: string }
  try {
    pending = JSON.parse(saved ?? '')
  } catch {
    throw new Error('sign_in_invalid')
  }
  if (!answer.get('code') || answer.get('state') !== pending.state) throw new Error('sign_in_invalid')

  const transport = await connect()
  try {
    const session = await join(transport, CLOUD_REALM, anonymousLogin(LOGIN_AUTHID))
    const result = await session
      .call('com.deskconn.share.signin.redeem')
      .args(answer.get('code'), pending.verifier, pending.publicKey)
      .send()
    const { authid, expires_at } = result.args[0] as { authid: string; expires_at: string }
    const login: Login = { email: authid, privateKey: pending.privateKey, publicKey: pending.publicKey, expiresAt: expires_at }
    localStorage.setItem(STORAGE_KEY, JSON.stringify(login))
  } finally {
    await transport.close().catch(() => {})
  }
  // Only a path on this site.
  return pending.back.startsWith('/') && !pending.back.startsWith('//') ? pending.back : '/'
}

/** Forgets the key here, and has the account service forget it too when it can. */
export async function signOut(): Promise<void> {
  const login = currentLogin()
  localStorage.removeItem(STORAGE_KEY)
  if (!login) return
  try {
    const session = await wampService.connectWithCryptosign(login.email, login.privateKey, CLOUD_REALM)
    try {
      await authService.deletePrincipal(session, login.publicKey)
    } finally {
      await session.leave().catch(() => {})
    }
  } catch {
    // Unreachable, or the key expired or was deleted already.
  }
}

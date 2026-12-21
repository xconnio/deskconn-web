// Signing in through the web app, as the share site does (share/src/lib/auth.ts): OAuth's
// authorization code with PKCE. This tab makes a key and a secret verifier, and sends the user to
// the web app's /<app>/authorize with sha256(verifier). Signed in there, the web app sends back a
// one-time code, always to this site, which redeems it with the verifier and the key. The key never
// travels in a link, and a code is no use without this tab's verifier. The key has the site's role,
// user:files, user:shell or user:review, so it may only do what the site is for on the account's
// machines; it's kept as the web app keeps its own (the auth store), which signs in, renews and
// signs out with it.
import { authService } from '@/services/authService'
import { useAuthStore } from '@/stores/auth'
import { generateKeys } from '@/utils/crypto'
import type { Site } from './site'

const WEB_APP_URL = (import.meta.env.VITE_WEB_APP_URL ?? 'https://web.deskconn.com').replace(/\/$/, '')

// Where the web app sends the code back to.
export const SIGN_IN_PATH = '/signin'
// This tab's sign-in under way: the key, the verifier, and the state.
const PENDING_KEY = 'deskconn-site-signin'

function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

const random = (size: number) => base64url(crypto.getRandomValues(new Uint8Array(size)))

/** Sends the user to the web app to sign in. */
export async function startSignIn(app: Site['app']): Promise<void> {
  const keys = await generateKeys()
  const verifier = random(32)
  const state = random(16)
  sessionStorage.setItem(PENDING_KEY, JSON.stringify({ ...keys, verifier, state }))
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
  const challenge = base64url(new Uint8Array(digest))
  location.assign(`${WEB_APP_URL}/${app}/authorize?${new URLSearchParams({ challenge, state })}`)
}

/**
 * Finishes a sign-in the web app sent back to SIGN_IN_PATH: registers this tab's key with the
 * code, and signs in with it. Only the tab that started it can: another's state and verifier
 * don't match.
 */
export async function finishSignIn(): Promise<void> {
  const answer = new URLSearchParams(location.hash.slice(1))
  const saved = sessionStorage.getItem(PENDING_KEY)
  sessionStorage.removeItem(PENDING_KEY)
  // The code is used once, but needn't stay in the address bar.
  history.replaceState(history.state, '', location.pathname)
  let pending: { privateKey: string; publicKey: string; verifier: string; state: string }
  try {
    pending = JSON.parse(saved ?? '')
  } catch {
    throw new Error('This sign-in has expired or was started elsewhere. Sign in again.')
  }
  const code = answer.get('code')
  if (!code || answer.get('state') !== pending.state) {
    throw new Error('This sign-in has expired or was started elsewhere. Sign in again.')
  }

  const { authid, expires_at } = await authService.redeemSiteSignIn(code, pending.verifier, pending.publicKey)
  await useAuthStore().signInWithKey(authid, pending.privateKey, pending.publicKey, expires_at)
}

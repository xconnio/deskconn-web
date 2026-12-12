import { ApplicationError } from '@xconnio/xconn'

import { ShareError } from './shareStream'

// What went wrong, as the person downloading should read it. Keyed by the last part of the URI.
const MESSAGES: Record<string, string> = {
  // First: its message carries the reason, which may name another key (timeout).
  no_direct_connection:
    'Couldn’t connect straight to the sender’s computer: one of your networks blocks direct connections. Try another network, or ask the sender to.',
  share_not_found: 'This link doesn’t lead to a share. It may be mistyped, cut short or deleted.',
  share_revoked: 'The sender has stopped sharing this.',
  share_expired: 'This share has expired.',
  share_exhausted: 'This share has been downloaded as many times as the sender allowed.',
  share_not_yet_available: 'This share isn’t available yet.',
  not_authorized: 'This share isn’t for the account you’re signed in with.',
  user_not_authorized: 'This share isn’t for the account you’re signed in with.',
  no_such_procedure: 'The sender’s computer is offline. Try again once it’s back on.',
  no_such_realm: 'The sender’s computer is offline. Try again once it’s back on.',
  authentication_failed: 'Signing in failed. Sign in again.',
  sign_in_invalid: 'This sign-in didn’t start here, expired, or was already used. Sign in again.',
  machine_offline: 'The sender’s computer is offline. It has to be on and connected for you to download this.',
  machine_refused: 'The sender’s computer didn’t let you in. The share may have been stopped: reload to check.',
  user_not_verified: 'This account isn’t verified yet. Finish signing up in Deskconn first.',
  invalid_signature: 'The computer serving this share couldn’t prove it is the sender’s, so nothing was downloaded.',
  invalid_link: 'This link is incomplete. Copy the whole link and try again.',
  timeout: 'The sender’s computer stopped answering. Try again.',
  unreachable: 'Couldn’t reach Deskconn. Check your connection and try again.',
  stream_closed: 'The connection to the sender’s computer closed. Try again.',
}

export function messageFor(err: unknown): string {
  let uri = ''
  let detail = ''
  if (err instanceof ShareError) [uri, detail] = [err.uri, err.message]
  else if (err instanceof ApplicationError) [uri, detail] = [err.message, String(err.args?.[0] ?? '')]
  else if (err instanceof Error) detail = err.message
  const key = Object.keys(MESSAGES).find((k) => uri.endsWith(k) || (!uri && detail.includes(k)))
  if (key) return MESSAGES[key]!
  return detail && detail !== uri ? detail : 'Something went wrong. Try again.'
}

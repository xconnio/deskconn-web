import {
  AnonymousAuthenticator,
  MsgPackSerializer,
  CryptoSignAuthenticator,
  TicketAuthenticator,
  WebRTCConnection,
  connect,
  type ClientAuthenticator,
  type Session,
  type WebRTCSession,
} from '@xconnio/xconn'

import { fromBase64url } from './shareCrypto'
import { ShareError } from './shareStream'

export type { Session }

interface AppConfig {
  WAMP_WT_URL: string
  WAMP_WT_CERT_URL?: string
  WEB_APP_URL: string
}

export const config = (window as Window & { __APP_CONFIG__?: AppConfig }).__APP_CONFIG__ ?? {
  WAMP_WT_URL: 'xconn://api.deskconn.com',
  WEB_APP_URL: 'https://web.deskconn.com',
}

export const CLOUD_REALM = 'com.deskconn'

export function supported(): boolean {
  return typeof RTCPeerConnection !== 'undefined'
}

// Local development routers use self-signed certificates the browser is told to trust by hash.
async function certificateHashes(): Promise<WebTransportHash[] | undefined> {
  if (typeof WebTransport === 'undefined' || !config.WAMP_WT_CERT_URL) return undefined
  const response = await fetch(config.WAMP_WT_CERT_URL, { cache: 'no-store' })
  if (!response.ok) throw new Error(`certificate hash: ${response.status}`)
  // {"hash": "<base64 or base64url of the certificate's SHA-256>"}, as deskconn-web-app reads it.
  const { hash } = (await response.json()) as { hash?: string }
  if (typeof hash !== 'string') throw new Error('invalid certificate hash')
  return [{ algorithm: 'sha-256', value: fromBase64url(hash) as BufferSource }]
}

export async function join(realm: string, authenticator: ClientAuthenticator) {
  try {
    return await connect(config.WAMP_WT_URL, realm, {
      authenticator,
      serializer: new MsgPackSerializer(),
      serverCertificateHashes: await certificateHashes(),
    })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    if (message.includes('wamp.error.') || message.includes('io.xconn.error.')) throw err
    throw new ShareError('unreachable', message)
  }
}

export const ticketLogin = (shareId: string, ticket: string) => new TicketAuthenticator(shareId, ticket, {})
export const keyLogin = (email: string, privateKey: string) => new CryptoSignAuthenticator(email, privateKey, {})
export const anonymousLogin = (authid: string) => new AnonymousAuthenticator(authid, {})

/**
 * A session straight to the machine (WebRTC), set up over signaling, a session on its realm through
 * the router: downloads go over it, never through the router. As the web app's direct mode does,
 * with the machine's com.deskconn.webrtc.* signaling and Google's STUN server only. Some networks
 * can't connect directly: then there's no download.
 */
export async function connectDirect(
  signaling: Session,
  realm: string,
  authenticator: ClientAuthenticator,
): Promise<WebRTCSession> {
  try {
    return await WebRTCConnection.connect(signaling, realm, {
      authenticator,
      serializer: new MsgPackSerializer(),
      offerProcedure: 'com.deskconn.webrtc.offer',
      // Named by who receives them: the machine (answerer) gets ours.
      localCandidatesTopic: 'com.deskconn.webrtc.answerer.on_candidate',
      remoteCandidatesTopic: 'com.deskconn.webrtc.offerer.on_candidate',
      iceServers: [{ urls: ['stun:stun.l.google.com:19302'] }],
    })
  } catch (err) {
    throw new Error(`no_direct_connection: ${err instanceof Error ? err.message : err}`)
  }
}

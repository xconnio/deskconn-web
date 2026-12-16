import { ClientConfig, MsgPackSerializer, type ClientAuthenticator } from '@/services/xconn'

import { wampService, type WampSession } from './wamp'
import type { Desktop, DesktopInvite, DesktopUserAccess, ReceivedInvite } from '../types'
import { REGISTRATION_AUTHID, REGISTRATION_PRIVATE_KEY, WAMP_REALM } from '../config'

export const authService = {
  async register(form: { username: string; name: string; password: string }) {
    // Connect with registrar credentials
    const s = await this.getRegistrarSession()

    try {
      const result = await s.call('io.xconn.iam.account.create', [
        form.username,
        form.name,
        form.password,
      ])
      return { result, session: s }
    } catch (err) {
      // Close session on failure locally if we created it strictly for this call
      // In the original code, we passed 's' back to the store.
      // We will return the session so the store can manage it (keep it open for verify).
      await s.leave().catch(console.error)
      throw err
    }
  },

  async verifyAccount(session: WampSession | null, username: string, code: string, publicKey: string) {
    let s = session

    // Ensure we have a valid registrar session
    if (!s) {
      console.log('Restoring registrar session for verification...')
      s = await this.getRegistrarSession()
    }

    try {
      const result = await s.call('io.xconn.iam.account.verify', [username, code, publicKey])
      return result
    } catch (err) {
      throw err
    }
  },

  // Helper to get a session if not provided
  async getRegistrarSession(): Promise<WampSession> {
    return wampService.connectWithCryptosign(REGISTRATION_AUTHID, REGISTRATION_PRIVATE_KEY, WAMP_REALM)
  },

  async resendOtp(session: WampSession | null, username: string) {
    let s = session
    if (!s) {
      s = await this.getRegistrarSession()
    }
    const result = await s.call('io.xconn.iam.account.otp.resend', [username])
    return { result, session: s }
  },

  async requestLoginOtp(email: string, password: string) {
    const s = await wampService.connectWithCRA(email, password)
    try {
      const result = await s.call('io.xconn.iam.account.login', [email])
      return { result, session: s }
    } catch (err) {
      await s.leave().catch(console.error)
      throw err
    }
  },

  async verifyLoginOtp(
    session: WampSession | null,
    email: string,
    password: string,
    code: string,
    publicKey: string,
  ) {
    let s = session
    if (!s) {
      s = await wampService.connectWithCRA(email, password)
    }
    return s.call('io.xconn.iam.account.login.verify', [email, code, publicKey])
  },

  async deletePrincipal(session: WampSession, publicKey: string) {
    return session.call('io.xconn.iam.principal.delete', [], { public_key: publicKey })
  },

  // A code for the share, files or terminal site to redeem (redeemSiteSignIn): see SiteAuthorizeView.
  async authorizeSiteSignIn(session: WampSession, challenge: string, app: 'share' | 'files' | 'terminal') {
    // No app for the share site, the default: a service from before files sign-ins refuses it.
    if (app === 'share') return session.call('com.deskconn.share.signin.authorize', [challenge])
    // The service, and the key's role on the machines (user:shell), call the terminal site "shell".
    return session.call('com.deskconn.share.signin.authorize', [challenge], { app: app === 'terminal' ? 'shell' : app })
  },

  // The files and terminal sites' side: registers its key with the code the web app sent back.
  async redeemSiteSignIn(code: string, verifier: string, publicKey: string) {
    // The anonymous identity `desk auth login` starts with: the router lets it redeem a code.
    const s = await wampService.connectAnonymous('deskconn-cli')
    try {
      const result = await s.call('com.deskconn.share.signin.redeem', [code, verifier, publicKey])
      return result.args[0] as { authid: string; expires_at: string | null }
    } finally {
      await s.leave().catch(() => {})
    }
  },

  async getCliLogin(session: WampSession, userCode: string) {
    return session.call('com.deskconn.account.login.cli.get', [userCode])
  },

  async approveCliLogin(session: WampSession, userCode: string) {
    return session.call('com.deskconn.account.login.cli.approve', [userCode])
  },

  async denyCliLogin(session: WampSession, userCode: string) {
    return session.call('com.deskconn.account.login.cli.deny', [userCode])
  },

  async listPrincipals(session: WampSession): Promise<{ public_key: string; expires_at: number | null }[]> {
    return (await session.call('io.xconn.iam.principal.list')).args[0] ?? []
  },

  async rotatePrincipal(session: WampSession, oldPublicKey: string, newPublicKey: string) {
    return session.call('io.xconn.iam.principal.rotate', [oldPublicKey, newPublicKey])
  },

  async forgotPassword(email: string) {
    const s = await this.getRegistrarSession()
    try {
      const result = await s.call('io.xconn.iam.account.password.forget', [email])
      return { result, session: s }
    } catch (err) {
      // Close session if it was just for this call?
      // Typically we might want to keep it if we expect a follow up, but forgot -> reset flow usually is stateless or uses a new session.
      // However, the user said "this will be the same session".
      // Let's return it.
      return { result: null, session: s, error: err }
    }
  },

  async resetPassword(session: WampSession | null, email: string, password: string, otp: string) {
    let s = session
    if (!s) {
      s = await this.getRegistrarSession()
    }
    const args = [email, password, otp]

    const result = await s.call('io.xconn.iam.account.password.reset', args)
    return { result, session: s }
  },

  async autoLogin(authId: string, privateKey: string) {
    const s = await wampService.connectWithCryptosign(authId, privateKey, WAMP_REALM)
    const result = await s.call('io.xconn.iam.account.get')
    return { session: s, result }
  },

  async updateAccount(session: WampSession, name: string, password?: string) {
    const kwargs: Record<string, unknown> = { name }
    if (password) {
      kwargs.password = password
    }
    return await session.call('io.xconn.iam.account.update', [], kwargs)
  },
  // The list procedures answer with one list, as args[0].
  async listDesktops(session: WampSession): Promise<Desktop[]> {
    return (await session.call('io.xconn.iam.resource.list')).args[0] ?? []
  },

  // Takes the machine off the account and drops its realm: desktopId is its resource ID.
  async detachDesktop(session: WampSession, desktopId: string) {
    return session.call('io.xconn.iam.resource.delete', [desktopId])
  },

  async listDesktopUserAccesses(session: WampSession, desktopId: string): Promise<DesktopUserAccess[]> {
    return (await session.call('io.xconn.iam.resource.access.list', [desktopId])).args[0] ?? []
  },

  // Also changes an existing access's role.
  async setUserAccess(session: WampSession, desktopId: string, email: string, role: string) {
    return session.call('io.xconn.iam.resource.access.set', [desktopId, email, role])
  },

  async revokeUserAccess(session: WampSession, desktopId: string, email: string) {
    return session.call('io.xconn.iam.resource.access.revoke', [desktopId, email])
  },

  async inviteUserToDesktop(session: WampSession, desktopId: string, email: string, role: string) {
    return session.call('io.xconn.iam.resource.invite.create', [desktopId, email, role])
  },

  async listDesktopInvitesInbox(session: WampSession): Promise<ReceivedInvite[]> {
    return (await session.call('io.xconn.iam.resource.invite.received')).args[0] ?? []
  },

  async listDesktopInvitesOutbox(session: WampSession): Promise<DesktopInvite[]> {
    return (await session.call('io.xconn.iam.resource.invite.sent')).args[0] ?? []
  },

  async cancelDesktopInvite(session: WampSession, invitationId: string) {
    return session.call('io.xconn.iam.resource.invite.cancel', [invitationId])
  },

  async getMyDesktopAccess(session: WampSession, desktopId: string): Promise<DesktopUserAccess> {
    return (await session.call('io.xconn.iam.resource.access.get', [desktopId])).args[0]
  },

  async respondToDesktopInvite(session: WampSession, invitationId: string, accept: boolean) {
    return session.call('io.xconn.iam.resource.invite.respond', [invitationId, accept])
  },

  async shellDesktop(authId: string, privateKey: string, realm: string) {
     return await wampService.connectWithCryptosign(authId, privateKey, realm)
  },

  // Signals over the already-connected routed session, so direct setup needs no
  // second router connection.
  async shellWebRTCDesktop(authenticator: ClientAuthenticator, realm: string, session: WampSession) {
    const procedureWebRTCOffer = 'com.deskconn.webrtc.offer'
    const topicAnswererOnCandidate = 'com.deskconn.webrtc.answerer.on_candidate'
    const topicOffererOnCandidate = 'com.deskconn.webrtc.offerer.on_candidate'

    const iceServers: RTCIceServer[] = [{ urls: ['stun:stun.l.google.com:19302'] }]

    const config = new ClientConfig(
      realm,
      procedureWebRTCOffer,
      topicAnswererOnCandidate,
      topicOffererOnCandidate,
      new MsgPackSerializer(),
      authenticator,
      session,
      iceServers,
    )

    return await wampService.shellWithWebRTC(config)
  },
}

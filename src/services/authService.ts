import { ClientConfig, CBORSerializer, type ClientAuthenticator } from '@/services/xconn'

import { wampService, type WampSession } from './wamp'
import { REGISTRATION_AUTHID, REGISTRATION_PRIVATE_KEY, WAMP_REALM } from '../config'

export const authService = {
  async register(form: { username: string; name: string; password: string }) {
    // Connect with registrar credentials
    const s = await this.getRegistrarSession()

    try {
      const result = await s.call('com.deskconn.account.create', [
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
      const result = await s.call('com.deskconn.account.verify', [username, code, publicKey])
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
    const result = await s.call('com.deskconn.account.otp.resend', [username])
    return { result, session: s }
  },

  async requestLoginOtp(email: string, password: string) {
    const s = await wampService.connectWithCRA(email, password)
    try {
      const result = await s.call('com.deskconn.account.login', [email])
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
    return s.call('com.deskconn.account.login.verify', [email, code, publicKey])
  },

  async deletePrincipal(session: WampSession, publicKey: string) {
    return session.call('com.deskconn.account.principal.delete', [publicKey])
  },

  async authorizeShareLogin(session: WampSession, challenge: string) {
    return session.call('com.deskconn.share.signin.authorize', [challenge])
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

  async rotatePrincipal(session: WampSession, oldPublicKey: string, newPublicKey: string) {
    return session.call('com.deskconn.account.principal.rotate', [oldPublicKey, newPublicKey])
  },

  async forgotPassword(email: string) {
    const s = await this.getRegistrarSession()
    try {
      const result = await s.call('com.deskconn.account.password.forget', [email])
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

    const result = await s.call('com.deskconn.account.password.reset', args)
    return { result, session: s }
  },

  async registerDevice(session: WampSession, deviceID: string, publicKey: string) {
    return session.call('com.deskconn.device.create', [deviceID, publicKey], {
      name: 'Browser Interface',
    })
  },

  async autoLogin(authId: string, privateKey: string) {
    const s = await wampService.connectWithCryptosign(authId, privateKey, WAMP_REALM)
    const result = await s.call('com.deskconn.account.get')
    return { session: s, result }
  },

  async updateAccount(session: WampSession, name: string, password?: string) {
    const kwargs: Record<string, unknown> = { name }
    if (password) {
      kwargs.password = password
    }
    return await session.call('com.deskconn.account.update', [], kwargs)
  },
  async listDesktops(session: WampSession) {
    return session.call('com.deskconn.desktop.list')
  },

  // Takes the machine off the account: authid is the machine's ID with the account service.
  async detachDesktop(session: WampSession, authid: string) {
    return session.call('com.deskconn.desktop.detach', [authid])
  },

  async listDesktopUserAccesses(session: WampSession, desktopId: string) {
    return session.call('com.deskconn.desktop.access.user.list', [desktopId])
  },

  async setUserAccess(session: WampSession, desktopId: string, userId: string, role: string) {
    return session.call('com.deskconn.desktop.access.user.set', [desktopId, userId, role])
  },

  async revokeUserAccess(session: WampSession, accessId: string) {
    return session.call('com.deskconn.desktop.access.user.revoke', [accessId])
  },

  async updateUserAccessRole(session: WampSession, accessId: string, role: string) {
    return session.call('com.deskconn.desktop.access.user.update', [accessId, role])
  },

  async inviteUserToDesktop(session: WampSession, desktopId: string, email: string, role: string) {
    return session.call('com.deskconn.desktop.invitation.user.create', [desktopId, email, role])
  },

  async listDesktopInvitesInbox(session: WampSession) {
    return session.call('com.deskconn.desktop.invitation.inbox.list')
  },

  async listDesktopInvitesOutbox(session: WampSession) {
    return session.call('com.deskconn.desktop.invitation.outbox.list')
  },

  async cancelDesktopInvite(session: WampSession, invitationId: string) {
    return session.call('com.deskconn.desktop.invitation.user.cancel', [invitationId])
  },

  async getMyDesktopAccess(session: WampSession, desktopId: string) {
    return session.call('com.deskconn.desktop.access.user.me', [desktopId])
  },

  async respondToDesktopInvite(session: WampSession, invitationId: string, status: 'accepted' | 'rejected') {
    return session.call('com.deskconn.desktop.invitation.respond', [invitationId, status])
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
      new CBORSerializer(),
      authenticator,
      session,
      iceServers,
    )

    return await wampService.shellWithWebRTC(config)
  },
}

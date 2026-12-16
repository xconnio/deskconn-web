/** One of the web app's apps on a site of its own: files/ and shell/. */
export interface Site {
  /** Its name in the service's sign-ins (share.signin.authorize) and the web app's /<app>/authorize. */
  app: 'files' | 'shell'
  /** Its name, after Deskconn. */
  name: string
  tagline: string
  /** The machine cards' icon. */
  icon: string
}

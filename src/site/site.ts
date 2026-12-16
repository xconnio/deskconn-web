/** One of the web app's apps on a site of its own: files/ and terminal/. */
export interface Site {
  /** Its name in the web app's /<app>/authorize. */
  app: 'files' | 'terminal'
  /** Its name, after Deskconn. */
  name: string
  tagline: string
  /** The machine cards' icon. */
  icon: string
}

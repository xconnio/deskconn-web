// Apart from the router, so the files app (files/) can sign in with the same views.

// Where a logged-out user was headed (e.g. a CLI login approval link), to come back to
// once they log in. Kept 10 minutes, as long as a CLI login lasts, so a leftover one
// doesn't send a later login to an old page.
const RETURN_PATH_KEY = 'deskconn-return-path'
const RETURN_PATH_TTL_MS = 10 * 60 * 1000

export function rememberReturnPath(path: string) {
  sessionStorage.setItem(RETURN_PATH_KEY, JSON.stringify({ path, at: Date.now() }))
}

export function takeReturnPath(): string {
  const saved = sessionStorage.getItem(RETURN_PATH_KEY)
  sessionStorage.removeItem(RETURN_PATH_KEY)
  let path = ''
  try {
    const { path: p, at } = JSON.parse(saved ?? '{}')
    if (typeof p === 'string' && Date.now() - at < RETURN_PATH_TTL_MS) path = p
  } catch {
    // Not ours, or from before it carried a time: ignore it.
  }
  // Only paths inside the app, never an absolute or protocol-relative URL.
  return path.startsWith('/') && !path.startsWith('//') ? path : '/'
}

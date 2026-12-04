// A file or folder's Bootstrap icon and its colours, by its kind: the Files app's, and the share
// site's folder view, which looks the same.
export interface IconEntry {
  name: string
  is_dir: boolean
  is_symlink?: boolean
}

export function iconClassForEntry(entry: IconEntry) {
  if (entry.is_dir) return 'bi-folder-fill'
  if (entry.is_symlink) return 'bi-signpost-split-fill'

  const lowered = entry.name.toLowerCase()
  if (/\.(png|jpg|jpeg|gif|webp|svg|bmp|ico)$/.test(lowered)) return 'bi-image-fill'
  if (/\.(zip|tar|gz|xz|7z|rar|bz2)$/.test(lowered)) return 'bi-file-earmark-zip-fill'
  if (/\.(mp3|ogg|wav|flac|aac|m4a|opus)$/.test(lowered)) return 'bi-file-earmark-music-fill'
  if (/\.(mp4|webm|mov|ogv|avi|mkv)$/.test(lowered)) return 'bi-file-earmark-play-fill'
  if (/\.(pdf)$/.test(lowered)) return 'bi-file-earmark-pdf-fill'
  if (/\.(json|yaml|yml|toml|xml|ini|conf|env)$/.test(lowered)) return 'bi-filetype-yml'
  if (/\.(md|txt|log)$/.test(lowered)) return 'bi-file-earmark-text-fill'
  if (/\.(sh|bash|zsh|py|js|ts|jsx|tsx|go|rs|c|cpp|h|hpp|java|rb|php|vue|svelte|sql|css|html|htm)$/.test(lowered)) return 'bi-file-earmark-code-fill'

  return 'bi-file-earmark-fill'
}

export function iconStyleForEntry(entry: IconEntry): { color: string; background: string } {
  if (entry.is_dir) return { color: '#334155', background: '#e2e8f0' }
  if (entry.is_symlink) return { color: '#a78bfa', background: '#ede9fe' }

  const lowered = entry.name.toLowerCase()
  if (/\.(png|jpg|jpeg|gif|webp|svg|bmp|ico)$/.test(lowered)) return { color: '#f472b6', background: '#fce7f3' }
  if (/\.(zip|tar|gz|xz|7z|rar|bz2)$/.test(lowered)) return { color: '#fb923c', background: '#ffedd5' }
  if (/\.(mp3|ogg|wav|flac|aac|m4a|opus)$/.test(lowered)) return { color: '#60a5fa', background: '#dbeafe' }
  if (/\.(mp4|webm|mov|ogv|avi|mkv)$/.test(lowered)) return { color: '#818cf8', background: '#e0e7ff' }
  if (/\.(pdf)$/.test(lowered)) return { color: '#f87171', background: '#fee2e2' }
  if (/\.(json|yaml|yml|toml|xml|ini|conf|env)$/.test(lowered)) return { color: '#34d399', background: '#d1fae5' }
  if (/\.(md|txt|log)$/.test(lowered)) return { color: '#94a3b8', background: '#f1f5f9' }
  if (/\.(sh|bash|zsh|py|js|ts|jsx|tsx|go|rs|c|cpp|h|hpp|java|rb|php|vue|svelte|sql|css|html|htm)$/.test(lowered)) return { color: '#a855f7', background: '#f5f3ff' }

  return { color: '#94a3b8', background: '#f8fafc' }
}

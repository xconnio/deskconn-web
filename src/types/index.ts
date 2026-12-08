export interface User {
    id: string | number
    name?: string
    email?: string
}

export interface Device {
    id: string
    name: string
    type: string
    status: 'Online' | 'Offline'
    icon: string
}

// A machine, as io.xconn.iam.resource.list gives it.
export interface Desktop {
  id: string
  name: string
  realm: string
  // The machine's ID with the account service; absent in standalone mode.
  authid?: string
  icon: string
  role?: string
}

export interface DesktopUserAccess {
  resource_id: string
  account_id: string
  role: 'owner' | 'admin' | 'member'
  // Milliseconds since the epoch, as are the invitations' times.
  created_at: number
  // Only in access.list.
  email?: string
  name?: string
}

// An invitation this account sent.
export interface DesktopInvite {
  id: string
  resource_id: string
  email: string
  role: 'admin' | 'member'
  created_at: number
  expires_at: number
  resource_name?: string
}

// An invitation to this account.
export interface ReceivedInvite extends DesktopInvite {
  inviter_email?: string
  inviter_name?: string
}

export interface FileEntry {
  name: string
  path: string
  type: string
  mode: string
  size: number
  hidden: boolean
  mod_time: string
  is_dir: boolean
  is_symlink: boolean
  link_target?: string
  item_count?: number
  thumbnail?: string
}

export interface FileBrowseResult {
  path: string
  home_path: string
  parent_path?: string
  type: string
  mode: string
  size: number
  mod_time: string
  is_dir: boolean
  is_symlink: boolean
  link_target?: string
  entries?: FileEntry[]
  next_cursor?: string
  has_more?: boolean
}

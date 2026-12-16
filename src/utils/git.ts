/**
 * Client side of `com.deskconn.git.status` / `.git.original` (see
 * filegit.go).
 */
import type { Session } from '@/services/xconn'
import { encryptedCall } from '@/utils/encryptedCall'

const procedureGitStatus = 'com.deskconn.git.status'
const procedureGitOriginal = 'com.deskconn.git.original'

export type GitFileStatus = 'untracked' | 'added' | 'modified' | 'ignored'

/** Only these three are ever reported — anything else (clean, renamed, ...)
 * is simply absent from GitStatusResult.entries. */
export interface GitStatusEntry {
  path: string
  status: GitFileStatus
}

export interface GitStatusResult {
  is_repo: boolean
  repo_root?: string
  entries?: GitStatusEntry[]
}

export interface GitOriginalResult {
  is_repo: boolean
  is_new: boolean
  untracked: boolean
  ignored: boolean
  content: string
}

export function fetchGitStatus(session: Session, path: string): Promise<GitStatusResult> {
  return encryptedCall<GitStatusResult>(session, procedureGitStatus, { path })
}

export function fetchGitOriginal(session: Session, path: string): Promise<GitOriginalResult> {
  return encryptedCall<GitOriginalResult>(session, procedureGitOriginal, { path })
}

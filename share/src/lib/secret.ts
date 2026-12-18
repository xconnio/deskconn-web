/** A line of a secret made of KEY=value pairs. Without a key it's a comment. */
export interface SecretLine {
  key: string | null
  value: string
}

/**
 * The lines of a secret that holds only KEY=value pairs (blank lines and # comments aside), or
 * null for any other: a single value, a private key. Values are exactly as sent, quotes and all.
 */
export function secretLines(secret: string): SecretLine[] | null {
  const lines: SecretLine[] = []
  for (const line of secret.split(/\r?\n/)) {
    if (!line.trim()) continue
    if (line.trimStart().startsWith('#')) {
      lines.push({ key: null, value: line })
      continue
    }
    const pair = /^\s*(?:export\s+)?([A-Za-z_][\w.-]*)=(.*)$/.exec(line)
    if (!pair) return null
    lines.push({ key: pair[1]!, value: pair[2]! })
  }
  // Nothing, or only "=", after the first "=" may be base64's padding: some line must hold more.
  return lines.some((line) => line.key !== null && /[^=]/.test(line.value)) ? lines : null
}

export interface CharacterRun {
  kind: 'letters' | 'digits' | 'symbols'
  text: string
}

/** value cut where letters, digits and symbols meet, to color each: 0 from O, 1 from l. */
export function characterRuns(value: string): CharacterRun[] {
  // Marks and spaces go with letters: an accent stays on its letter.
  return Array.from(value.matchAll(/([\p{L}\p{M}\s]+)|(\p{Nd}+)|[^\p{L}\p{M}\s\p{Nd}]+/gu), (run) => ({
    kind: run[1] ? 'letters' : run[2] ? 'digits' : 'symbols',
    text: run[0],
  }))
}

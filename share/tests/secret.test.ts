import { describe, expect, it } from 'vitest'

import { characterRuns, secretLines } from '../src/lib/secret'

describe('secretLines', () => {
  it('splits KEY=value pairs', () => {
    expect(secretLines('DB_USER=app\nDB_PASS=p=ss ')).toEqual([
      { key: 'DB_USER', value: 'app' },
      { key: 'DB_PASS', value: 'p=ss ' },
    ])
    expect(secretLines('# db\r\n\r\nexport TOKEN="abc=="\r\n')).toEqual([
      { key: null, value: '# db' },
      { key: 'TOKEN', value: '"abc=="' },
    ])
    expect(secretLines('A=1\nEMPTY=\nB=2')).toEqual([
      { key: 'A', value: '1' },
      { key: 'EMPTY', value: '' },
      { key: 'B', value: '2' },
    ])
  })

  it('leaves anything else whole', () => {
    for (const secret of ['', 'hunter2', 'one\ntwo', 'A=b\nplain', 'YWJj=', 'YWI==', 'YWJj=\nYWI==', '# only a comment',
      'https://example.com/?a=b', '-----BEGIN KEY-----\nYWJj=\n-----END KEY-----']) {
      expect(secretLines(secret), secret).toBeNull()
    }
  })
})

describe('characterRuns', () => {
  it('tells letters, digits and symbols apart, losing nothing', () => {
    expect(characterRuns('aO0-1l')).toEqual([
      { kind: 'letters', text: 'aO' },
      { kind: 'digits', text: '0' },
      { kind: 'symbols', text: '-' },
      { kind: 'digits', text: '1' },
      { kind: 'letters', text: 'l' },
    ])
    for (const value of ['', ' p=ss\n\tx ', 'é🔑e\u0301٣½\u0000_']) {
      expect(characterRuns(value).map((run) => run.text).join('')).toBe(value)
    }
  })
})

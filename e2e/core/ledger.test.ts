import { mkdtempSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { describe, it } from 'mocha'

import { appendLedger, type DetectRow, ledgerPath, readLedger } from './ledger'

describe('the ledger', function () {
  it('is the override, else the runner’s fixed path under HOME, with no settings', function () {
    expect(ledgerPath('/runs/ledger.jsonl')).equals('/runs/ledger.jsonl')
    expect(ledgerPath()).equals(
      join(homedir(), '.config', 'teamstation-e2e', 'ledger.jsonl')
    )
  })

  it('appends a row and reads it back, and reads a missing ledger as empty', function () {
    const dir = mkdtempSync(join(tmpdir(), 'e2e-ledger-'))
    try {
      const file = join(dir, 'deeper', 'ledger.jsonl')
      expect(readLedger(file)).deep.equals([])
      const row: DetectRow = {
        kind: 'detect',
        at: '2026-12-08T00:00:00.000Z',
        scenario: 'a/b/c#d',
        surface: 'web-chromium',
        fault: 'api-hang',
        ref: 'abc1234',
        caught: true,
        caughtBy: 'invariants',
        expectedLayer: true,
        status: 'failed'
      }
      appendLedger(file, row)
      expect(readLedger(file)).deep.equals([row])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

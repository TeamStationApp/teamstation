import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { after, before, describe, it } from 'mocha'

import { caughtByLayer, detectFault, notCaught } from './detect'
import { caughtByLayer as fromRow } from './detectRow'
import { HarnessError } from './result'
import type { runScenario } from './run'

describe('detect, on the row detectRow.ts builds', function () {
  this.timeout(60000)
  let scratch: string
  before(function () {
    scratch = mkdtempSync(join(tmpdir(), 'detect-test-'))
  })
  after(function () {
    rmSync(scratch, { recursive: true, force: true })
  })

  it('still exports caughtByLayer, now from detectRow.ts', function () {
    expect(caughtByLayer).equals(fromRow)
  })

  it('writes no ledger row for a run that could not start, and exits as the run did', async function () {
    const ledger = join(scratch, 'ledger.jsonl')
    const outcome = await detectFault(
      {
        id: 'no/such/scenario#at-all',
        surface: 'web-chromium',
        fault: 'api-500',
        runDir: join(scratch, 'run'),
        settings: {}
      },
      ledger
    )
    expect(outcome.row).deep.include({
      kind: 'detect',
      scenario: 'no/such/scenario#at-all',
      fault: 'api-500',
      caught: false,
      caughtBy: 'none',
      status: 'harness-error'
    })
    expect(outcome.exitCode).equals(3)
    expect(existsSync(ledger)).equals(false)
  })

  it('records no catch while the forward has ended, failing as the harness, and records one when it held; only a miss stands past an ended forward', async function () {
    const ledger = join(scratch, 'forward.jsonl')
    // A run turned red at an expect: what a refused database client does to a read-back or an expect.
    const red = (async () => ({
      result: { status: 'failed', checkpoints: [{ expect: 'fail' }], ref: 'r' },
      runDir: join(scratch, 'red'),
      exitCode: 1
    })) as unknown as typeof runScenario
    const options = {
      id: 'a/b/c#d',
      surface: 'web-chromium',
      fault: 'api-500',
      settings: {}
    }
    const why =
      'forward to tm-abcdefgh23 ended: relay gone; restarted 5 times, not again'
    let failure: unknown
    await detectFault(options, ledger, {
      run: red,
      forwardEnded: () => why
    }).catch((error: unknown) => {
      failure = error
    })
    expect(failure).instanceOf(HarnessError)
    expect((failure as Error).message).equals(why)
    expect(existsSync(ledger)).equals(false)
    const held = await detectFault(options, ledger, {
      run: red,
      forwardEnded: () => undefined
    })
    expect([held.exitCode, held.row.caught]).deep.equals([0, true])
    expect(existsSync(ledger)).equals(true)
    // A catch never stands past an ended forward; a miss does, and nothing else.
    expect(notCaught(held)).equals(false)
    const missed = { ...held, exitCode: 1, row: { ...held.row, caught: false } }
    expect(notCaught(missed)).equals(true)
    expect(notCaught({ ...missed, exitCode: 3 })).equals(false)
  })
})

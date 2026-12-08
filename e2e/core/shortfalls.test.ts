import { expect } from 'chai'
import { describe, it } from 'mocha'

import { runSeatFixture } from './fixtures'
import { gogRunner } from './mail'
import { seatServerErrors } from './seatLog'
import { noteShortfall, SHORTFALL, takeShortfalls } from './shortfalls'
import { screenshotText } from './video'

/** Runs `work`, which fails once it reaches a tool this test has not got. */
function tried(work: () => unknown): void {
  try {
    work()
  } catch {
    // The tool is not here; the note was made before it ran.
  }
}

describe('the Mason shortfalls a scenario meets', function () {
  it('notes each tool once per step, and hands them over once', function () {
    takeShortfalls()
    noteShortfall(SHORTFALL.gog)
    noteShortfall(SHORTFALL.gog)
    noteShortfall({ ...SHORTFALL.gog, step: 'other' })
    expect(takeShortfalls()).deep.equals([
      SHORTFALL.gog,
      { ...SHORTFALL.gog, step: 'other' }
    ])
    expect(takeShortfalls()).deep.equals([])
  })

  it('is noted where mail.ts runs gog, seatLog.ts and fixtures.ts the seat command, and video.ts swift', function () {
    takeShortfalls()
    const gog = gogRunner({ gogEnvFile: '/nonexistent/gog-keyring.env' })
    expect(takeShortfalls(), 'nothing until gog runs').deep.equals([])
    tried(() => gog(['gmail', 'search']))
    tried(() => gog(['gmail', 'search']))
    tried(() =>
      seatServerErrors({ seatCommand: '/nonexistent/seat' }, Date.now())
    )
    tried(() =>
      runSeatFixture({ seatCommand: '/nonexistent/seat' }, 'tester', 'baseline')
    )
    screenshotText(['/a.png'], () => ({ status: 0, stdout: '', stderr: '' }))
    screenshotText(['/b.png'], () => ({ status: 0, stdout: '', stderr: '' }))
    expect(takeShortfalls()).deep.equals([
      SHORTFALL.gog,
      SHORTFALL.seatCommand,
      SHORTFALL.swift
    ])
    // Without a seat command or a keyring nothing runs, and nothing is noted.
    expect(seatServerErrors({}, 0)).equals(undefined)
    tried(() => gogRunner({}))
    expect(takeShortfalls()).deep.equals([])
  })
})

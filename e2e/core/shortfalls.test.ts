import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { describe, it } from 'mocha'

import { runSeatFixture } from './fixtures'
import { gogRunner } from './mail'
import { inRun } from './runScope'
import { seatServerErrors } from './seatLog'
import {
  appendShortfalls,
  noteShortfall,
  readShortfalls,
  SHORTFALL,
  SHORTFALLS_FILE_ENV,
  SHORTFALLS_SUFFIX,
  takeShortfalls
} from './shortfalls'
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
  it('notes each tool once per step for the run that is going, and hands them over once; outside a run nothing collects them', function () {
    noteShortfall(SHORTFALL.swift)
    expect(takeShortfalls()).deep.equals([])
    inRun({}, () => {
      noteShortfall(SHORTFALL.gog)
      noteShortfall(SHORTFALL.gog)
      noteShortfall({ ...SHORTFALL.gog, step: 'other' })
      // Another run's notes are its own.
      inRun({}, () => {
        noteShortfall(SHORTFALL.swift)
        expect(takeShortfalls()).deep.equals([SHORTFALL.swift])
      })
      expect(takeShortfalls()).deep.equals([
        SHORTFALL.gog,
        { ...SHORTFALL.gog, step: 'other' }
      ])
      expect(takeShortfalls()).deep.equals([])
    })
  })

  it('outside a run, goes to the file TS_E2E_SHORTFALLS names, which reads back once per step and tool', function () {
    const file = join(
      mkdtempSync(join(tmpdir(), 'e2e-shortfalls-')),
      `results.txt${SHORTFALLS_SUFFIX}`
    )
    expect(readShortfalls(file)).deep.equals([])
    const before = process.env[SHORTFALLS_FILE_ENV]
    process.env[SHORTFALLS_FILE_ENV] = file
    try {
      noteShortfall(SHORTFALL.gog)
      noteShortfall(SHORTFALL.gog)
      // Once per process outside a run: a script that polls the mailbox writes gog's row once, not at every poll.
      expect(readFileSync(file, 'utf8').trim().split('\n')).deep.equals([
        JSON.stringify(SHORTFALL.gog)
      ])
      // A run's own (an `e2e run` the sweep started) are appended once it has them.
      inRun({}, () => {
        noteShortfall(SHORTFALL.swift)
        appendShortfalls(takeShortfalls())
      })
      appendShortfalls([])
      expect(readShortfalls(file)).deep.equals([SHORTFALL.gog, SHORTFALL.swift])
      // A run that unsets it writes nowhere.
      inRun({ env: { [SHORTFALLS_FILE_ENV]: null } }, () => {
        appendShortfalls([SHORTFALL.seatCommand])
      })
      expect(readShortfalls(file)).deep.equals([SHORTFALL.gog, SHORTFALL.swift])
    } finally {
      if (before == null) delete process.env.TS_E2E_SHORTFALLS
      else process.env.TS_E2E_SHORTFALLS = before
    }
    // Without the variable, nothing is written anywhere.
    noteShortfall(SHORTFALL.seatCommand)
    expect(readShortfalls(file)).deep.equals([SHORTFALL.gog, SHORTFALL.swift])
  })

  it('is noted where mail.ts runs gog, seatLog.ts and fixtures.ts the seat command, and video.ts swift', function () {
    inRun({}, () => {
      notedWhereRun()
    })
  })
})

/** The tools each note their shortfall where they run, inside a run. */
function notedWhereRun(): void {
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
}

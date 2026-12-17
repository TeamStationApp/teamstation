import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { after, describe, it } from 'mocha'

import type { WireRequest } from '../common/scheduler/wire'

const {
  changedLineCheck,
  coverageBase,
  packedRequest
}: {
  changedLineCheck: (counts: string, base: string) => string[]
  coverageBase: (
    env?: Record<string, string | undefined>,
    git?: (args: string[]) => string
  ) => string
  packedRequest: (build: string) => Record<string, string>
} = require('../../scripts/schedulerBuild.mjs')
const gate: {
  main: (
    argv: string[],
    io: {
      run: (file: string, args: string[]) => string
      log: (line: string) => void
    }
  ) => number
} = require('../../scripts/changed-line-check.cjs')

describe('the scheduler’s build script', function () {
  const scratch = mkdtempSync(join(tmpdir(), 'scheduler-build-'))
  after(function () {
    rmSync(scratch, { recursive: true, force: true })
  })

  it('writes the packed league’s requests, and names them to the doctest cases', function () {
    const env = packedRequest(scratch)
    expect(Object.keys(env)).deep.equals([
      'SCHEDULER_PACKED_REQUEST',
      'SCHEDULER_PACKED_SOFT_REQUEST'
    ])
    const [plain, soft] = Object.values(env).map(
      file => JSON.parse(readFileSync(file, 'utf8')) as WireRequest
    )
    expect(plain.input.bookings).deep.equals([])
    expect(soft.input.bookings).length.greaterThan(0)
    for (const booking of soft.input.bookings) expect(booking.soft).equals(true)
    expect({ ...soft.input, bookings: [] }).deep.equals(plain.input)
    expect(soft.offsets).deep.equals(plain.offsets)
  })

  it('counts changed lines from TS_COVERAGE_BASE, or the merge base with develop', function () {
    const asked: string[][] = []
    const git = (args: string[]): string => {
      asked.push(args)
      return 'abc123\n'
    }
    expect(coverageBase({ TS_COVERAGE_BASE: 'def456' }, git)).equals('def456')
    expect(asked).deep.equals([])
    for (const env of [{}, { TS_COVERAGE_BASE: '' }])
      expect(coverageBase(env, git)).equals('abc123')
    expect(asked).deep.equals([
      ['merge-base', 'origin/develop', 'HEAD'],
      ['merge-base', 'origin/develop', 'HEAD']
    ])
  })

  /** The check's exit code and lines, for a branch that changed these files. */
  function check(
    counts: Record<string, Record<number, number>>,
    changed: string[]
  ): { code: number; log: string[] } {
    const file = join(scratch, 'counts.json')
    writeFileSync(file, JSON.stringify(counts))
    const [script, ...args] = changedLineCheck(file, 'base')
    expect(script).matches(/scripts\/changed-line-check\.cjs$/)
    const log: string[] = []
    const code = gate.main(args, {
      run: (_file, git) => {
        if (git.includes('--show-toplevel')) return `${process.cwd()}\n`
        if (git[0] === 'rev-parse') {
          expect(git).includes('base^{commit}')
          return 'base\n'
        }
        return git.includes('--name-only')
          ? ''
          : changed.map(path => `+++ b/${path}\n@@ -0,0 +1,10 @@\n`).join('')
      },
      log: line => {
        log.push(line)
      }
    })
    return { code, log }
  }

  it('holds the engine’s own changed lines to 90%, and no other file’s', function () {
    const model = 'native/scheduler/Model.cpp'
    const lines = (covered: number): Record<number, number> =>
      Object.fromEntries(
        Array.from({ length: 10 }, (_, i) => [i + 1, i < covered ? 3 : 0])
      )
    const others = [
      'native/scheduler/Engine.h',
      'native/scheduler/test/ModelTest.cpp',
      'native/scheduler/node/SchedulerAddon.cpp',
      'native/scheduler/wasm/SchedulerWasm.cpp',
      'native/scheduler/phone/SchedulerPhone.cpp',
      'src/common/scheduler/wire.ts'
    ]
    const enough = check({ [model]: lines(9) }, [model, ...others])
    expect(enough.code, enough.log.join('\n')).equals(0)
    expect(enough.log.at(-1)).contains('9/10')
    const short = check({ [model]: lines(8) }, [model, ...others])
    expect(short.code).equals(1)
    expect(short.log.join('\n')).contains('uncovered: 9,10')
    // An engine source with no counters at all is missing, not left out.
    const unmeasured = check({ [model]: lines(10) }, [
      model,
      'native/scheduler/Capacity.cpp'
    ])
    expect(unmeasured.code).equals(1)
    expect(unmeasured.log.join('\n')).contains(
      'native/scheduler/Capacity.cpp: no coverage record'
    )
  })

  it('passes a branch that changes none of the engine’s own sources', function () {
    expect(check({}, []).code).equals(0)
    expect(check({}, ['native/scheduler/test/ModelTest.cpp']).code).equals(0)
  })
})

import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, it } from 'mocha'

import { markdownOf, writeReport } from './report'

describe('playback probe: report', function () {
  it('writes the report as JSON and as a table that leads with its command', function () {
    const dir = mkdtempSync(join(tmpdir(), 'pbr-report-'))
    try {
      const report = {
        target: 'web-safari-ios',
        content: 'tp+',
        command:
          'npm run e2e -- run playback/reliability/recorded-angles.e2e.ts',
        startedAt: '2026-10-27T05:00:00Z',
        finishedAt: '2026-10-27T05:10:00Z',
        steps: [
          { step: 'Watch', pass: true, startMs: 1200, reasons: [], notes: [] },
          {
            step: 'scrub 2 | back',
            pass: false,
            startMs: null,
            reasons: ['angle 1 never started moving'],
            notes: ['webcam and screenshots disagree about a freeze']
          }
        ]
      }
      const md = writeReport(join(dir, 'out'), report)
      assert.equal(md, join(dir, 'out', 'report-web-safari-ios-tpplus.md'))
      assert.equal(
        JSON.parse(
          readFileSync(
            join(dir, 'out', 'report-web-safari-ios-tpplus.json'),
            'utf8'
          )
        ).steps.length,
        2
      )
      const text = markdownOf(report)
      assert.match(text, /^\$ npm run e2e -- run/m)
      assert.match(text, /1 of 2 steps passed/)
      assert.match(text, /\| Watch \| pass \| 1200 ms \| {2}\|/)
      assert.match(
        text,
        /scrub 2 \| back \| \*\*FAIL\*\* \| — \| angle 1 never started moving; note: webcam/
      )
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("escapes a backslash and a pipe in a step's reasons, so the cell keeps its column", function () {
    const text = markdownOf({
      target: 'android-app',
      content: 'tp+',
      command: 'npm run e2e',
      startedAt: '2026-10-27T05:00:00Z',
      finishedAt: '2026-10-27T05:10:00Z',
      steps: [
        {
          step: 'Watch',
          pass: false,
          startMs: null,
          reasons: ['read C:\\ then a | b'],
          notes: ['ends in \\']
        }
      ]
    })
    const row = text.split('\n').find(line => line.startsWith('| Watch |'))
    assert.equal(
      row,
      '| Watch | **FAIL** | — | read C:\\\\ then a \\| b; note: ends in \\\\ |'
    )
  })

  it('shows a step the screenshots could not measure as not measured, not passed', function () {
    const text = markdownOf({
      target: 'android-app',
      content: 'tp+',
      command: 'npm run e2e',
      startedAt: 'a',
      finishedAt: 'b',
      steps: [
        { step: 'Watch', pass: true, startMs: 1200, reasons: [], notes: [] },
        {
          step: 'scrub 1',
          pass: false,
          startMs: null,
          reasons: [],
          notes: [],
          unmeasured: ['Home not measured: screenshots took 6.8 s']
        }
      ]
    })
    assert.match(text, /1 of 2 steps passed, 1 not measured\./)
    assert.match(
      text,
      /\| scrub 1 \| not measured \| — \| Home not measured: screenshots took 6\.8 s \|/
    )
  })

  describe('teardown', function () {
    const base = {
      target: 'web-safari-ios',
      content: 'tp+',
      command: 'npm run e2e',
      startedAt: 'a',
      finishedAt: 'b',
      steps: [
        { step: 'Watch', pass: true, startMs: 1200, reasons: [], notes: [] }
      ]
    }
    const section = (text: string): string | undefined =>
      text.split('## Teardown\n\n')[1]

    it('writes no section for a recorded row', function () {
      assert.doesNotMatch(markdownOf(base), /Teardown/)
    })

    it('counts one camera, two and none, with none live', function () {
      assert.equal(
        section(markdownOf({ ...base, teardown: { ended: 1, problems: [] } })),
        'ended 1 camera; none live\n'
      )
      assert.equal(
        section(markdownOf({ ...base, teardown: { ended: 2, problems: [] } })),
        'ended 2 cameras; none live\n'
      )
      assert.equal(
        section(markdownOf({ ...base, teardown: { ended: 0, problems: [] } })),
        'ended 0 cameras; none live\n'
      )
    })

    it('lists each problem under the count, a pipe escaped', function () {
      const text = markdownOf({
        ...base,
        teardown: {
          ended: 1,
          problems: [
            'camera b: answered 404',
            'still live after 30 s: camera a (Home | 1, idle)'
          ]
        }
      })
      assert.match(text, /\| Watch \| pass \| 1200 ms \| {2}\|\n\n## Teardown/)
      assert.equal(
        section(text),
        'ended 1 camera\n- camera b: answered 404\n- still live after 30 s: camera a (Home \\| 1, idle)\n'
      )
    })
  })

  describe('the landing table', function () {
    const base = {
      target: 'web-safari-ios',
      content: 'tp+',
      command: 'npm run e2e',
      startedAt: '2026-12-18T05:00:00Z',
      finishedAt: '2026-12-18T05:10:00Z'
    }
    const scrub = (
      step: string,
      wantSec: number,
      gotSec: number | null,
      toleranceSec: number
    ): {
      step: string
      pass: boolean
      startMs: number
      reasons: string[]
      notes: string[]
      evidence: unknown
    } => ({
      step,
      pass: true,
      startMs: 1200,
      reasons: [],
      notes: [],
      evidence: {
        readout: [],
        landing: {
          wantSec,
          gotSec,
          toleranceSec,
          terms: { trackSec: 0.5, edgeSec: 4.95, readSec: 3, windowSec: 1.5 },
          edgeAgeMs: 1500
        }
      }
    })

    it('writes a row per landing and the largest error, after the steps', function () {
      const text = markdownOf({
        ...base,
        steps: [
          { step: 'Watch', pass: true, startMs: 900, reasons: [], notes: [] },
          scrub('1: scrub 1 to 25 %', 50, 51.2, 3.2),
          scrub('1: scrub 4 to 90 %', 180, 176.6, 8.4),
          scrub('1: scrub 5 to 10 %', 20, null, 2)
        ],
        teardown: { ended: 1, problems: [] }
      })
      const landing = text.slice(
        text.indexOf('## Landing'),
        text.indexOf('## Teardown')
      )
      assert.equal(
        landing,
        [
          '## Landing',
          '',
          '| Step | Want | Got | Error | Tolerance | Track / edge / read / window |',
          '| --- | --- | --- | --- | --- | --- |',
          '| 1: scrub 1 to 25 % | 50.0 s | 51.2 s | +1.2 s | 3.2 s | 0.50 / 4.95 / 3.00 / 1.50 s |',
          '| 1: scrub 4 to 90 % | 180.0 s | 176.6 s | -3.4 s | 8.4 s | 0.50 / 4.95 / 3.00 / 1.50 s |',
          '| 1: scrub 5 to 10 % | 20.0 s | — | — | 2.0 s | 0.50 / 4.95 / 3.00 / 1.50 s |',
          '',
          'largest error: 3.4 s (tolerance 8.4 s at that step)',
          '',
          ''
        ].join('\n')
      )
    })

    it('leaves out steps without a landing, and writes no table with none', function () {
      const none = markdownOf({
        ...base,
        steps: [
          { step: 'Watch', pass: true, startMs: 900, reasons: [], notes: [] },
          {
            step: 'scrub',
            pass: true,
            startMs: 900,
            reasons: [],
            notes: [],
            evidence: { readout: [] }
          },
          {
            step: 'odd',
            pass: true,
            startMs: 900,
            reasons: [],
            notes: [],
            evidence: { landing: { wantSec: 'x' } }
          },
          {
            step: 'odd too',
            pass: true,
            startMs: 900,
            reasons: [],
            notes: [],
            evidence: 'text'
          }
        ]
      })
      assert.doesNotMatch(none, /## Landing/)
      const one = markdownOf({
        ...base,
        steps: [
          { step: 'Watch', pass: true, startMs: 900, reasons: [], notes: [] },
          scrub('1: scrub 2 to 70 %', 140, 140, 4)
        ]
      })
      assert.equal(one.match(/^\| 1: scrub 2 to 70 % \| 140\.0 s/gm)?.length, 1)
      assert.doesNotMatch(one, /\| Watch \| [0-9]/)
      assert.match(one, /\+0\.0 s/)
      assert.match(one, /largest error: 0\.0 s \(tolerance 4\.0 s/)
    })

    it('says so when no scrub said where it landed', function () {
      const text = markdownOf({
        ...base,
        steps: [scrub('1: scrub 1 to 25 %', 50, null, 3)]
      })
      assert.match(
        text,
        /largest error: — \(no scrub said where it landed\)\n$/
      )
    })
  })
})

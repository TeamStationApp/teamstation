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
})

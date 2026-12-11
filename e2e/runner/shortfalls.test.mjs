import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { runItem } from './harness.mjs'
import {
  dedupeShortfalls,
  gapShortfalls,
  preflightShortfalls,
  shortfallLines,
  shortfallName,
  SHORTFALLS,
  shortfallTotals,
  totalLines
} from './shortfalls.mjs'
import { sweepShortfalls } from './sweep/sweep.mjs'

/** The tools (or capabilities) of rows, in order. */
const names = rows => rows.map(shortfallName)

/** A scenario's needs with nothing in them, and `extra`. */
const needs = extra => ({
  file: 'e2e/tests/app-shell/x.e2e.ts',
  stack: 'none',
  fixtures: [],
  roles: [],
  dumps: 0,
  ...extra
})

describe('the Mason shortfalls (U24)', () => {
  it('derives every row of the committed table from the need that names it', () => {
    const on = (extra, platform = 'linux') =>
      names(preflightShortfalls(needs(extra), { scenario: 's#1', platform }))
    assert.deepEqual(on({}), [])
    // A mail fixture: gog.
    assert.deepEqual(on({ fixtures: ['mail'] }), ['gog'])
    // A seat stack, or a seat fixture: the seat command.
    assert.deepEqual(on({ stack: 'seat' }), ['seatCommand'])
    assert.deepEqual(on({ seat: true }), ['seatCommand'])
    // A role that needs video, on macOS only: swift.
    assert.deepEqual(
      on(
        { roles: [{ role: 'phone', needs: ['ios-phone', 'video'] }] },
        'darwin'
      ),
      ['swift']
    )
    assert.deepEqual(
      on({ browser: { role: 'browser', needs: ['video'] } }, 'darwin'),
      ['swift']
    )
    assert.deepEqual(
      on({ browser: { role: 'browser', needs: ['video'] } }, 'linux'),
      []
    )
    // A legacy spec: the native device tools and the local stack's database tools.
    const native = SHORTFALLS.find(
      row => row.step === 'devices' && row.tools != null
    ).tools
    assert.deepEqual(on({ legacy: true }), [
      ...native,
      'createdb',
      'dropdb',
      'psql'
    ])
    // A simulator or emulator role: the native device tools.
    assert.deepEqual(
      on({
        roles: [{ role: 'phone', needs: ['ios-phone'], simulator: 'allowed' }]
      }),
      native
    )
    // A dump restore: pg_dump, pg_restore, psql.
    assert.deepEqual(on({ dumps: 1 }), ['pg_dump', 'pg_restore', 'psql'])
    // A pool stack is a Mason machine reached by mason ssh/scp: no row.
    assert.deepEqual(on({ stack: 'isolated' }), [])
    for (const row of SHORTFALLS)
      assert.ok(
        !(row.tools ?? []).includes('the DigitalOcean API') &&
          !(row.tools ?? []).includes('scp'),
        row.why
      )
    // A streaming spec: rsync over OpenSSH (its HLS mirror), and no TV-remote or NDI command, whatever the caller hands.
    assert.deepEqual(
      on({ file: 'e2e/tests/streaming/targeted/gap-seek.e2e.ts' }),
      ['rsync', 'ssh']
    )
    assert.deepEqual(on({ file: 'e2e\\tests\\streaming\\soak\\soak.e2e.ts' }), [
      'rsync',
      'ssh'
    ])
    assert.deepEqual(on({ file: 'e2e/tests/app-shell/streaming.e2e.ts' }), [])
    const soak = {
      tvRemote: { command: ['/opt/bench/bin/tv-remote', 'press'] },
      ndiCapture: { command: ['ndi-grab', '--once'] }
    }
    const streaming = preflightShortfalls(
      needs({
        file: 'e2e/tests/streaming/targeted/gap-seek.e2e.ts',
        stack: 'isolated'
      }),
      { scenario: 'streaming#1', soak, platform: 'linux' }
    )
    assert.deepEqual(names(streaming), ['rsync', 'ssh'])
    assert.equal(
      streaming[0].issue,
      'Mason copies a directory tree from a test machine'
    )
    assert.ok(
      !SHORTFALLS.some(row => /soak/.test(String(row.derivedFrom))),
      'no row is derived from the soak'
    )
    // Each row: scenario, step, tool, why and a suggested issue.
    for (const row of streaming) {
      assert.equal(row.scenario, 'streaming#1')
      for (const key of ['step', 'why', 'issue'])
        assert.equal(typeof row[key], 'string', key)
    }
    // Every tool row of the table is derived by one of the needs above.
    const derived = new Set([
      ...on(
        {
          fixtures: ['mail'],
          stack: 'isolated',
          legacy: true,
          dumps: 1,
          roles: [{ needs: ['video'] }]
        },
        'darwin'
      ),
      ...on({ stack: 'seat' }),
      ...on({ file: 'e2e/tests/streaming/targeted/gap-seek.e2e.ts' })
    ])
    for (const row of SHORTFALLS.filter(entry => entry.tools != null))
      for (const tool of row.tools) assert.ok(derived.has(tool), tool)
    // A scenario named by its file when none is given.
    assert.equal(
      preflightShortfalls(needs({ fixtures: ['mail'] }))[0].scenario,
      'e2e/tests/app-shell/x.e2e.ts'
    )
  })

  it("adds a Blocked mason-gap: reason's capability, known or not", () => {
    const rows = gapShortfalls(
      'mason-gap:js-client-target: the Mason client cannot reach x; then mason-gap:testing-secrets, and mason-gap:js-client-target again',
      's#1'
    )
    assert.deepEqual(
      rows.map(row => [row.capability, row.step, row.scenario]),
      [
        ['mason-gap:js-client-target', 'devices', 's#1'],
        ['mason-gap:testing-secrets', 'secrets', 's#1']
      ]
    )
    assert.deepEqual(
      gapShortfalls('mason-gap:teleport', 's').map(row => [
        row.capability,
        row.step,
        row.why,
        row.issue
      ]),
      [['mason-gap:teleport', 'run', 'Mason lacks it', 'Mason: teleport']]
    )
    for (const capability of [
      'mason-gap:webcam-crops',
      'mason-gap:pinned-target',
      'mason-gap:build-trigger-key'
    ])
      assert.equal(
        gapShortfalls(capability)[0].issue,
        SHORTFALLS.find(row => row.capability === capability).issue
      )
    assert.deepEqual(gapShortfalls(undefined), [])
    // A setup gap is a shortfall row too: the known one with its own issue, an unknown one as the setup's.
    assert.deepEqual(
      gapShortfalls(
        'setup-gap:goldens-imported: golden g is pinned at abc, which no stage of a > develop > master holds',
        's'
      ).map(row => [row.capability, row.step, row.issue]),
      [
        [
          'setup-gap:goldens-imported',
          'goldens',
          'Import the pinned goldens into the testing Space (goldens import)'
        ]
      ]
    )
    assert.deepEqual(
      gapShortfalls('setup-gap:fixture-seeded', 's').map(row => [
        row.capability,
        row.step,
        row.why,
        row.issue
      ]),
      [
        [
          'setup-gap:fixture-seeded',
          'run',
          'the setup lacks it',
          'Setup: fixture-seeded'
        ]
      ]
    )
    assert.deepEqual(gapShortfalls('no Mason target'), [])
  })

  it('keeps each row once, totals them by tool or capability with their scenario counts, and prints both', () => {
    const rows = [
      { scenario: 'a', step: 'stack', tool: 'ssh', why: 'w', issue: 'i' },
      { scenario: 'a', step: 'stack', tool: 'ssh', why: 'again', issue: 'i' },
      { scenario: 'b', step: 'stack', tool: 'ssh', why: 'w', issue: 'i' },
      {
        scenario: 'b',
        step: 'secrets',
        capability: 'mason-gap:testing-secrets',
        why: 'w',
        issue: 'j'
      },
      { scenario: 'b', step: 'other', tool: 'ssh', why: 'w', issue: 'i' },
      null,
      { scenario: 'c' }
    ]
    assert.equal(dedupeShortfalls(rows).length, 4)
    assert.deepEqual(dedupeShortfalls(undefined), [])
    const totals = shortfallTotals(rows)
    assert.deepEqual(totals, {
      ssh: {
        scenarios: ['a', 'b'],
        steps: ['stack', 'other'],
        issue: 'i',
        count: 2
      },
      'mason-gap:testing-secrets': {
        scenarios: ['b'],
        steps: ['secrets'],
        issue: 'j',
        capability: true,
        count: 1
      }
    })
    assert.deepEqual(totalLines(totals), [
      'Mason shortfalls:',
      '  ssh\t2 scenario(s)\t(issue: i)',
      '  mason-gap:testing-secrets\t1 scenario(s)\t(issue: j)'
    ])
    assert.deepEqual(totalLines({}), ['Mason shortfalls: none'])
    assert.deepEqual(shortfallLines(rows.slice(0, 1)), [
      'Mason shortfalls:',
      '  ssh\tstack\tw\t(issue: i)'
    ])
    assert.deepEqual(shortfallLines([{ tool: 'gog' }]), [
      'Mason shortfalls:',
      '  gog\t\t\t(issue: )'
    ])
    assert.deepEqual(shortfallLines([]), ['Mason shortfalls: none'])
    const tied = shortfallTotals([
      { scenario: 'a', tool: 'b-tool' },
      { scenario: 'a', tool: 'a-tool' }
    ])
    assert.deepEqual(totalLines(tied), [
      'Mason shortfalls:',
      '  a-tool\t1 scenario(s)\t(issue: )',
      '  b-tool\t1 scenario(s)\t(issue: )'
    ])
  })

  it("puts a run's shortfalls on its sweep row, and totals the sweep's rows, a Blocked reason's gap included, each under the row's key", async () => {
    const shortfalls = [
      { scenario: 'x/y#z', step: 'stack', tool: 'ssh', why: 'w', issue: 'i' }
    ]
    const runOne = async () => ({
      code: 0,
      result: { status: 'passed', runner: { shortfalls } }
    })
    const row = await runItem(
      {
        id: 'x/y#z',
        surface: 'web-chromium',
        file: 'e2e/tests/x/y.e2e.ts',
        scenario: 'z'
      },
      {
        checkout: '/ts',
        apps: {},
        runDir: '/r',
        runId: 'r1',
        deps: { runOne, placement: 'mac' }
      }
    )
    assert.deepEqual(row.shortfalls, shortfalls)
    const none = await runItem(
      { id: 'x/y#z', surface: 'web-chromium', file: 'f', scenario: 'z' },
      {
        checkout: '/ts',
        apps: {},
        runDir: '/r',
        runId: 'r1',
        deps: {
          runOne: async () => ({
            code: 0,
            result: { status: 'passed', runner: { shortfalls: [] } }
          }),
          placement: 'mac'
        }
      }
    )
    assert.equal(Object.hasOwn(none, 'shortfalls'), false)
    const summary = sweepShortfalls({
      counts: {},
      total: 3,
      rows: [
        { key: 'x/y#z@web-chromium', status: 'passed', shortfalls },
        {
          key: 'x/w#v@web-chromium',
          status: 'passed',
          shortfalls: [
            {
              scenario: 'x/w#v',
              step: 'stack',
              tool: 'ssh',
              why: 'w',
              issue: 'i'
            }
          ]
        },
        {
          key: 'p/q#r@ios-app',
          status: 'blocked',
          reason:
            'mason-gap:js-client-target: the Mason client cannot reach it yet'
        }
      ]
    })
    assert.deepEqual(summary.shortfalls.ssh.scenarios, [
      'x/y#z@web-chromium',
      'x/w#v@web-chromium'
    ])
    assert.equal(summary.shortfalls.ssh.count, 2)
    assert.deepEqual(
      summary.shortfalls['mason-gap:js-client-target'].scenarios,
      ['p/q#r@ios-app']
    )
    assert.deepEqual(
      sweepShortfalls({ counts: {}, total: 0, rows: [] }).shortfalls,
      {}
    )
  })
})

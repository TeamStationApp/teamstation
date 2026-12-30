import { runInNewContext } from 'node:vm'

import { expect } from 'chai'
import { JSDOM } from 'jsdom'
import { describe, it } from 'mocha'

import * as modalLog from '../../../src/app/scheduling/buildLog'
import type { E2eContext } from '../../core/spec'
import {
  fakeWeb,
  here,
  type MeshSession,
  meshSession
} from '../umpires/web.test'
import {
  apiGet,
  bodyText,
  buildLog,
  COUNTS,
  countsShown,
  DAY_HEADER,
  DISCARD,
  editDistance,
  expectGoesOn,
  firstShown,
  FULL_LOG,
  FULL_LOG_BREAK,
  fullLogLines,
  hierarchyIds,
  hierarchyTexts,
  type LastLine,
  LOG_LINE,
  logBox,
  openScheduler,
  phaseTimingsText,
  previewRequested,
  recordedPhaseLines,
  requested,
  RUNNING_LINE,
  stepTimings,
  STOPPED_LINE,
  warnings,
  WATCH_PAGE,
  watchLastLine,
  WORKER
} from './autoScheduler'

/** A mesh browser's session on a page made of `html`: it has no puppeteer page. */
function webOn(html: string, url?: string): MeshSession {
  return meshSession(fakeWeb(html, url), 'schedule/fake/spec')
}

describe('the Auto-Scheduler rig', function () {
  it('opens the scheduler signed in, with the page watched from its first script', async function () {
    const web = webOn('')
    Object.assign(web.dom.window, {
      fetch: async () => ({
        status: 200,
        text: async () =>
          JSON.stringify({
            divisionIds: Object.keys(COUNTS),
            fieldIds: ['1', '2', '3', '4', '5']
          })
      })
    })
    const asked: unknown[] = []
    const ctx = {
      stack: { origin: 'https://stack.example.test' },
      fixture: async (world: string) => {
        asked.push(world)
        return { nonce: 'n1', ids: { league: 'lea 1' } }
      },
      browser: async (size: unknown, emulation: unknown) => {
        asked.push([size, emulation])
        return web
      },
      signIn: async (role: string) => {
        asked.push(role)
      },
      checkpoint: async (
        name: string,
        { readBack }: { readBack: () => Promise<void> }
      ) => {
        asked.push(name)
        await readBack()
      }
    } as unknown as E2eContext
    const opened = await openScheduler(ctx, { beforeLoad: 'window.mine = 1' })
    expect(opened.web).equals(web)
    expect(opened.leagueName).equals('Packed League n1')
    expect(asked).deep.equals([
      'packed-league',
      [
        { width: 390, height: 844 },
        { beforeLoad: `${WATCH_PAGE}window.mine = 1` }
      ],
      'admin',
      'divisions-chosen'
    ])
    expect(web.calls.filter(([name]) => name === 'openLink')).deep.equals([
      ['openLink', { link: 'https://stack.example.test' }],
      [
        'openLink',
        {
          link: 'https://stack.example.test/groups/league/lea%201/scheduler'
        }
      ]
    ])
  })

  it('reads the page’s text, requests, warnings, build log and API', async function () {
    const web = webOn(
      `<p>Build schedule</p><div data-testid="schedule-build-log-full">${FULL_LOG}</div>`
    )
    const { window } = web.dom
    window.eval(WATCH_PAGE)
    window.eval("console.warn('slow', 'frame')")
    const full = window.document.querySelector(
      '[data-testid="schedule-build-log-full"]'
    )!
    full.textContent = [FULL_LOG, '0:00  Preparing…'].join('\n')
    await new Promise(resolve => setTimeout(resolve, 0))
    Object.defineProperty(window, 'performance', {
      value: {
        getEntriesByType: (type: string) =>
          type === 'resource'
            ? [
                { name: 'https://stack.example.test/scheduler-worker-A1.js' },
                { name: 'https://stack.example.test/app.js' }
              ]
            : []
      }
    })
    const fetched: unknown[] = []
    Object.assign(window, {
      fetch: async (url: string, init: { credentials: string }) => {
        fetched.push([url, init.credentials])
        return {
          status: url.endsWith('/none') ? 204 : 200,
          text: async () => (url.endsWith('/none') ? '' : '{"ok":true}')
        }
      }
    })
    expect(await bodyText(web)).contains('Build schedule')
    expect(await requested(web, WORKER)).deep.equals([
      'https://stack.example.test/scheduler-worker-A1.js'
    ])
    expect(await warnings(web)).deep.equals(['slow frame'])
    expect(await buildLog(web)).deep.equals(['0:00  Preparing…'])
    expect(await apiGet(web, '/leagues')).deep.equals({
      status: 200,
      body: { ok: true }
    })
    expect(await apiGet(web, '/none')).deep.equals({ status: 204, body: null })
    expect(fetched).deep.equals([
      ['/api/v1/leagues', 'include'],
      ['/api/v1/none', 'include']
    ])
  })

  it('waits for the first text shown, a failed read being not yet', async function () {
    let failures = 1
    const web = {
      web: {
        evaluate: async () => {
          if (failures-- > 0) throw new Error('the document went')
          return 'BUILDING SCHEDULE'
        }
      }
    } as unknown as MeshSession
    expect(await firstShown(web, ['No', 'Building schedule'], 5000)).equals(
      'Building schedule'
    )
    failures = Infinity
    let message = ''
    await firstShown(web, ['No'], 0).catch((error: unknown) => {
      message = (error as Error).message
    })
    expect(message).equals(
      'None of ["No"] showed; the last read failed: Error: the document went'
    )
  })

  it('waits for a preview’s request, a failed read being not yet', async function () {
    const sent = 'https://app.test/api/v1/schedule-previews/p%201/preparation'
    let failures = 1
    const web = {
      web: {
        evaluate: async () => {
          if (failures-- > 0) throw new Error('the document went')
          return [sent]
        }
      }
    } as unknown as MeshSession
    expect(await previewRequested(web, DISCARD, 5000)).equals('p 1')
    failures = Infinity
    let message = ''
    await previewRequested(web, DISCARD, -1).catch((error: unknown) => {
      message = (error as Error).message
    })
    expect(message).equals(
      `No request matched ${DISCARD}; the last read failed: Error: the document went`
    )
  })

  it('reads the log box in the page from its source alone, with no helper of the test transform', async function () {
    // The page has only its document: a function the transform gave a helper
    // fails here as it does in the browser.
    const plain = fakeWeb(`
      <div data-testid="schedule-build-modal">
        <h2 role="heading">Building schedule</h2>
        <div data-testid="schedule-build-log"><div dir="auto">0:02  Finding a schedule…</div><div aria-hidden="true"><div dir="auto">0:02  Model (1.0 s)</div></div></div>
      </div>`)
    const web = meshSession(plain)
    // The hidden words are those the row had, fading out over it.
    const { document } = web.dom.window
    const box = document.querySelector('[data-testid="schedule-build-log"]')!
    for (const [name, value] of Object.entries({
      clientHeight: 80,
      scrollHeight: 160,
      scrollTop: 80,
      getBoundingClientRect: () => ({ top: 20 })
    }))
      Object.defineProperty(box, name, { value })
    Object.defineProperty(box.firstElementChild, 'getBoundingClientRect', {
      value: () => ({ top: 90 })
    })
    for (const read of [web, meshSession(here(plain))])
      expect(await logBox(read)).deep.equals({
        heading: 'Building schedule',
        lines: ['0:02  Finding a schedule…'],
        height: 80,
        fromFoot: 0,
        firstLineTop: 70
      })
    document.querySelector('h2')!.remove()
    expect((await logBox(web))?.heading).equals(null)
    box.remove()
    expect(await logBox(web)).equals(null)
  })

  it('reads the log’s last line at each frame, from its source alone, until told to stop', async function () {
    const row = (innerText: string, top: number, leaving = false): unknown => ({
      innerText,
      closest: () => (leaving ? {} : null),
      getBoundingClientRect: () => ({ top, bottom: top + 20 })
    })
    let rows = [
      row('0:03  Continuing to process…', 60),
      row('0:03  Old', 80, true)
    ]
    const box = {
      clientHeight: 80,
      querySelectorAll: () => rows,
      getBoundingClientRect: () => ({ top: 20 })
    }
    const frames: Array<() => void> = []
    let shown: unknown = null
    const page: Record<string, unknown> = {}
    const sandbox = {
      window: page,
      performance: { now: () => 5 },
      requestAnimationFrame: (next: () => void) => frames.push(next),
      document: { querySelector: () => shown }
    }
    const read = await watchLastLine({
      web: {
        evaluate: async (fn: () => unknown) =>
          runInNewContext(`(${fn.toString()})()`, sandbox)
      }
    } as unknown as MeshSession)
    // No modal yet, then no line, then two lines.
    shown = { ...box, querySelectorAll: () => [] }
    frames.shift()?.()
    shown = box
    rows = [...rows, row('0:04  Finding a schedule…', 80)]
    frames.shift()?.()
    const seen = await read()
    expect(JSON.parse(JSON.stringify(seen))).deep.equals([
      {
        at: 5,
        line: '0:04  Finding a schedule…',
        top: 60,
        bottom: 80,
        height: 80,
        above: ['0:03  Continuing to process…']
      }
    ])
    // Told to stop, it asks for no more frames.
    frames.shift()?.()
    expect(frames).lengthOf(0)
  })

  it('tells a log that goes on in sight from one that does not', function () {
    const answer = 'Continuing to process…'
    const frame = (
      at: number,
      line: string,
      top = 60,
      above = [`0:03  ${answer}`]
    ): LastLine => ({ at, line, top, bottom: top + 20, height: 80, above })
    const before = frame(0, '0:03  Finding a schedule…', 60, [])
    const good = [
      before,
      frame(16, '0:03  Finding a schedule…'),
      frame(300, '0:03  Finding a schedule…', 60.4),
      frame(1000, '0:04  Finding a schedule…'),
      // The next step's own line scrolls in.
      frame(1100, '0:04  Placing games…', 80)
    ]
    expectGoesOn(good, answer)
    // Another step's line before it says nothing of this one.
    expectGoesOn(
      [{ ...before, line: '0:03  Else…', top: 0 }, ...good.slice(1)],
      answer
    )
    // With the same step to the end.
    expectGoesOn(
      [
        before,
        frame(16, '0:03  Finding a schedule…'),
        frame(300, '0:04  Finding a schedule…')
      ],
      answer
    )
    const bad: Array<[LastLine[], string]> = [
      [[before], 'a frame with'],
      // The clock stands.
      [good.slice(0, 3), 'the clocks'],
      // It is pushed down and scrolls back.
      [
        [before, frame(16, '0:03  Finding a schedule…', 80), ...good.slice(2)],
        'top in the box'
      ],
      // It stands still, but out of sight.
      [good.map(each => ({ ...each, top: 80, bottom: 100 })), 'in sight']
    ]
    for (const [frames, why] of bad)
      expect(() => {
        expectGoesOn(frames, answer)
      }, why).throws(why)
  })

  it('knows the packed league’s exact counts', function () {
    expect(Object.values(COUNTS).join('/')).equals('10/10/12/14/16/16')
  })

  it('matches a day header as every platform shows it, and not Hermes’s old one', function () {
    const header = new RegExp(`^${DAY_HEADER}$`)
    expect(header.test('Mon · Feb · 22')).equals(true)
    expect(header.test('Sat · Dec · 5')).equals(true)
    expect(header.test('undefined · undefined · 22')).equals(false)
  })

  it('tells the modal’s log lines from the rest of the screen', function () {
    expect(
      LOG_LINE.test('0:03  Model: 23,776 possible games, 10,685 rules (1.2 s)')
    ).equals(true)
    expect(LOG_LINE.test('12:05  Games placed (4.0 s)')).equals(true)
    expect(LOG_LINE.test('Building schedule')).equals(false)
    expect(LOG_LINE.test('3:15 PM')).equals(false)
  })

  it('reads every text of a hierarchy, depth first', function () {
    expect(
      hierarchyTexts({
        children: [
          { text: 'Building schedule' },
          { text: '', children: [{ text: '0:01  Prepared (0.4 s)' }] },
          { children: [] }
        ]
      })
    ).deep.equals(['Building schedule', '0:01  Prepared (0.4 s)'])
  })

  it('writes a build’s timings under its command, with each phase’s own time', function () {
    const text = phaseTimingsText({
      command: 'npm run -s e2e -- run x#y',
      platform: 'web-chromium',
      scenario: 'x#y',
      buildToPreviewMs: 14_250,
      lines: [
        '0:00  Prepared (0.4 s)',
        '0:05  Found a schedule with 330 games — at most 338 possible (2.4%)',
        '0:09  Games per team settled (8.1 s)'
      ],
      notes: ['a note']
    }).split('\n')
    expect(text[0]).equals('$ npm run -s e2e -- run x#y')
    expect(text).includes('Build to preview: 14.3 s')
    expect(text).includes('  Prepared: 0.4 s (logged at 0:00)')
    expect(text).includes('  Games per team settled: 8.1 s (logged at 0:09)')
    expect(text.filter(line => line.includes('Found a schedule'))).lengthOf(1)
    expect(text).includes('a note')
  })

  it('pairs each step’s end with its start, the better schedules between them', function () {
    const lines = [
      '0:00  Preparing…',
      '0:00  Prepared (0.4 s)',
      '0:00  Finding a schedule…',
      '0:09  Found a schedule with 330 games — at most 341 possible (2.4%)',
      '0:12  Time limit reached: best 330 games; at most 338 possible',
      '0:19  Games per team settled (19.3 s)',
      '0:19  Shortfall explained: S5 (5.0 s)'
    ]
    expect(stepTimings(lines)).deep.equals([
      { step: 'Prepared', seconds: '0.4', startedAt: '0:00', endedAt: '0:00' },
      {
        step: 'Games per team settled',
        seconds: '19.3',
        startedAt: '0:00',
        endedAt: '0:19'
      },
      {
        step: 'Shortfall explained: S5',
        seconds: '5.0',
        startedAt: null,
        endedAt: '0:19'
      }
    ])
    const text = phaseTimingsText({
      command: 'c',
      platform: 'p',
      scenario: 's',
      buildToPreviewMs: 20_000,
      lines
    }).split('\n')
    expect(text).includes(
      '  Games per team settled: 19.3 s (started at 0:00, logged at 0:19)'
    )
    expect(text).includes('  Shortfall explained: S5: 5.0 s (logged at 0:19)')
    expect(text).includes('  0:00  Finding a schedule…')
  })

  it('keeps a finished build’s log to its upload’s end, shown just before the modal closes', async function () {
    const dom = new JSDOM('<!doctype html><body></body>', {
      runScripts: 'outside-only'
    })
    const { document } = dom.window
    dom.window.eval(WATCH_PAGE)
    const changed = async (): Promise<void> => {
      await new Promise(resolve => setTimeout(resolve, 0))
    }
    const full = document.createElement('div')
    full.setAttribute('data-testid', 'schedule-build-log-full')
    full.textContent = [FULL_LOG, '0:00  Preparing…'].join('\n')
    document.body.appendChild(full)
    await changed()
    full.textContent = [
      FULL_LOG,
      '0:00  Preparing…',
      '0:00  Prepared (0.4 s)',
      '0:00  Finding a schedule…',
      '0:10  Games placed (10.2 s)',
      '0:11  Saving…'
    ].join('\n')
    await changed()
    // The upload's end, as the modal shows it for one render, then closes.
    full.textContent = `${full.textContent}\n0:12  Saved (0.8 s)`
    await changed()
    full.remove()
    await changed()
    const lines = (
      dom.window as unknown as { __buildLog: () => string[] }
    ).__buildLog()
    expect(lines.at(-1)).equals('0:12  Saved (0.8 s)')
    expect(stepTimings(lines).at(-1)).deep.equals({
      step: 'Saved',
      seconds: '0.8',
      startedAt: '0:11',
      endedAt: '0:12'
    })
    expect(
      phaseTimingsText({
        command: 'c',
        platform: 'p',
        scenario: 's',
        buildToPreviewMs: 13_000,
        lines
      }).split('\n')
    ).includes('  Saved: 0.8 s (started at 0:11, logged at 0:12)')
    dom.window.close()
  })

  it('reads a division’s games once its own teams are listed, and not those fading out', async function () {
    const dom = new JSDOM('<!doctype html><body></body>', {
      runScripts: 'outside-only'
    })
    const { document } = dom.window
    const list = (name: string): string =>
      `<div aria-label="${name} Team 1: ${COUNTS[name]} games · Sat 4"></div>`
    let tapped = ''
    let drawn = ''
    let slow = true
    const web = {
      m: {
        tapOn: async ({ text }: { text: string }) => {
          if (text !== 'Fairness') tapped = text
        }
      },
      web: {
        evaluate: async (script: () => string[]) => {
          const read = dom.window.eval(`(${script.toString()})()`)
          // The tapped division is drawn after this read, over the one before.
          if (tapped !== drawn && slow)
            document.body.innerHTML = `${list(tapped)}<div aria-hidden="true">${drawn === '' ? '' : list(drawn)}</div>`
          drawn = tapped
          return read
        }
      }
    } as unknown as MeshSession
    expect(await countsShown(web)).deep.equals(
      Object.fromEntries(
        Object.entries(COUNTS).map(([name, games]) => [name, [games]])
      )
    )
    // A read called in Node, on the same page.
    const teams = fakeWeb('<b></b>')
    teams.m.tapOn = async ({ text }: { text: string }) => {
      if (text !== 'Fairness')
        teams.dom.window.document.body.innerHTML = list(text)
    }
    const counts = await countsShown(meshSession(here(teams)))
    expect(counts.S6).deep.equals([COUNTS.S6])
    // A list that never comes is an error, never the one before it.
    slow = false
    let message = ''
    await countsShown(web, 0).catch((error: unknown) => {
      message = (error as Error).message
    })
    expect(message).includes('S6 Team 1 in S1')
    dom.window.close()
  })

  it('tells a step the build stopped from a running one, and times it', function () {
    const stopped = '0:12  Finding a schedule — stopped (12.0 s)'
    expect(RUNNING_LINE.test(stopped)).equals(false)
    expect(RUNNING_LINE.test('0:12  Finding a schedule…')).equals(true)
    expect(STOPPED_LINE.exec(stopped)?.slice(1)).deep.equals([
      '0:12',
      'Finding a schedule',
      '12.0'
    ])
    expect(STOPPED_LINE.test('0:19  Games per team settled (19.3 s)')).equals(
      false
    )
    // A failed build's full log: the model's line stopped by the next
    // step's start, both said stopped when the build failed.
    const lines = [
      '0:00  Prepared (0.4 s)',
      '0:01  Building the model…',
      '0:02  Finding a schedule…',
      '0:09  Found a schedule with 330 games — at most 341 possible (2.4%)',
      '0:02  Building the model — stopped (1.5 s)',
      '0:14  Finding a schedule — stopped (12.0 s)'
    ]
    expect(stepTimings(lines)).deep.equals([
      { step: 'Prepared', seconds: '0.4', startedAt: null, endedAt: '0:00' },
      {
        step: 'Building the model',
        seconds: '1.5',
        startedAt: '0:01',
        endedAt: '0:02',
        stopped: true
      },
      {
        step: 'Finding a schedule',
        seconds: '12.0',
        startedAt: '0:02',
        endedAt: '0:14',
        stopped: true
      }
    ])
    expect(
      phaseTimingsText({
        command: 'c',
        platform: 'p',
        scenario: 's',
        buildToPreviewMs: 0,
        lines
      }).split('\n')
    ).includes(
      '  Finding a schedule: stopped after 12.0 s (started at 0:02, logged at 0:14)'
    )
  })

  it('reads the full log by the modal’s own heading and separator', function () {
    expect(FULL_LOG).equals(modalLog.FULL_LOG)
    expect(FULL_LOG_BREAK).equals(modalLog.FULL_LOG_BREAK)
    // A log as the modal writes it, on the web and on a phone.
    const log = [
      { type: 'event', event: { kind: 'phase-start', phase: 'model' }, at: 0 },
      {
        type: 'event',
        event: { kind: 'phase', phase: 'model', ms: 1200 },
        at: 1200
      }
    ] as const satisfies readonly modalLog.BuildLogAction[]
    const lines = log
      .reduce(modalLog.logReducer, modalLog.startLog(0))
      .transcript.map(modalLog.lineText)
    for (const separator of ['\n', modalLog.FULL_LOG_BREAK])
      expect(
        fullLogLines([[modalLog.FULL_LOG, ...lines].join(separator)])
      ).deep.equals(['0:00  Building the model…', '0:01  Model (1.2 s)'])
  })

  it('finds the modal’s full log among a screen’s texts', function () {
    expect(
      fullLogLines(['Building schedule', '0:02  Finding a schedule…'])
    ).equals(null)
    expect(fullLogLines([FULL_LOG])).deep.equals([])
    expect(
      fullLogLines([
        'Building schedule',
        `${FULL_LOG}\n0:00  Preparing…\n0:00  Prepared (0.4 s)\n`,
        '0:00  Prepared (0.4 s)'
      ])
    ).deep.equals(['0:00  Preparing…', '0:00  Prepared (0.4 s)'])
    // A phone's: the test id of an empty view, its lines a line separator
    // apart.
    expect(
      fullLogLines(
        hierarchyIds({
          children: [
            { id: 'schedule-build-log', text: '0:00  Preparing…' },
            {
              id: [FULL_LOG, '0:00  Preparing…', '0:00  Prepared (0.4 s)'].join(
                FULL_LOG_BREAK
              )
            },
            { children: [{ id: '' }] }
          ]
        })
      )
    ).deep.equals(['0:00  Preparing…', '0:00  Prepared (0.4 s)'])
  })

  it('reads the phase lines a recording shows while the modal is up', function () {
    const read = recordedPhaseLines(
      [
        {
          atSec: 32.75,
          lines: ['Building schedule', '0:32 Shortfall explained: S6 (1.2 s)']
        },
        {
          atSec: 33,
          lines: [
            'Building schedule',
            '0:19 Found a schedule with 333 games - at most',
            '0:32 Shortfall explained: S6 (1.2 s)',
            '0:33 Options polished (0.9 s)',
            ' 0:33 Options chosen (0.0 s) ',
            'Cancel'
          ]
        },
        {
          atSec: 33.5,
          lines: ['WHAT COULDN’T BE MET', '0:40 Not a log (1.0 s)']
        }
      ],
      'Building schedule'
    )
    expect(read.lastModalSec).equals(33)
    expect(read.lines).deep.equals([
      {
        line: '0:32  Shortfall explained: S6 (1.2 s)',
        firstSec: 32.75,
        frames: 2
      },
      { line: '0:33  Options polished (0.9 s)', firstSec: 33, frames: 1 },
      { line: '0:33  Options chosen (0.0 s)', firstSec: 33, frames: 1 }
    ])
    expect(read.firstModalSec).equals(32.75)
    expect(recordedPhaseLines([], 'Building schedule')).deep.equals({
      firstModalSec: null,
      lastModalSec: null,
      lines: []
    })
  })

  it('leaves out a later misreading of a line, and keeps lines on screen together', function () {
    const frame = (
      atSec: number,
      ...lines: string[]
    ): { atSec: number; lines: string[] } => ({
      atSec,
      lines: ['Building schedule', ...lines]
    })
    const s5 = '0:32 Shortfall explained: S5 (1.0 s)'
    const s6 = '0:32 Shortfall explained: S6 (1.0 s)'
    const read = recordedPhaseLines(
      [
        frame(27.5, '0:00 Prepared (0.3 s)'),
        // Cut at the top of the log, more often than not.
        frame(27.75, '0:00 Prepared (0.5 s)'),
        frame(28, '0:00 Prepared (0.5 s)'),
        frame(32.75, '0:00 Prepared (0.5 s)', s5),
        frame(33, '0:32 Shorttall explained: S5 (1.0 s)', s6),
        frame(34, s5, s6, '0:34 Options chosen (0.0 s)'),
        frame(35.25, '0:32 Shortfall explained: 85 (1.0 s)', s6)
      ],
      'Building schedule'
    )
    expect(read.lines.map(({ line, frames }) => [line, frames])).deep.equals([
      ['0:00  Prepared (0.3 s)', 1],
      ['0:32  Shortfall explained: S5 (1.0 s)', 2],
      // One character from S5's, but on screen with it.
      ['0:32  Shortfall explained: S6 (1.0 s)', 3],
      ['0:34  Options chosen (0.0 s)', 1]
    ])
  })

  it('counts the edits between two lines', function () {
    expect(editDistance('S5', 'S5')).equals(0)
    expect(editDistance('S5', '85')).equals(1)
    expect(editDistance('Shortfall', 'Shorttall')).equals(1)
    expect(editDistance('', 'abc')).equals(3)
    expect(editDistance('Options polished', 'Options chosen')).greaterThan(2)
  })

  it('puts a preface under the command and an appendix after the log', function () {
    const text = phaseTimingsText({
      command: 'run',
      platform: 'ios-app',
      scenario: 's',
      buildToPreviewMs: 1000,
      lines: ['0:00  Prepared (0.3 s)'],
      preface: ['# sampled'],
      appendix: ['recorded']
    })
    const lines = text.split('\n')
    expect(lines[2]).equals('# sampled')
    expect(lines.at(-2)).equals('recorded')
  })
})

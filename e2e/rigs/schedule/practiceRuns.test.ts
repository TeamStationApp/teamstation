import { expect } from 'chai'
import { describe, it } from 'mocha'

import type {
  ClearCounts,
  ClearSelection
} from '../../../src/common/scheduleClearing'
import type { SchedulePreview } from '../../../src/common/schedulePreviews'
import { BlockedError } from '../../core/result'
import type { HarnessContext } from '../../core/spec'
import { fakeNetwork } from '../scoring/fakeNetwork'
import {
  fakeWeb,
  here,
  type MeshSession,
  meshSession
} from '../umpires/web.test'
import { type StageWeb, stageWorld } from './divisionStages'
import {
  buildPracticeRun,
  clearPracticeCalendar,
  openPracticeWorld,
  practiceRunOf,
  publishPracticeRun
} from './practiceRuns'

/** The world's manifest for one seed, with the `practice` stage's ids. */
function manifest(): any {
  return {
    world: 'auto-scheduler-division',
    nonce: 'n1',
    practiceStartsOn: '2027-03-01',
    accounts: { practiceAdmin: { email: 'a', password: 'p' } },
    ids: {
      practiceLeague: 'lea_1',
      practiceSeason: 'sea_1',
      practiceDivision: 'div_1',
      practicePlayoffs: 'div_2',
      practiceG1: 'gam_1'
    }
  }
}

/** `web` as the practice stage's browser; a visit is recorded in `visited`. */
function worldOn(web: MeshSession, visited: string[] = []): StageWeb {
  return {
    ...stageWorld(manifest(), 'practice'),
    web,
    visit: async path => {
      visited.push(path)
    }
  }
}

/** Runs `act` for each element tapped, named by its label or its text. */
function onTap(
  web: MeshSession,
  act: (name: string, node: Element) => void
): void {
  const { document } = web.dom.window
  web.m.tapOn = async ({ css }: { css: string }) => {
    const node = document.querySelector(css)
    if (node === null) throw new Error(`Nothing to tap: ${css}`)
    act(node.getAttribute('aria-label') ?? String(node.textContent), node)
  }
}

describe('practiceRuns: the practice world', function () {
  const context = (
    browser: (size: unknown, emulation: unknown) => Promise<MeshSession>
  ): HarnessContext =>
    ({
      stack: { origin: 'https://stack.example.test' },
      fixture: async () => manifest(),
      browser,
      signIn: async () => ({})
    }) as unknown as HarnessContext

  it('opens at the size asked, observing the network only when asked, and never resizes', async function () {
    const web = meshSession(fakeWeb(''))
    const asked: unknown[] = []
    const ctx = context(async (size, emulation) => {
      asked.push([size, emulation])
      return web
    })
    const world = await openPracticeWorld(ctx, {
      size: { width: 402, height: 874 },
      observeNetwork: true
    })
    await openPracticeWorld(ctx)
    expect(asked).deep.equals([
      [{ width: 402, height: 874 }, { observeNetwork: true }],
      [{ width: 1280, height: 800 }, { observeNetwork: false }]
    ])
    expect(world.web).equals(web)
    expect(world.on('2027-03-08')).equals('2027-03-08')
    expect(web.calls.map(([name]) => name)).not.include('resize')
  })

  it('passes on a browser’s refusal to open', async function () {
    const refusal = new BlockedError('mason-gap:browser-resize: none')
    let error: unknown
    await openPracticeWorld(
      context(async () => {
        throw refusal
      }),
      { observeNetwork: true }
    ).catch((thrown: unknown) => {
      error = thrown
    })
    expect(error).equals(refusal)
  })
})

describe('practiceRuns: publishing a practice run', function () {
  it('answers its own request, not an earlier one to the same path', async function () {
    const web = meshSession(
      fakeWeb('<div role="button">Publish this option</div>')
    )
    // The button is at the page's end, which is where it is scrolled to.
    const { document } = web.dom.window
    document.elementFromPoint = () => document.body
    document.documentElement.scrollBy = () => undefined
    Object.assign(web.m, { waitForAnimationToEnd: async () => undefined })
    const net = fakeNetwork()
    Object.defineProperty(web, 'network', { value: net.network })
    const path = '/api/v1/schedule-previews/pre_1/publications'
    const publish = (status: number, body: unknown): void => {
      net
        .send('POST', `https://stack.example.test${path}`)
        .answer(status, JSON.stringify(body))
    }
    publish(409, { code: 'conflict' })
    const body = {
      preview: { id: 'pre_1', status: 'published' },
      practices: { scheduled: 2, removed: 0 }
    }
    onTap(web, () => {
      publish(200, body)
    })
    expect(await publishPracticeRun(web, 'pre_1')).deep.equals({
      path,
      status: 200,
      body
    })
  })
})

/** An open preview of one division's practices, as the API answers it. */
const PREVIEW = {
  id: 'pre 1',
  status: 'open',
  options: [
    {
      games: [],
      practices: [{ key: 'p1', teamId: 'tea_1', fieldId: 'fld_1' }],
      shortfalls: []
    }
  ],
  divisions: [
    { id: 'div_2', timezone: 'America/New_York', participants: ['tea_1'] }
  ],
  teams: [
    { id: 'tea_1', name: 'Cubs' },
    { id: 'tea_9', name: 'Another run’s' }
  ],
  practiceFields: [
    { id: 'fld_1', name: 'North', venueName: 'Example Park', byVenue: false },
    { id: 'fld_2', name: 'Main field', venueName: 'Bayside Lot', byVenue: true }
  ]
}

/** What a practice preview answers of its practices, and their names. */
const RUN = {
  id: 'pre 1',
  practices: PREVIEW.options[0].practices,
  shortfalls: [],
  bookedOver: {},
  timezones: { div_2: 'America/New_York' },
  teamNames: { tea_1: 'Cubs' },
  fieldNames: { fld_1: 'Example Park/North', fld_2: 'Bayside Lot' }
}

describe('practiceRuns: the practices of a preview', function () {
  it('names a preview built without any', function () {
    expect(() =>
      practiceRunOf({
        ...PREVIEW,
        options: [{ games: [] }]
      } as unknown as SchedulePreview)
    ).throws('The preview pre 1 has no practices')
  })
})

describe('practiceRuns: a practice build', function () {
  /** The scheduler, whose build opens its preview a second after it goes on. */
  function scheduler(asks: boolean): {
    web: MeshSession
    tapped: string[]
    called: string[]
    saved: unknown[]
  } {
    const web = meshSession(fakeWeb('<div role="button">Build Schedule</div>'))
    const { document } = web.dom.window
    const tapped: string[] = []
    let opensAt = Infinity
    onTap(web, name => {
      tapped.push(name)
      if (asks && name === 'Build Schedule')
        document.body.innerHTML = '<div role="button">Work around them</div>'
      else opensAt = web.clock.now + 1000
    })
    const read = web.m.evalBrowserScript
    web.m.evalBrowserScript = async (step: { script: string }) => {
      if (web.clock.now >= opensAt)
        web.dom.reconfigure({
          url: 'https://stack.example.test/groups/league/lea_1/scheduler/previews/pre%201'
        })
      return await read(step)
    }
    const called: string[] = []
    const saved: unknown[] = []
    const answers: Record<string, unknown> = {
      '/api/v1/leagues/lea_1/schedule-setup': {
        divisionIds: ['div_1', 'div_2'],
        divisions: [
          { id: 'div_1', settings: { regularGames: 8 } },
          { id: 'div_2', settings: { regularGames: 0 } },
          { id: 'div_3', settings: { regularGames: 8 } }
        ]
      },
      '/api/v1/divisions/div_1/schedule-settings': {
        settings: { regularGames: 8, gameMinutes: 60 }
      },
      '/api/v1/schedule-previews/pre%201': PREVIEW
    }
    Object.assign(web.dom.window, {
      fetch: async (url: string, init: { method?: string; body?: string }) => {
        const method = init?.method ?? 'GET'
        called.push(`${method} ${url}`)
        if (method === 'PUT') saved.push(JSON.parse(String(init.body)))
        return {
          status: 200,
          text: async () => JSON.stringify(answers[url] ?? null)
        }
      }
    })
    return { web, tapped, called, saved }
  }

  it('plays no games in the chosen divisions, waits for the preview’s address, and answers its practices', async function () {
    const { web, tapped, called, saved } = scheduler(false)
    const visited: string[] = []
    expect(await buildPracticeRun(worldOn(web, visited))).deep.equals(RUN)
    expect(visited).deep.equals(['/groups/league/lea_1/scheduler'])
    expect(tapped).deep.equals(['Build Schedule'])
    expect(web.clock.now).equals(1000)
    expect(saved).deep.equals([{ regularGames: 0, gameMinutes: 60 }])
    expect(called).deep.equals([
      'GET /api/v1/leagues/lea_1/schedule-setup',
      'GET /api/v1/divisions/div_1/schedule-settings',
      'PUT /api/v1/divisions/div_1/schedule-settings',
      'GET /api/v1/schedule-previews/pre%201'
    ])
  })

  it('works around what is scheduled when it is asked', async function () {
    const { web, tapped } = scheduler(true)
    expect(await buildPracticeRun(worldOn(web))).deep.equals(RUN)
    expect(tapped).deep.equals(['Build Schedule', 'Work around them'])
  })
})

describe('practiceRuns: clearing the calendar', function () {
  const COUNTED: ClearCounts = {
    games: { cleared: 3, kept: 1 },
    practices: { deleted: 2 }
  }
  const APPLIED: ClearCounts = {
    games: { cleared: 2, kept: 2 },
    practices: { deleted: 2 }
  }
  const CHOICE: ClearSelection = {
    divisionIds: ['div_1'],
    from: '2027-03-08',
    until: '2027-04-03',
    games: true,
    practices: false
  }

  /** The clear sheet, its range calendar open on June 2027. */
  function clearSheet(boxes: Record<string, boolean>): {
    web: MeshSession
    taps: string[]
  } {
    const web = meshSession(
      here(
        fakeWeb(
          `<div role="button">Clear games and practices…</div>
          <div data-testid="schedule-clear-sheet">${Object.entries(boxes)
            .map(
              ([label, on]) =>
                `<div role="checkbox" aria-label="${label}" aria-checked="${on}"></div>`
            )
            .join('')}</div>
          <div aria-label="Clear date range"></div>
          <div aria-label="Previous month"></div>
          <div aria-label="Next month"></div>
          <div id="days"></div>
          <div role="button">Use this range</div>
          <div role="button">Review clearing</div>
          <div aria-label="Confirm clearing">Clear</div>`
        )
      )
    )
    const days = web.dom.window.document.getElementById('days')!
    let month = 6
    const draw = (): void => {
      days.innerHTML = ['01', '03', '08']
        .map(day => `<div aria-label="2027-0${month}-${day}"></div>`)
        .join('')
    }
    draw()
    const taps: string[] = []
    const net = fakeNetwork()
    const answer = (method: string, path: string, body: unknown): void => {
      net
        .send(method, `https://stack.example.test/api/v1/leagues/lea_1${path}`)
        .answer(200, JSON.stringify(body))
    }
    // An earlier clearing's answers, which are not this one's.
    answer('POST', '/schedule-clearings?dryRun=1', APPLIED)
    answer('POST', '/schedule-clearings', COUNTED)
    onTap(web, (name, node) => {
      taps.push(name)
      if (name === 'Review clearing') {
        answer('GET', '/schedule-clearings', null)
        answer('POST', '/schedule-setup', null)
        answer('POST', '/schedule-clearings?dryRun=1', COUNTED)
      }
      if (name === 'Confirm clearing')
        answer('POST', '/schedule-clearings', APPLIED)
      if (name === 'Previous month') month--
      if (name === 'Next month') month++
      draw()
      if (node.getAttribute('role') === 'checkbox')
        node.setAttribute(
          'aria-checked',
          String(node.getAttribute('aria-checked') !== 'true')
        )
    })
    Object.defineProperty(web, 'network', { value: net.network })
    return { web, taps }
  }

  it('sets only the boxes that differ, turns to each day’s month, and answers what was cleared', async function () {
    const { web, taps } = clearSheet({
      'Regular n1': true,
      'Playoffs n1': true,
      Games: false,
      Practices: false
    })
    const visited: string[] = []
    const reviewed: ClearCounts[] = []
    const cleared = await clearPracticeCalendar(
      worldOn(web, visited),
      CHOICE,
      async counts => {
        reviewed.push(counts)
        // Reviewed before it is confirmed.
        expect(taps.at(-1)).equals('Review clearing')
      }
    )
    expect(cleared).deep.equals(APPLIED)
    expect(reviewed).deep.equals([COUNTED])
    expect(visited).deep.equals(['/groups/league/lea_1/scheduler'])
    expect(taps).deep.equals([
      'Clear games and practices…',
      'Playoffs n1',
      'Games',
      'Clear date range',
      'Previous month',
      'Previous month',
      'Previous month',
      '2027-03-08',
      'Next month',
      '2027-04-03',
      'Use this range',
      'Review clearing',
      'Confirm clearing'
    ])
  })

  it('names a checkbox the sheet lacks', async function () {
    const { web } = clearSheet({ 'Regular n1': true, 'Playoffs n1': false })
    let error: unknown
    await clearPracticeCalendar(worldOn(web), CHOICE).catch(
      (thrown: unknown) => {
        error = thrown
      }
    )
    expect(String(error)).contains('checkbox Games')
  })
})

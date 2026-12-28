import { expect } from 'chai'
import { describe, it } from 'mocha'

import type {
  ClearCounts,
  ClearSelection
} from '../../../src/common/scheduleClearing'
import { BlockedError } from '../../core/result'
import type { HarnessContext } from '../../core/spec'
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
  openPracticeWorld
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
    // A mesh session's resize throws, so a call would fail this case.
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
  })

  it('passes on the browser’s refusal to observe the network', async function () {
    const refusal = new BlockedError('mason-gap:browser-network-log: none')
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

describe('practiceRuns: a practice build', function () {
  it('waits for the preview’s address, and answers the open preview', async function () {
    const web = meshSession(fakeWeb('<div role="button">Build practices</div>'))
    const tapped: string[] = []
    onTap(web, name => {
      tapped.push(name)
    })
    // The build takes a second to open its preview.
    const read = web.m.evalBrowserScript
    web.m.evalBrowserScript = async (step: { script: string }) => {
      if (web.clock.now >= 1000)
        web.dom.reconfigure({
          url: 'https://stack.example.test/groups/league/lea_1/scheduler/practice-previews/pre%201'
        })
      return await read(step)
    }
    const fetched: string[] = []
    Object.assign(web.dom.window, {
      fetch: async (url: string) => {
        fetched.push(url)
        return {
          status: 200,
          text: async () => '{"id":"pre 1","status":"open"}'
        }
      }
    })
    const visited: string[] = []
    expect(await buildPracticeRun(worldOn(web, visited))).deep.equals({
      id: 'pre 1',
      status: 'open'
    })
    expect(visited).deep.equals(['/groups/league/lea_1/scheduler'])
    expect(tapped).deep.equals(['Build practices'])
    expect(web.clock.now).equals(1000)
    expect(fetched).deep.equals(['/api/v1/practice-previews/pre 1'])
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
    onTap(web, (name, node) => {
      taps.push(name)
      if (name === 'Previous month') month--
      if (name === 'Next month') month++
      draw()
      if (node.getAttribute('role') === 'checkbox')
        node.setAttribute(
          'aria-checked',
          String(node.getAttribute('aria-checked') !== 'true')
        )
    })
    const response = (
      method: string,
      url: string,
      counts: unknown
    ): unknown => ({
      url: () => `https://stack.example.test/api/v1/leagues/lea_1${url}`,
      request: () => ({ method: () => method }),
      status: () => 200,
      json: async () => counts
    })
    const responses = [
      response('GET', '/schedule-clearings', null),
      response('POST', '/schedule-setup', null),
      response('POST', '/schedule-clearings', APPLIED),
      response('POST', '/schedule-clearings?dryRun=1', COUNTED)
    ]
    // All the page serves is the wait for a response: any other read throws.
    Object.defineProperty(web, 'page', {
      value: {
        waitForResponse: async (matches: (response: unknown) => boolean) => {
          const found = responses.find(matches)
          if (found === undefined) throw new Error('No response matched')
          return found
        }
      }
    })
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

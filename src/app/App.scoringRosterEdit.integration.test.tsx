import { mock } from 'node:test'

import { expect } from 'chai'
import { beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'

import { rosterEditFixture } from '../../e2e/fixtures/scoringRosterEditFixture'
import { TeamStationClient } from '../common/api'
import { forbidden, unavailable } from '../common/errors'
import { userIdOfGumbo } from '../common/userId'
import { confirmedChatAgeHooks } from '../test/chatAgeTesting'
import { endFades } from '../test/easedIn'
import { watchOverscroll } from '../test/overscrollStyle'
import { App } from './App'
import {
  currentRoute,
  scoringOriginHistory,
  showRoute
} from './navigation/useAddressBar'
import { ServerScoringSource } from './scoring/scoringSource'

const settle = async (): Promise<void> => {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 80))
  })
}
/**
 * The first control whose label starts with `label` that a person could press:
 * neither disabled, nor in what is hidden or on its way out.
 */
const pressable = (label: string): HTMLElement | undefined =>
  [
    ...document.querySelectorAll<HTMLElement>(
      '[role="button"], [role="tab"], [role="radio"], [role="checkbox"]'
    )
  ].find(
    node =>
      node.getAttribute('aria-label')?.startsWith(label) === true &&
      node.getAttribute('aria-disabled') !== 'true' &&
      node.closest('[aria-hidden="true"]') == null &&
      getComputedStyle(node).pointerEvents !== 'none'
  )
/** Presses `label` once a person could: until then a press does nothing. */
const press = async (label: string): Promise<void> => {
  await waitFor(() => pressable(label) != null, `"${label}" to press`)
  await act(async () => {
    const element = pressable(label)
    expect(element, label).not.equals(undefined)
    element!.click()
  })
  await settle()
}
/**
 * Waits for the roster sheet to be on show. Back from Settings it is still
 * hidden for a moment: drawn, but out of reach of a press.
 */
const rosterShown = async (): Promise<void> => {
  await waitFor(() => {
    const bar = document.querySelector('[data-testid="Roster footer bar"]')
    return bar != null && getComputedStyle(bar).pointerEvents !== 'none'
  })
}
/** Back in the roster sheet's footer, and the sheet's slide out. */
const closeRoster = async (): Promise<void> => {
  const back = (): HTMLElement | null =>
    document.querySelector<HTMLElement>('[data-testid="Roster back"]')
  await waitFor(() => back() != null)
  await rosterShown()
  await act(async () => {
    back()!.click()
  })
  await waitFor(() => back() == null)
}
/**
 * The page's words, those hidden or fading included: its text, and the labels
 * a screen reader speaks. `except` leaves out what is under one node.
 */
const wordsOnPage = (except?: Element | null): string => {
  let text = ''
  const walk = document.createTreeWalker(
    document.body,
    window.NodeFilter.SHOW_TEXT
  )
  while (walk.nextNode() != null)
    if (except?.contains(walk.currentNode) !== true)
      text += walk.currentNode.textContent ?? ''
  const labels = [...document.querySelectorAll('[aria-label]')]
    .filter(node => except?.contains(node) !== true)
    .map(node => node.getAttribute('aria-label'))
  return [text, ...labels].join('\n')
}
/** The lineup slot a batter's row stands in, as its drop target names it. */
const slotOf = (name: string): string | null =>
  document
    .querySelector(`[aria-label="Reorder ${name}"]`)
    ?.getAttribute('data-roster-target') ?? null
/**
 * Moves a batter down one place with the keyboard, and answers the slot it
 * then stands in: after the first pitch the lineup offers no removal, so this
 * is the draft's change.
 */
const moveDown = async (name: string): Promise<string | null> => {
  const row = (): HTMLElement | null =>
    document.querySelector<HTMLElement>(`[aria-label="Reorder ${name}"]`)
  const send = async (key: string): Promise<void> => {
    await act(async () => {
      // Found for each key: the lineup may be drawn again between two.
      row()!.dispatchEvent(
        new window.KeyboardEvent('keydown', { key, bubbles: true })
      )
    })
  }
  await waitFor(() => row() != null, `${name}'s row in the lineup`)
  const was = slotOf(name)
  await send('Enter')
  await waitFor(
    () =>
      row()?.getAttribute('aria-description')?.startsWith('Grabbed') === true,
    `${name}'s row to be grabbed`
  )
  await send('ArrowDown')
  await send('Enter')
  await waitFor(() => {
    const slot = slotOf(name)
    return slot != null && slot !== was
  }, `${name} to leave slot ${was}`)
  return slotOf(name)
}
const type = async (label: string, value: string): Promise<void> => {
  await waitFor(() => document.querySelector(`[aria-label="${label}"]`) != null)
  const input = document.querySelector<HTMLInputElement>(
    `[aria-label="${label}"]`
  )!
  expect(input, label).not.equals(null)
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      'value'
    )!.set!.call(input, value)
    input.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
  await settle()
}

/** The test that runs, and when it began: `waitFor` ends inside its time. */
let running: { test: Mocha.Runnable; startedAt: number } | undefined

/**
 * Waits until `check` holds, however long a loaded machine takes. It gives up
 * after 50 s, or 5 s before the running test's own timeout when that is
 * sooner, so a check that never holds fails in its own test, with time to
 * clean up. The timeout is read at each wait: a test that raises its own keeps
 * the longer time. The error says `what` was waited for and what the page
 * showed.
 */
const waitFor = async (
  check: () => boolean,
  what = check.toString()
): Promise<void> => {
  let deadline = performance.now() + 50_000
  const timeout = running?.test.timeout() ?? 0
  // No timeout is 0.
  if (running != null && timeout > 0)
    deadline = Math.min(deadline, running.startedAt + timeout - 5000)
  while (!check()) {
    if (performance.now() >= deadline)
      throw new Error(
        [
          `Waited in vain for ${what}`,
          `route ${JSON.stringify(currentRoute())}`,
          `text ${(document.body.textContent ?? '').slice(0, 1500)}`,
          `labels ${[...document.querySelectorAll('[aria-label]')]
            .map(node => node.getAttribute('aria-label'))
            .join(' | ')
            .slice(0, 1500)}`
        ].join('\n')
      )
    await settle()
  }
}
/**
 * The app on a game's scoring screen, with the game's page beneath it in the
 * history. `reload` stands in for the browser's Reload: the app is mounted
 * again on the same history entry, with none of its React state. Unlike a real
 * Reload it keeps what the modules hold, such as the address bar's `trail` and
 * `position`, so a Back that came to depend on those would still pass here.
 */
const withScoringApp = async (
  check: (
    fixture: Awaited<ReturnType<typeof rosterEditFixture>>,
    reload: () => Promise<void>
  ) => Promise<void>,
  prepare?: (
    fixture: Awaited<ReturnType<typeof rosterEditFixture>>
  ) => Promise<void>
): Promise<void> => {
  const fixture = await rosterEditFixture('http://127.0.0.1:1', 0)
  showRoute({ name: 'game', gameId: fixture.gameId }, true)
  showRoute({ name: 'scoreGame', gameId: fixture.gameId })
  const host = document.createElement('div')
  document.body.append(host)
  let root = createRoot(host)
  const start = async (): Promise<void> => {
    await act(async () => {
      root.render(<App apiBaseUrl={fixture.url + '/api/v1'} />)
    })
  }
  const reload = async (): Promise<void> => {
    await act(async () => {
      root.unmount()
    })
    root = createRoot(host)
    await start()
  }
  try {
    await prepare?.(fixture)
    await start()
    await waitFor(
      () => document.querySelector('[aria-label="Open scoring menu"]') != null
    )
    await check(fixture, reload)
  } finally {
    fixture.pauseSettings(false)
    fixture.pauseSettingsResponses(false)
    fixture.pauseRoleReads(false)
    fixture.pauseRosterReads(false)
    fixture.pauseWrites(false)
    await act(async () => {
      root.unmount()
    })
    host.remove()
    await fixture.close()
  }
}
const openEditor = async (): Promise<void> => {
  await press('Open scoring menu')
  await press('Set Team Rosters')
  await press('Roster')
  await waitFor(
    () =>
      document.querySelector('[aria-label="Loading team roster"]') == null &&
      document.querySelector('[aria-label^="Mookie Betts,"]') != null
  )
}

/**
 * Waits for the open editor's roster. The sheet reads the roles again behind
 * the rows it shows, and until that lands a row ignores a press.
 */
const rosterReady = async (): Promise<void> => {
  await waitFor(
    () =>
      document.body.textContent?.includes('Tap player to edit.') === true &&
      pressable('Mookie Betts,') != null,
    "the roster, with Mookie Betts's row to press"
  )
}
/** Opens Mookie Betts's page from the roster. */
const openMookie = async (): Promise<void> => {
  await rosterReady()
  await press('Mookie Betts,')
  await waitFor(() => currentRoute().name === 'player', "the player's page")
}
/** Back from a player's page to the roster it was opened from. */
const backToRoster = async (): Promise<void> => {
  await press('Back')
  await waitFor(() => currentRoute().name === 'scoreGame', 'the scoring screen')
  await rosterShown()
}

/** The history entry on show, by the index the app gave it. */
const historyIndex = (): unknown => window.history.state?.tsRouteIndex
const settingsShown = async (): Promise<void> => {
  await waitFor(
    () => document.body.textContent?.includes('JERSEY NUMBER') === true
  )
}
/** Runs `step`, then waits for the address to move. */
const moved = async (step: () => Promise<void>): Promise<void> => {
  const left = window.location.href
  await step()
  await waitFor(() => window.location.href !== left)
  await settle()
}
const browserBack = async (): Promise<void> => {
  await act(async () => {
    window.history.back()
  })
}

/**
 * Opens Mookie Betts's settings from the roster editor of a loaded machine:
 * the test has two minutes, and `settingsDrawn` gives up inside them.
 */
const SETTINGS_TEST_MS = 120_000
/** The two reads the settings wait on may take about 25 s each to give up. */
const SETTINGS_WAIT_MS = 55_000

type Fixture = Awaited<ReturnType<typeof rosterEditFixture>>

const tryAgain = (): HTMLElement | null =>
  document.querySelector('[role="button"][aria-label="Try again"]')
const cannotLoad = (): boolean =>
  document.body.textContent?.includes('Cannot load this player’s settings.') ===
  true

/**
 * Waits for the settings to draw after a press made at `pressedAt`, in a test
 * that ends at `endsAt`. When they do not, it says what the page shows: the
 * load proof sorts its failures by this line.
 */
const settingsDrawn = async (
  fixture: Fixture,
  pressedAt: number,
  endsAt: number
): Promise<void> => {
  const drawn = (): boolean =>
    document.body.textContent?.includes('JERSEY NUMBER') === true
  const until = Math.min(pressedAt + SETTINGS_WAIT_MS, endsAt - 5000)
  while (!drawn() && performance.now() < until) await settle()
  if (drawn()) return
  const tabs = [
    ...document.querySelectorAll('[aria-label="Player sections"] [role="tab"]')
  ]
  throw new Error(
    [
      `SETTINGS NOT DRAWN after ${((performance.now() - pressedAt) / 1000).toFixed(1)} s`,
      `route ${JSON.stringify(currentRoute())}`,
      `tab ${tabs.find(tab => tab.getAttribute('aria-selected') === 'true')?.textContent ?? 'none (Settings, or no page)'}`,
      `error ${cannotLoad()}`,
      `Try again ${tryAgain() != null}`,
      `trace ${fixture.trace
        .slice(-20)
        .map(line => line.slice(0, 160))
        .join(' | ')}`
    ].join('; ')
  )
}

/** The roster lists on the page: the one on show, and any still fading out. */
const rosterLists = (): Element[] => [
  ...document.querySelectorAll('[data-testid="Edit roster players"]')
]

/**
 * A player's row in the roster of `side`, once it takes a press. Both teams
 * have a Mookie Betts, and for a moment after a change of team the other
 * team's list is still on the page, fading out: until then there is none.
 */
const rowOn = (
  side: 'Away' | 'Home',
  name: string
): HTMLElement | undefined => {
  const [list, ...leaving] = rosterLists()
  const chosen = document
    .querySelector(`[aria-label="${side} Team"]`)
    ?.getAttribute('aria-selected')
  if (list == null || leaving.length > 0 || chosen !== 'true') return undefined
  return [
    ...list.querySelectorAll<HTMLElement>('[role="button"][aria-label]')
  ].find(
    node =>
      node.getAttribute('aria-label')!.startsWith(`${name},`) &&
      node.getAttribute('aria-disabled') !== 'true'
  )
}
const pressOn = async (side: 'Away' | 'Home', name: string): Promise<void> => {
  await waitFor(() => rowOn(side, name) != null)
  await act(async () => {
    rowOn(side, name)!.click()
  })
  await settle()
}

/**
 * Opens the rosters on `side` until `shown` holds, closing and opening them
 * again as a person would when a busy server refused a read: each opening
 * reads the roles and both rosters. When it never holds, it says what the
 * server answered.
 */
const openRostersUntil = async (
  fixture: Fixture,
  side: 'Away' | 'Home',
  shown: () => boolean
): Promise<void> => {
  const from = fixture.trace.length
  const deadline = performance.now() + 45_000
  for (;;) {
    await press('Open scoring menu')
    await press('Set Team Rosters')
    await press('Roster')
    await press(side)
    // Opened again too soon, it would drop reads that are only slow.
    const until = Math.min(performance.now() + 15_000, deadline)
    while (!shown() && performance.now() < until) await settle()
    if (shown()) return
    if (performance.now() >= deadline)
      throw new Error(
        `ROSTERS NOT SHOWN on ${side}; trace ${fixture.trace
          .slice(from)
          .map(line => line.slice(0, 160))
          .join(' | ')}`
      )
    await closeRoster()
  }
}

/** The server's own answer to a read, asked again while it is busy. */
const serverAnswer = async (
  fixture: Fixture,
  path: string
): Promise<string> => {
  const deadline = performance.now() + 20_000
  for (;;) {
    const response = await fetch(fixture.url + path)
    const answer = `${response.status} ${await response.text()}`
    if (response.status !== 503 || performance.now() > deadline) return answer
    await settle()
  }
}

type CountedRead = 'roster' | 'myRoles' | 'player'

/**
 * Counts one of the client's reads from `arm()` on, and has `fails` (given
 * the read's number, from 1) turn some into a busy server's 503, or into
 * the error given. The roster editor reads the roles, and then the rosters,
 * again behind the rows it shows: `arm()` lets those be answered first, or
 * they would be counted as the player's page's.
 */
const countReads = (
  method: CountedRead,
  fails: (count: number) => boolean = () => false,
  error: () => Error = () => unavailable('The server is busy; try again')
): { count: () => number; arm: () => Promise<void>; restore: () => void } => {
  const client = TeamStationClient.prototype as unknown as Record<
    CountedRead,
    (...args: unknown[]) => Promise<unknown>
  >
  const real = {
    roster: client.roster,
    myRoles: client.myRoles,
    player: client.player
  }
  let armed = false
  let count = 0
  let unanswered = 0
  for (const name of ['roster', 'myRoles', 'player'] as const)
    client[name] = async function (this: unknown, ...args) {
      if (name === method && armed && fails(++count)) throw error()
      unanswered++
      try {
        return await real[name].apply(this, args)
      } finally {
        unanswered--
      }
    }
  return {
    count: () => count,
    arm: async () => {
      await waitFor(() => unanswered === 0)
      armed = true
    },
    restore: () => {
      Object.assign(client, real)
    }
  }
}

/**
 * From `hold()` on, each wait before a read is asked again ends only when the
 * test says, and the date moves on by those waits alone: no slow answer uses
 * up the time the tries may take. Its jitter tells such a wait from every
 * other timer, which all run as they are: theirs are whole milliseconds, and
 * the server's connections need them.
 */
interface HeldWaits {
  hold: () => void
  /** Whether a read waits to be asked again. */
  held: () => boolean
  /** Ends the waits held, and has their reads asked again. */
  end: () => Promise<void>
  restore: () => void
}
const heldWaits = (): HeldWaits => {
  const realSet = globalThis.setTimeout
  const realClear = globalThis.clearTimeout
  const waits = new Map<unknown, { run: () => void; ms: number }>()
  return {
    hold: () => {
      mock.timers.enable({ apis: ['Date'], now: Date.now() })
      globalThis.setTimeout = ((
        run: () => void,
        ms = 0,
        ...args: unknown[]
      ) => {
        if (Number.isInteger(ms)) return realSet(run, ms, ...args)
        const timer = {}
        waits.set(timer, { run, ms })
        return timer
      }) as unknown as typeof setTimeout
      globalThis.clearTimeout = ((timer: ReturnType<typeof setTimeout>) => {
        if (!waits.delete(timer)) realClear(timer)
      }) as typeof clearTimeout
    },
    held: () => waits.size > 0,
    end: async () => {
      const due = [...waits.values()]
      waits.clear()
      await act(async () => {
        for (const { run, ms } of due) {
          mock.timers.tick(Math.ceil(ms))
          run()
        }
      })
    },
    restore: () => {
      globalThis.setTimeout = realSet
      globalThis.clearTimeout = realClear
      mock.timers.reset()
    }
  }
}

/**
 * Ends each wait between tries, until the page says the settings cannot load
 * and offers Try again.
 */
const triesRunOut = async (waits: HeldWaits): Promise<void> => {
  const gaveUp = (): boolean => cannotLoad() && tryAgain() != null
  for (let tries = 0; tries < 10; tries++) {
    await waitFor(() => gaveUp() || waits.held())
    if (gaveUp()) return
    await waits.end()
  }
  throw new Error('Still asking after ten tries')
}

describe('actual App scoring player Settings return', function () {
  this.timeout(60000)
  // The Shell reads the account's chat age on mount: confirmed here.
  confirmedChatAgeHooks()
  beforeEach(function () {
    running = { test: this.currentTest!, startedAt: performance.now() }
  })
  for (const role of ['scorekeeper', 'admin'] as const) {
    it(`defaults a home-only ${role} to the home roster and retains their chosen side after Settings`, async function () {
      await withScoringApp(
        async () => {
          await openEditor()
          expect(
            document
              .querySelector('[aria-label="Home Team"]')
              ?.getAttribute('aria-selected')
          ).equals('true')
          await press('Away Team')
          expect(
            document
              .querySelector('[aria-label="Away Team"]')
              ?.getAttribute('aria-selected')
          ).equals('true')
          await press('Home Team')
          await pressOn('Home', 'Mookie Betts')
          await waitFor(
            () => document.body.textContent?.includes('JERSEY NUMBER') === true
          )
          await press('Back')
          await waitFor(
            () => document.querySelector('[aria-label="Home Team"]') != null
          )
          expect(
            document
              .querySelector('[aria-label="Home Team"]')
              ?.getAttribute('aria-selected')
          ).equals('true')
        },
        async fixture => {
          await fixture.roles([role], 'team', ['home'])
        }
      )
    })
  }
  it('keeps server values when an older write finishes before a newer visit reply', async function () {
    await withScoringApp(async fixture => {
      await openEditor()
      await press('Mookie Betts,')
      await type('Jersey number', '14')
      fixture.pauseSettings(true)
      await press('Save')
      await waitFor(() =>
        fixture.trace.some(line => line.startsWith('Pending settings PUT'))
      )
      await press('Stats')
      await press('Player settings')
      fixture.pauseSettings(false, false)
      fixture.pauseSettingsResponses(true)
      await type('Jersey number', '15')
      await press('Save')
      await waitFor(() =>
        fixture.trace.some(line => line.startsWith('Captured settings PUT'))
      )
      // B has committed, but only A's later write may respond yet.
      fixture.pauseSettingsResponses(false, false)
      fixture.pauseSettings(false)
      await waitFor(() =>
        fixture.trace.some(
          line =>
            line.includes('"jersey":"14"') &&
            line.includes('PUT') &&
            line.includes('-> 200')
        )
      )
      await press('Back')
      await waitFor(
        () =>
          document.querySelector('[aria-label="Loading team roster"]') ==
            null &&
          document.querySelector('[aria-label^="Mookie Betts, jersey 14"]') !=
            null
      )
      fixture.pauseSettingsResponses(false)
      await waitFor(
        () =>
          fixture.trace.filter(
            line =>
              line.includes('PUT') &&
              line.includes('"jersey":"15"') &&
              line.includes('-> 200')
          ).length === 1
      )
      await waitFor(
        () =>
          document.querySelector('[aria-label="Loading team roster"]') ==
            null &&
          document.querySelector('[aria-label^="Mookie Betts, jersey 14"]') !=
            null
      )
      const server = new TeamStationClient({
        baseUrl: fixture.backendUrl + '/api/v1'
      })
      expect(
        (await server.roster('away')).find(
          row => row.userId === userIdOfGumbo(100)
        )?.jersey
      ).equals('14')
      expect(
        document.querySelector('[aria-label^="Mookie Betts, jersey 15"]')
      ).equals(null)
    })
  })
  it('keeps a complete lineup when private roster access is revoked during initial loading', async function () {
    // eslint-disable-next-line @typescript-eslint/unbound-method -- Restored below and called with the live client.
    const roster = TeamStationClient.prototype.roster
    try {
      await withScoringApp(
        async () => {
          await press('Open scoring menu')
          await press('Set Team Rosters')
          await press('Lineup')
          await waitFor(
            () =>
              document.querySelector('[aria-label="Remove Mookie B"]') != null
          )
          expect(
            document.querySelector('[aria-label="Remove Mookie B"]')
          ).not.equals(null)
          await press('Roster')
          await waitFor(() => {
            const line = document.querySelector(
              '[aria-label="Loading team roster"]'
            )
            endFades(line)
            return line == null
          })
          expect(document.body.textContent).not.includes('Mookie Betts')
          expect(document.body.textContent).includes(
            'Player settings are unavailable for this team.'
          )
        },
        async fixture => {
          let revoked = false
          TeamStationClient.prototype.roster = async function (
            teamId,
            options
          ) {
            if (
              !revoked &&
              teamId === 'away' &&
              options?.includeFullNames === true
            ) {
              revoked = true
              await fixture.roles(['songkeeper'])
            }
            return await roster.call(this, teamId, options)
          }
        }
      )
    } finally {
      TeamStationClient.prototype.roster = roster
    }
  })
  it('leaves for Home at once with scoring writes still out, and asks nothing', async function () {
    await withScoringApp(async fixture => {
      fixture.pauseWrites(true)
      await press('Ball')
      await openEditor()
      await press('Roster')
      await press('Mookie Betts,')
      await waitFor(
        () => document.body.textContent?.includes('JERSEY NUMBER') === true
      )
      // The queue holds the pitch and sends it once the screen has closed.
      await press('Home')
      await press('Home')
      await waitFor(() => currentRoute().name === 'home')
      expect(document.querySelector('[aria-label="Discard and Exit"]')).equals(
        null
      )
      fixture.pauseWrites(false)
      await settle()
    })
  })
  const openNotifications = async (): Promise<void> => {
    await waitFor(
      () => document.querySelector('[aria-label^="Account, "]') != null
    )
    await act(async () => {
      document.querySelector<HTMLElement>('[aria-label^="Account, "]')!.click()
    })
    await waitFor(
      () => document.querySelector('[aria-label="Notifications"]') != null
    )
    await press('Notifications')
  }

  it('opens Notifications at once while scoring writes are pending', async function () {
    await withScoringApp(async fixture => {
      fixture.pauseWrites(true)
      await press('Ball')
      await openEditor()
      await press('Mookie Betts,')
      await openNotifications()
      await waitFor(() => currentRoute().name === 'notifications')
      expect(document.querySelector('[aria-label="Discard and Exit"]')).equals(
        null
      )
      await press('Back')
      await waitFor(() => currentRoute().name === 'home')
      expect(document.querySelector('[aria-label="Open scoring menu"]')).equals(
        null
      )
      fixture.pauseWrites(false)
      await settle()
    })
  })
  it('ignores a prior scorer lifetime reply after reopening the same game', async function () {
    await withScoringApp(async fixture => {
      await openEditor()
      await press('Mookie Betts,')
      await type('Jersey number', '14')
      fixture.pauseSettingsResponses(true)
      await press('Save')
      await waitFor(() =>
        fixture.trace.some(line => line.startsWith('Captured settings PUT'))
      )
      await press('Stats')
      await press('Player settings')
      fixture.pauseSettingsResponses(false, false)
      await type('Jersey number', '15')
      await press('Save')
      await waitFor(() =>
        fixture.trace.some(
          line =>
            line.includes('"jersey":"15"') &&
            line.includes('PUT') &&
            line.includes('-> 200')
        )
      )
      await press('Back')
      await waitFor(
        () =>
          document.querySelector('[aria-label="Loading team roster"]') == null
      )
      await closeRoster()
      await press('Open scoring menu')
      await press('Exit Current Game')
      await waitFor(() => currentRoute().name === 'game')
      await press('Score')
      await press('Full game scoring')
      await waitFor(
        () => document.querySelector('[aria-label="Open scoring menu"]') != null
      )
      await openEditor()
      await press('Mookie Betts,')
      await press('Back')
      await waitFor(
        () =>
          document.querySelector('[aria-label="Loading team roster"]') == null
      )
      fixture.pauseSettingsResponses(false)
      await settle()
      await settle()
      expect(
        document.querySelector('[aria-label^="Mookie Betts, jersey 15"]')
      ).not.equals(null)
      expect(
        document.querySelector('[aria-label^="Mookie Betts, jersey 14"]')
      ).equals(null)
    })
  })
  it('rechecks shell permissions before opening Settings after a roster role is granted', async function () {
    await withScoringApp(
      async fixture => {
        await openEditor()
        await fixture.roles(['scorekeeper'])
        await closeRoster()
        await openEditor()
        await press('Home')
        // The sheet reads the roles again behind the rosters it shows, with
        // no loading view: the home row turns editable once that read lands.
        // Role reads are held only after it, or the hold catches it.
        await waitFor(
          () =>
            document.querySelector('[aria-label="Loading team roster"]') ==
              null && rowOn('Home', 'Mookie Betts') != null
        )
        fixture.pauseRoleReads(true)
        await pressOn('Home', 'Mookie Betts')
        expect(currentRoute()).includes({
          name: 'player',
          userId: userIdOfGumbo(200),
          onTeam: 'home',
          tab: 'settings'
        })
        expect(document.body.textContent).not.includes('JERSEY NUMBER')
        fixture.pauseRoleReads(false)
        await waitFor(
          () => document.body.textContent?.includes('JERSEY NUMBER') === true
        )
        expect(document.body.textContent).includes('Mookie Betts')
        expect(currentRoute()).includes({ tab: 'settings', onTeam: 'home' })
      },
      async fixture => {
        await fixture.roles(['scorekeeper'], 'team', ['away'])
      }
    )
  })
  it('keeps own-team editing when the opponent roster is read without private names', async function () {
    this.timeout(SETTINGS_TEST_MS)
    const endsAt = performance.now() + SETTINGS_TEST_MS
    await withScoringApp(async fixture => {
      // While the scorer manages both teams the opponent's full names are on
      // the page, so there is something to take away.
      await openRostersUntil(fixture, 'Home', () => {
        const [list, ...leaving] = rosterLists()
        return (
          leaving.length === 0 &&
          list?.textContent?.includes('Bryce Harper') === true &&
          list.querySelector('[aria-label^="Mookie Betts,"]') != null
        )
      })
      await closeRoster()
      await fixture.roles(['scorekeeper'], 'team', ['away'])
      const from = fixture.trace.length
      // The sheet reads the roles, and then the rosters by them, behind the
      // rosters it shows, with no loading view. Full names are asked for only
      // once the roles are known, so that read of the scorer's own team,
      // whatever its answer, after roles with none at home, says they have
      // landed.
      const rolesLanded = (): boolean => {
        const since = fixture.trace.slice(from)
        const roles = since.findIndex(
          line =>
            line.startsWith('GET /api/v1/me/roles -> 200 ') &&
            !line.includes('"home":')
        )
        return (
          roles >= 0 &&
          since
            .slice(roles)
            .some(line =>
              line.startsWith(
                'GET /api/v1/teams/away/roster?includeFullNames=true -> '
              )
            )
        )
      }
      await openRostersUntil(
        fixture,
        'Away',
        () =>
          rolesLanded() &&
          rosterLists().length === 1 &&
          document.querySelector(
            '[aria-label^="Mookie Betts,"]:not([aria-disabled="true"])'
          ) != null
      )
      // The scorer's own team has a Bryce Harper too, and its list fades out
      // once Home is pressed: that list alone may still hold the name, and only
      // until it has gone. The opponent's name is nowhere else, hidden or not,
      // at any look.
      const [own] = rosterLists()
      expect(own.textContent).includes('Bryce Harper')
      await press('Home')
      await waitFor(() => {
        expect(wordsOnPage(own)).not.includes('Bryce Harper')
        const words = wordsOnPage()
        return (
          !words.includes('Bryce Harper') &&
          words.includes('Bryce H') &&
          words.includes('Player settings are unavailable for this team.')
        )
      })
      // Anybody signed in reads another team's roster, short names only. The
      // server is asked itself, now that the role is gone.
      const plain = await serverAnswer(fixture, '/api/v1/teams/home/roster')
      expect(plain).matches(/^200 /)
      expect(plain).includes('Bryce H')
      expect(plain).not.includes('Harper')
      const full = await serverAnswer(
        fixture,
        '/api/v1/teams/home/roster?includeFullNames=true'
      )
      expect(full).matches(/^404 /)
      expect(full).not.includes('Harper')
      expect(wordsOnPage()).not.includes('Bryce Harper')
      await press('Away')
      await rosterReady()
      const pressedAt = performance.now()
      await press('Mookie Betts,')
      await settingsDrawn(fixture, pressedAt, endsAt)
    })
  })
  it('returns browser Back across player tabs to the roster and Forward reopens the last tab', async function () {
    await withScoringApp(async () => {
      await openEditor()
      await press('Mookie Betts,')
      await press('Stats')
      await act(async () => {
        window.history.back()
      })
      await waitFor(() => currentRoute().name === 'scoreGame')
      await waitFor(
        () =>
          document.querySelector('[aria-label="Loading team roster"]') == null
      )
      expect(document.body.textContent).includes('Tap player to edit.')
      await act(async () => {
        window.history.forward()
      })
      await waitFor(() => currentRoute().name === 'player')
      expect(currentRoute()).includes({
        userId: userIdOfGumbo(100),
        onTeam: 'away',
        tab: 'stats'
      })
    })
  })
  it('returns to the scoring screen from player Settings that were reloaded', async function () {
    await withScoringApp(async (fixture, reload) => {
      await openEditor()
      const scoring = historyIndex()
      await press('Mookie Betts,')
      await settingsShown()
      await reload()
      await settingsShown()
      await moved(async () => {
        await press('Back')
      })
      expect(currentRoute()).deep.equals({
        name: 'scoreGame',
        gameId: fixture.gameId
      })
      expect(historyIndex()).equals(scoring)
      await waitFor(
        () => document.querySelector('[aria-label="Open scoring menu"]') != null
      )
      // The editor went with the page that was reloaded.
      expect(document.body.textContent).not.includes('Tap player to edit.')
    })
  })
  for (const [whose, back] of [
    [
      "the page's",
      async () => {
        await press('Back')
      }
    ],
    ["the browser's", browserBack]
  ] as const)
    it(`returns to the scoring screen by ${whose} Back after a reload and a change of tab`, async function () {
      await withScoringApp(async (fixture, reload) => {
        await openEditor()
        const scoring = historyIndex()
        await press('Mookie Betts,')
        await settingsShown()
        await reload()
        await settingsShown()
        const player = historyIndex()
        await press('Stats')
        const stats = historyIndex()
        await moved(back)
        expect(currentRoute()).deep.equals({
          name: 'scoreGame',
          gameId: fixture.gameId
        })
        expect(historyIndex()).equals(scoring)
        expect(stats, 'the tab adds no entry').equals(player)
        await waitFor(
          () =>
            document.querySelector('[aria-label="Open scoring menu"]') != null
        )
      })
    })
  it('adds an entry for a tab, and goes Back to Home, from a player opened by a link', async function () {
    await withScoringApp(async (_fixture, reload) => {
      showRoute({
        name: 'player',
        userId: userIdOfGumbo(100),
        onTeam: 'away',
        tab: 'settings'
      })
      const linked = scoringOriginHistory()
      await reload()
      await settingsShown()
      await press('Stats')
      expect(historyIndex()).equals(linked + 1)
      await moved(async () => {
        await press('Back')
      })
      expect(currentRoute()).deep.equals({ name: 'home' })
    })
  })
  it('L1 opens a player’s settings from the roster editor', async function () {
    this.timeout(SETTINGS_TEST_MS)
    const endsAt = performance.now() + SETTINGS_TEST_MS
    await withScoringApp(async fixture => {
      await openEditor()
      await rosterReady()
      const pressedAt = performance.now()
      await press('Mookie Betts,')
      await settingsDrawn(fixture, pressedAt, endsAt)
    })
  })
  for (const [id, whose, failing] of [
    ['F1', 'the form’s roster read', 1],
    ['F6', 'the header’s private-name read', 2]
  ] as const) {
    it(`${id} draws the settings when ${whose} fails once`, async function () {
      this.timeout(SETTINGS_TEST_MS)
      const endsAt = performance.now() + SETTINGS_TEST_MS
      const reads = countReads('roster', count => count === failing)
      try {
        await withScoringApp(async fixture => {
          await openEditor()
          await rosterReady()
          await reads.arm()
          const pressedAt = performance.now()
          await press('Mookie Betts,')
          await settingsDrawn(fixture, pressedAt, endsAt)
          expect(reads.count()).greaterThanOrEqual(failing)
        })
      } finally {
        reads.restore()
      }
    })
  }
  it('F2 says the settings cannot load once the roster read keeps failing, and Try again asks afresh', async function () {
    this.timeout(SETTINGS_TEST_MS)
    const endsAt = performance.now() + SETTINGS_TEST_MS
    const reads = countReads('roster')
    const waits = heldWaits()
    try {
      await withScoringApp(async fixture => {
        await openEditor()
        await rosterReady()
        await reads.arm()
        fixture.rosterFailure(true)
        waits.hold()
        await press('Mookie Betts,')
        await triesRunOut(waits)
        // Four from the form, and the header's one for the private name.
        await waitFor(() => reads.count() >= 5)
        expect(reads.count()).equals(5)
        expect(waits.held()).equals(false)
        await act(async () => {
          await new Promise(resolve => setTimeout(resolve, 6000))
        })
        expect(reads.count()).equals(5)
        expect(currentRoute()).includes({ name: 'player', tab: 'settings' })

        await press('Try again')
        await waitFor(() => reads.count() > 5 && !cannotLoad())
        await triesRunOut(waits)
        expect(reads.count()).equals(9)

        fixture.rosterFailure(false)
        const pressedAt = performance.now()
        await press('Try again')
        await settingsDrawn(fixture, pressedAt, endsAt)
        expect(reads.count()).equals(10)
      })
    } finally {
      waits.restore()
      reads.restore()
    }
  })
  it('F3 draws the settings when the role read fails once', async function () {
    this.timeout(SETTINGS_TEST_MS)
    const endsAt = performance.now() + SETTINGS_TEST_MS
    const reads = countReads('myRoles', count => count === 1)
    try {
      await withScoringApp(async fixture => {
        await openEditor()
        await rosterReady()
        await reads.arm()
        const pressedAt = performance.now()
        await press('Mookie Betts,')
        await settingsDrawn(fixture, pressedAt, endsAt)
        expect(reads.count()).equals(2)
        expect(currentRoute()).includes({ name: 'player', tab: 'settings' })
      })
    } finally {
      reads.restore()
    }
  })
  it('F4 stays on Settings and says they cannot load once the role read keeps failing, and Try again asks afresh', async function () {
    this.timeout(SETTINGS_TEST_MS)
    const endsAt = performance.now() + SETTINGS_TEST_MS
    let failing = true
    const reads = countReads('myRoles', () => failing)
    const waits = heldWaits()
    try {
      await withScoringApp(async fixture => {
        await openEditor()
        await rosterReady()
        await reads.arm()
        waits.hold()
        await press('Mookie Betts,')
        await triesRunOut(waits)
        expect(reads.count()).equals(4)
        expect(waits.held()).equals(false)
        await act(async () => {
          await new Promise(resolve => setTimeout(resolve, 6000))
        })
        expect(reads.count()).equals(4)
        expect(currentRoute()).includes({ name: 'player', tab: 'settings' })

        await press('Try again')
        await waitFor(() => reads.count() > 4 && !cannotLoad())
        await triesRunOut(waits)
        expect(reads.count()).equals(8)

        failing = false
        const pressedAt = performance.now()
        await press('Try again')
        await settingsDrawn(fixture, pressedAt, endsAt)
        expect(reads.count()).equals(9)
        expect(currentRoute()).includes({ name: 'player', tab: 'settings' })
      })
    } finally {
      waits.restore()
      reads.restore()
    }
  })
  it('F5 goes to Videos when the role read is refused, and asks no more', async function () {
    this.timeout(SETTINGS_TEST_MS)
    const reads = countReads('myRoles', () => true, forbidden)
    try {
      await withScoringApp(async () => {
        await openEditor()
        await rosterReady()
        await reads.arm()
        await press('Mookie Betts,')
        await waitFor(
          () => document.querySelector('[aria-label="Filter videos"]') != null
        )
        expect(currentRoute()).includes({ name: 'player' })
        expect(currentRoute()).not.includes({ tab: 'settings' })
        // Longer than the first wait of a read that is asked again.
        await act(async () => {
          await new Promise(resolve => setTimeout(resolve, 1500))
        })
        expect(reads.count()).equals(1)
        expect(cannotLoad()).equals(false)
      })
    } finally {
      reads.restore()
    }
  })
  it('F7 says over the page, in the shell’s notice, that the player could not be read', async function () {
    this.timeout(SETTINGS_TEST_MS)
    const endsAt = performance.now() + SETTINGS_TEST_MS
    const reads = countReads('player', () => true)
    try {
      await withScoringApp(async fixture => {
        await openEditor()
        await rosterReady()
        await reads.arm()
        const pressedAt = performance.now()
        await press('Mookie Betts,')
        const toasts = (): Array<string | null> =>
          [...document.querySelectorAll('[data-testid="notice-toast"]')].map(
            toast => toast.textContent
          )
        await waitFor(() => toasts().length > 0)
        expect(toasts()).deep.equals(['The server is busy; try again'])
        const page = document.querySelector('[data-testid="playerTabContent"]')!
        expect(page.querySelector('[data-testid="notice-toast"]')).equals(null)
        await settingsDrawn(fixture, pressedAt, endsAt)
        expect(cannotLoad()).equals(false)
      })
    } finally {
      reads.restore()
    }
  })
  it('returns to the roster from each of two visits', async function () {
    await withScoringApp(async () => {
      await openEditor()
      const scoring = historyIndex()
      for (let visit = 0; visit < 2; visit++) {
        await press('Mookie Betts,')
        await settingsShown()
        await moved(async () => {
          await press('Back')
        })
        expect(historyIndex()).equals(scoring)
        await rosterReady()
      }
    })
  })
  it('returns to the roster when Back is pressed again while the first is landing', async function () {
    await withScoringApp(async fixture => {
      await openEditor()
      const scoring = historyIndex()
      await press('Mookie Betts,')
      await settingsShown()
      const back = document.querySelector<HTMLElement>('[aria-label="Back"]')!
      expect(back).not.equals(null)
      await moved(async () => {
        await act(async () => {
          back.click()
          // A turn later the first step has its target but has not moved yet.
          window.setTimeout(() => {
            back.click()
          }, 0)
        })
      })
      await settle()
      expect(currentRoute()).deep.equals({
        name: 'scoreGame',
        gameId: fixture.gameId
      })
      expect(historyIndex()).equals(scoring)
      expect(document.body.textContent).includes('Tap player to edit.')
    })
  })
  it('holds a pull down while the visit shows its player, and nowhere after', async function () {
    const overscroll = watchOverscroll()
    try {
      await withScoringApp(async () => {
        await openEditor()
        // The scoring screen's own surface stops both axes.
        expect(overscroll.axes()).deep.equals({ x: 'none', y: 'none' })
        await press('Mookie Betts,')
        await settingsShown()
        expect(overscroll.axes()).deep.equals({ x: '', y: 'none' })
        await press('Stats')
        expect(overscroll.axes(), 'on another tab').deep.equals({
          x: '',
          y: 'none'
        })
        await moved(async () => {
          await press('Back')
        })
        expect(overscroll.axes()).deep.equals({ x: 'none', y: 'none' })
        await rosterReady()
        await press('Mookie Betts,')
        await settingsShown()
        expect(overscroll.axes()).deep.equals({ x: '', y: 'none' })
        await press('Home')
        await press('Home')
        await waitFor(() => currentRoute().name === 'home')
        expect(overscroll.axes(), 'on Your Home').deep.equals({ x: '', y: '' })
      })
      expect(overscroll.axes()).deep.equals({ x: '', y: '' })
    } finally {
      overscroll.restore()
    }
  })
  it('leaves the pull alone on a player that was reloaded or opened by a link', async function () {
    const overscroll = watchOverscroll()
    try {
      await withScoringApp(async (_fixture, reload) => {
        await openEditor()
        await press('Mookie Betts,')
        await settingsShown()
        expect(overscroll.axes().y).equals('none')
        await reload()
        await settingsShown()
        expect(overscroll.axes(), 'reloaded').deep.equals({ x: '', y: '' })
        showRoute({
          name: 'player',
          userId: userIdOfGumbo(200),
          onTeam: 'home',
          tab: 'settings'
        })
        await reload()
        await settingsShown()
        expect(overscroll.axes(), 'linked').deep.equals({ x: '', y: '' })
      })
    } finally {
      overscroll.restore()
    }
  })
  it('restores a scrolled web roster after visiting player Settings', async function () {
    await withScoringApp(async () => {
      await openEditor()
      const list = document.querySelector<HTMLElement>(
        '[data-testid="Edit roster players"]'
      )!
      expect(list).not.equals(null)
      await act(async () => {
        list.scrollTop = 211
        list.dispatchEvent(new window.Event('scroll'))
        await new Promise(resolve => setTimeout(resolve, 150))
      })
      await press('Mookie Betts,')
      await waitFor(
        () => document.body.textContent?.includes('JERSEY NUMBER') === true
      )
      await press('Back')
      await waitFor(
        () =>
          document.querySelector('[aria-label="Loading team roster"]') == null
      )
      const returned = document.querySelector<HTMLElement>(
        '[data-testid="Edit roster players"]'
      )!
      expect(returned.scrollTop).equals(211)
    })
  })
  it('hides cached full names throughout a pending return permission recheck', async function () {
    await withScoringApp(async fixture => {
      await openEditor()
      await press('Mookie Betts,')
      await waitFor(
        () => document.body.textContent?.includes('JERSEY NUMBER') === true
      )
      await fixture.roles([])
      fixture.pauseRoleReads(true)
      await press('Back')
      await waitFor(() => fixture.trace.includes('Captured roles GET'))
      expect(document.body.textContent).not.includes('Mookie Betts')
      expect(document.querySelector('[aria-label^="Mookie B,"]')).not.equals(
        null
      )
      fixture.pauseRoleReads(false)
      await waitFor(
        () =>
          document.body.textContent?.includes(
            'Player settings are unavailable for this team.'
          ) === true
      )
      expect(document.body.textContent).not.includes('Mookie Betts')
    })
  })
  it('draws the lineup by public labels throughout a pending return permission recheck', async function () {
    await withScoringApp(async fixture => {
      await openEditor()
      await press('Lineup')
      // The scorekeeper reads the game's players in full as it opens.
      await waitFor(
        () =>
          document.querySelector('[aria-label="Remove Aaron Judge"]') != null
      )
      await press('Roster')
      await press('Mookie Betts,')
      await waitFor(
        () => document.body.textContent?.includes('JERSEY NUMBER') === true
      )
      await fixture.roles([])
      fixture.pauseRoleReads(true)
      await press('Back')
      await waitFor(() => fixture.trace.includes('Captured roles GET'))
      await rosterShown()
      await press('Lineup')
      expect(document.body.textContent)
        .not.includes('Aaron Judge')
        .and.not.includes('Mookie Betts')
      expect(
        document.querySelector('[aria-label="Remove Aaron J"]')
      ).not.equals(null)
      fixture.pauseRoleReads(false)
      await waitFor(
        () =>
          document.querySelector('[aria-label="Loading team roster"]') == null
      )
      // The rights the game was opened with are gone: still public.
      expect(document.body.textContent).not.includes('Aaron Judge')
    })
  })
  for (const [back, delayedCommit] of [
    [true, false],
    [false, false],
    [false, true]
  ] as const)
    it(
      delayedCommit
        ? 'reconciles server values when an older Settings request commits after the newer save'
        : `keeps the newer save when an older Settings reply arrives after ${back ? 'a repeated visit' : 'switching player tabs'}`,
      async function () {
        await withScoringApp(async fixture => {
          await openEditor()
          await press('Mookie Betts,')
          await type('Jersey number', '14')
          const pauseSave = delayedCommit
            ? fixture.pauseSettings
            : fixture.pauseSettingsResponses
          pauseSave(true)
          await press('Save')
          await waitFor(() =>
            fixture.trace.some(line =>
              line.startsWith(
                delayedCommit ? 'Pending settings PUT' : 'Captured settings PUT'
              )
            )
          )
          if (back) {
            await press('Back')
            await waitFor(
              () =>
                document.querySelector('[aria-label="Loading team roster"]') ==
                  null &&
                document.querySelector(
                  '[aria-label^="Mookie Betts, jersey 14"]'
                ) != null
            )
            await rosterShown()
          } else {
            await press('Stats')
            await press('Player settings')
          }
          pauseSave(false, false)
          if (back) await press('Mookie Betts,')
          await type('Jersey number', '15')
          await press('Save')
          await waitFor(() =>
            fixture.trace.some(
              line =>
                line.includes(
                  'PUT /api/v1/teams/away/players/usr_111111111111111111112j/settings'
                ) &&
                line.includes('"jersey":"15"') &&
                line.includes('-> 200')
            )
          )
          await press('Back')
          await waitFor(
            () =>
              document.querySelector(
                '[aria-label^="Mookie Betts, jersey 15,"]'
              ) != null
          )
          pauseSave(false)
          const expected = delayedCommit ? '14,' : '15,'
          await waitFor(
            () =>
              document.querySelector('[aria-label="Loading team roster"]') ==
                null &&
              document.querySelector(
                `[aria-label^="Mookie Betts, jersey ${expected}"]`
              ) != null
          )
          expect(
            document.querySelector(
              `[aria-label^="Mookie Betts, jersey ${expected}"]`
            )
          ).not.equals(null)
          if (!delayedCommit)
            expect(
              document.querySelector('[aria-label^="Mookie Betts, jersey 14"]')
            ).equals(null)
        })
      }
    )
  it('goes Back from scoring at once with writes still out', async function () {
    await withScoringApp(async fixture => {
      fixture.pauseWrites(true)
      await press('Ball')
      await openEditor()
      await act(async () => {
        window.history.back()
      })
      await waitFor(() => currentRoute().name === 'scoreOptions')
      expect(currentRoute()).includes({
        name: 'scoreOptions',
        gameId: fixture.gameId
      })
      expect(document.querySelector('[aria-label="Discard and Exit"]')).equals(
        null
      )
      fixture.pauseWrites(false)
      await settle()
    })
  })
  it('keeps names hidden when Save finishes during a revoked-role recheck', async function () {
    const fixture = await rosterEditFixture('http://127.0.0.1:1', 0)
    showRoute({ name: 'scoreGame', gameId: fixture.gameId }, true)
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    try {
      await act(async () => {
        root.render(<App apiBaseUrl={fixture.url + '/api/v1'} />)
      })
      // However long a loaded machine takes.
      await waitFor(
        () => document.querySelector('[aria-label="Open scoring menu"]') != null
      )
      await press('Open scoring menu')
      await press('Set Team Rosters')
      await press('Roster')
      await press('Mookie Betts,')
      await type('Jersey number', '16')
      fixture.pauseSettingsResponses(true)
      await press('Save')
      // However long a loaded machine takes.
      await waitFor(() =>
        fixture.trace.some(line => line.startsWith('Captured settings PUT'))
      )
      expect(
        fixture.trace.some(line => line.startsWith('Captured settings PUT'))
      ).equals(true)
      await fixture.roles([])
      fixture.pauseRoleReads(true)
      await press('Back')
      // However long a loaded machine takes.
      await waitFor(() => fixture.trace.includes('Captured roles GET'))
      expect(fixture.trace.includes('Captured roles GET')).equals(true)
      fixture.pauseSettingsResponses(false)
      await waitFor(() =>
        fixture.trace.some(
          line =>
            line.includes('PUT') &&
            line.includes('"jersey":"16"') &&
            line.includes('-> 200')
        )
      )
      expect(document.body.textContent).not.includes('Mookie Betts')
      expect(document.querySelector('[aria-label^="Mookie B,"]')).not.equals(
        null
      )
      fixture.pauseRoleReads(false)
      await waitFor(
        () =>
          document.querySelector('[aria-label="Loading team roster"]') == null
      )
      expect(document.body.textContent).not.includes('Mookie Betts')
      expect(document.querySelector('[aria-label^="Mookie B,"]')).not.equals(
        null
      )
      expect(document.body.textContent).includes(
        'Player settings are unavailable for this team.'
      )
    } finally {
      fixture.pauseSettingsResponses(false)
      fixture.pauseRoleReads(false)
      await act(async () => {
        root.unmount()
      })
      host.remove()
      await fixture.close()
    }
  })

  it('accepts a late Save after Back, rejects an older roster read, recovers refresh failures and clears revoked names', async function () {
    const failed = 'Unable to refresh the roster.'
    const saved = (): boolean =>
      document.querySelector('[aria-label^="Mookie Betts, jersey 15"]') != null
    await withScoringApp(async fixture => {
      const traced = (start: string, from = 0): string[] =>
        fixture.trace.slice(from).filter(line => line.startsWith(start))
      await openEditor()
      await openMookie()
      await type('Jersey number', '15')
      fixture.pauseSettings(true)
      await press('Save')
      await waitFor(
        () => traced('Pending settings PUT').length > 0,
        'the save to be held'
      )
      fixture.pauseRosterReads(true)
      await press('Back')
      // Both teams', or the later one would be let through below.
      await waitFor(
        () =>
          ['away', 'home'].every(
            side =>
              traced(`Captured roster GET /api/v1/teams/${side}/`).length > 0
          ),
        'both roster reads to be held'
      )
      // Keep the captured stale reads held while permitting fresh ones.
      fixture.pauseRosterReads(false, false)
      fixture.pauseSettings(false)
      await waitFor(saved, 'jersey 15 on the roster')
      const answered = traced('GET /api/v1/teams/').length
      const held = traced('Captured roster GET').length
      fixture.pauseRosterReads(false)
      await waitFor(
        () => traced('GET /api/v1/teams/').length >= answered + held,
        'the held roster reads to be answered'
      )
      await settle()
      await settle()
      expect(saved(), 'after the older reads').equals(true)

      await openMookie()
      await settingsShown()
      fixture.rosterFailure(true)
      await backToRoster()
      await waitFor(
        () => document.body.textContent?.includes(failed) === true,
        'the failed refresh to be told'
      )
      expect(saved(), 'with the refresh failed').equals(true)
      fixture.rosterFailure(false)
      const from = fixture.trace.length
      await press('Retry loading roster')
      // The press clears the message before anything is read, so its leaving
      // does not say that the reads succeeded.
      await waitFor(
        () =>
          ['away', 'home'].every(side =>
            traced(`GET /api/v1/teams/${side}/roster`, from).some(line =>
              line.includes(' -> 200 ')
            )
          ),
        'both rosters to be read again'
      )
      await rosterReady()
      await settle()
      await settle()
      await waitFor(
        () => !wordsOnPage().includes(failed),
        'the failure to leave the page'
      )

      await rosterReady()
      await fixture.roles([])
      await openMookie()
      await backToRoster()
      await waitFor(() => {
        const words = wordsOnPage()
        return (
          document.querySelector('[aria-label^="Mookie B, jersey 15"]') !=
            null &&
          !words.includes('Mookie Betts') &&
          words.includes('Player settings are unavailable for this team.')
        )
      }, 'the public name alone')
    })
  })
  it('keeps the scoring session, roster draft and Undo across a light Settings save and both history directions', async function () {
    // eslint-disable-next-line @typescript-eslint/unbound-method -- Restored below and invoked with the live instance via apply.
    const original = ServerScoringSource.prototype.open
    let opens = 0
    ServerScoringSource.prototype.open = async function (...args) {
      opens++
      return await original.apply(this, args)
    }
    try {
      await withScoringApp(async fixture => {
        expect(opens).equals(1)
        await press('Ball')
        await waitFor(
          () => fixture.stored().currentPlay != null,
          'the pitch to be stored'
        )
        await press('Open scoring menu')
        await press('Set Team Rosters')
        await press('Lineup')
        const slot = await moveDown('Aaron Judge')
        await press('Roster')
        await openMookie()
        expect(currentRoute()).includes({
          name: 'player',
          userId: userIdOfGumbo(100),
          onTeam: 'away',
          tab: 'settings'
        })
        await settingsShown()
        const scoring = JSON.stringify(fixture.stored())
        await type('Jersey number', '12')
        await act(async () => {
          document.dispatchEvent(
            new window.KeyboardEvent('keydown', { key: 'b', bubbles: true })
          )
        })
        // Settings beside a team edits the jersey, positions and hands.
        await press('Player position SS')
        await press('Save')
        await backToRoster()
        await waitFor(
          () =>
            document.querySelector(
              '[aria-label^="Mookie Betts, jersey 12, bats right, throws right"]'
            ) != null,
          'jersey 12 on the roster'
        )
        expect(JSON.stringify(fixture.stored())).equals(scoring)
        expect(opens).equals(1)
        await act(async () => {
          window.history.forward()
        })
        await waitFor(
          () => currentRoute().name === 'player',
          "Forward to the player's page"
        )
        expect(currentRoute()).includes({ userId: userIdOfGumbo(100) })
        await settingsShown()
        await press('Stats')
        await backToRoster()
        await rosterReady()
        await press('Lineup')
        await waitFor(
          () => slotOf('Aaron Judge') != null,
          "Aaron Judge's row in the lineup"
        )
        expect(slotOf('Aaron Judge')).equals(slot)
        await press('Cancel')
        await waitFor(
          () => document.querySelector('[aria-label^="Undo Ball"]') != null,
          'Undo Ball'
        )
        expect(opens).equals(1)
      })
    } finally {
      ServerScoringSource.prototype.open = original
    }
  })
  it('fills both lineups once the late rosters are read, and scores a new game', async function () {
    const asksForSetup = (): boolean =>
      /Assign a pitcher|Insufficient batting lineup\./.test(
        document.body.textContent ?? ''
      )
    const ballDisabled = (): boolean =>
      document
        .querySelector('[role="button"][aria-label="Ball"]')
        ?.getAttribute('aria-disabled') === 'true'
    const rosterRead = (fixture: Fixture, side: 'away' | 'home'): boolean =>
      fixture.trace.some(line =>
        new RegExp(`^GET /api/v1/teams/${side}/roster\\S* -> 200`).test(line)
      )
    await withScoringApp(
      async fixture => {
        // Scoring opens without the rosters: neither side has a lineup.
        await waitFor(asksForSetup)
        expect(ballDisabled()).equals(true)
        expect(fixture.stored().currentPlay).equals(null)
        fixture.pauseRosterReads(false)
        await waitFor(
          () => rosterRead(fixture, 'away') && rosterRead(fixture, 'home')
        )
        await waitFor(() => !asksForSetup() && !ballDisabled())
        await press('Ball')
        await waitFor(
          () => document.querySelector('[aria-label^="Undo Ball"]') != null
        )
        await waitFor(() => fixture.stored().currentPlay != null)
        expect(
          JSON.stringify(fixture.stored().currentPlay),
          'the pitch, as a ball'
        ).includes('"type":"pitch","call":"B"')
      },
      async fixture => {
        fixture.pauseRosterReads(true)
      }
    )
  })

  it('drops a scorekeeper’s draft on Cancel and stays, closes on Back, and Save Rosters applies it as one Undo step and closes', async function () {
    await withScoringApp(async () => {
      const saveDisabled = (): string | null | undefined =>
        document
          .querySelector('[aria-label="Save Rosters"]')
          ?.getAttribute('aria-disabled')
      await openEditor()
      await press('Lineup')
      // Nobody has saved these lineups, and nothing is changed: dark.
      expect(saveDisabled()).equals('true')
      await press('Remove Aaron Judge')
      await waitFor(() => saveDisabled() == null)
      // Cancel drops the draft and stays: Judge bats again.
      await press('Cancel')
      await waitFor(
        () =>
          document.querySelector('[aria-label="Remove Aaron Judge"]') != null
      )
      expect(saveDisabled()).equals('true')
      await closeRoster()
      expect(document.querySelector('[aria-label="Save Rosters"]')).equals(null)
      await press('Open scoring menu')
      await press('Set Team Rosters')
      await press('Lineup')
      expect(
        document.querySelector('[aria-label="Remove Aaron Judge"]')
      ).not.equals(null)
      expect(saveDisabled()).equals('true')
      await press('Remove Aaron Judge')
      await press('Save Rosters')
      await waitFor(
        () => document.querySelector('[aria-label="Save Rosters"]') == null
      )
      expect(
        document.querySelector('[aria-label^="Undo Set team roster"]')
      ).not.equals(null)
      await press('Open scoring menu')
      await press('Set Team Rosters')
      await press('Lineup')
      expect(
        document.querySelector('[aria-label="Remove Aaron Judge"]')
      ).equals(null)
      expect(saveDisabled()).equals('true')
      await press('Add Aaron Judge to Lineup')
      await waitFor(() => saveDisabled() == null)
      await press('Cancel')
      await waitFor(() => saveDisabled() === 'true')
      await closeRoster()
    })
  })
  for (const [name, route] of [
    ['the Home tab', 'home'],
    ['Notifications', 'notifications']
  ] as const)
    for (const choice of ['Discard', 'Save'])
      it(`keeps an unsaved roster through a player’s Settings without asking, and asks on leaving by ${name}: ${choice}`, async function () {
        const asked = (label: string): HTMLElement | null =>
          document.querySelector<HTMLElement>(
            `[data-testid="Unsaved changes"] [aria-label="${label}"]`
          )
        const choose = async (label: string): Promise<void> => {
          await waitFor(() => asked(label) != null)
          await settle()
          await act(async () => {
            asked(label)!.click()
          })
          await waitFor(() => asked(label) == null)
        }
        const inSettings = (): boolean =>
          currentRoute().name === 'player' &&
          document.body.textContent?.includes('JERSEY NUMBER') === true
        const leave = async (): Promise<void> => {
          if (route === 'notifications') {
            await openNotifications()
            return
          }
          // The roster sheet hidden under Settings has a "Home Team" tab.
          await act(async () => {
            document.querySelector<HTMLElement>('[aria-label="Home"]')!.click()
          })
        }
        /** The away batters in the game as the server keeps it. */
        const batters = async (
          fixture: Awaited<ReturnType<typeof rosterEditFixture>>
        ): Promise<number> => {
          const client = new TeamStationClient({
            baseUrl: fixture.url + '/api/v1'
          })
          const session = await new ServerScoringSource(client).open(
            await client.game(fixture.gameId),
            await client.roster('away'),
            await client.roster('home')
          )
          return session.state.liveData.boxscore.teams.away.battingOrder.length
        }
        await withScoringApp(async fixture => {
          const kept = JSON.stringify(fixture.stored())
          const before = await batters(fixture)
          await openEditor()
          await press('Lineup')
          await press('Remove Aaron Judge')
          await press('Roster')
          await press('Mookie Betts,')
          await waitFor(inSettings)
          expect(asked('Keep editing'), 'on the way there').equals(null)
          await leave()
          await choose('Keep editing')
          await settle()
          expect(inSettings()).equals(true)
          await leave()
          await choose(choice)
          await waitFor(() => currentRoute().name === route)
          if (choice === 'Save')
            await waitFor(() => JSON.stringify(fixture.stored()) !== kept)
          else expect(JSON.stringify(fixture.stored())).equals(kept)
          expect(await batters(fixture)).equals(
            choice === 'Save' ? before - 1 : before
          )
        })
      })
})

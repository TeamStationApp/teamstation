import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { asSessionUser, TeamStationClient } from '../common/api'
import { userIdOfGumbo } from '../common/userId'
import { confirmedChatAgeHooks } from '../test/chatAgeTesting'
import { fakeSockets } from '../test/fakeScoreboardSocket'
import { measureBoxes } from '../test/measureBoxes'
import {
  click,
  menu,
  mounted,
  pitch,
  press,
  ready,
  screen,
  wait
} from '../test/practiceGameDom'
import { act } from '../test/settledAct'
import { App } from './App'
import { lstrings } from './locales/strings'
import { showRoute } from './navigation/useAddressBar'
import { FREE_AGENTS } from './practice/placeholderTeams'

const HOME_ROW = `${lstrings.practice_title}, ${lstrings.practice_subtitle}`
const HOME_TEAM = 'Pine Valley Herons'
const AWAY_TEAM = 'Copper Hill Foxes'

/** The first element in the tree of `node` whose props `accept` takes. */
function elementIn(
  node: unknown,
  accept: (props: Record<string, unknown>) => boolean
): Record<string, unknown> | undefined {
  if (Array.isArray(node)) {
    for (const each of node) {
      const found = elementIn(each, accept)
      if (found != null) return found
    }
    return undefined
  }
  if (!React.isValidElement<Record<string, unknown>>(node)) return undefined
  if (accept(node.props)) return node.props
  for (const value of Object.values(node.props)) {
    const found = elementIn(value, accept)
    if (found != null) return found
  }
  return undefined
}

describe('Practice Scoring in the app', function () {
  this.timeout(60000)
  // The Shell reads the account's chat age on mount: confirmed here.
  confirmedChatAgeHooks()
  const api = TeamStationClient.prototype
  const originals = Object.getOwnPropertyDescriptors(api)
  const originalSocket = globalThis.WebSocket
  const originalFetch = globalThis.fetch
  // eslint-disable-next-line @typescript-eslint/unbound-method
  const getContext = HTMLCanvasElement.prototype.getContext
  let restoreRects: () => void
  let root: Root | undefined
  let searchSockets = 0

  beforeEach(function () {
    restoreRects = measureBoxes()
    HTMLCanvasElement.prototype.getContext = (() => null) as typeof getContext
    globalThis.WebSocket = fakeSockets().Impl as unknown as typeof WebSocket
    globalThis.fetch = async () => Response.json({ teams: {} })
    api.whoAmI = async () =>
      asSessionUser({
        id: userIdOfGumbo(18),
        displayName: 'Demo Fan',
        isAdmin: false
      })
    api.myRoles = async () => ({ teams: {}, guardianOf: [] })
    api.hasNotifications = async () => false
    api.teams = async () => []
    api.home = async () => ({
      teams: [],
      seasons: [],
      divisions: [],
      leagues: []
    })
    api.divisions = async () => []
    api.ownGroups = async () => []
    api.follows = async () => []
    api.guardedPlayers = async () => []
    api.recentGame = async () => null
    api.liveNow = async () => []
    searchSockets = 0
    window.history.replaceState(null, '', '/')
  })
  afterEach(async function () {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    document.body.innerHTML = ''
    Object.defineProperties(api, originals)
    globalThis.WebSocket = originalSocket
    globalThis.fetch = originalFetch
    HTMLCanvasElement.prototype.getContext = getContext
    restoreRects()
    window.history.replaceState(null, '', '/')
  })

  const until = async (check: () => boolean, what: string): Promise<void> => {
    for (let tries = 0; !check() && tries < 200; tries++) await wait(25)
    expect(check(), what).equals(true)
  }
  /** Runs out any move between two screens. */
  const rest = async (): Promise<void> => {
    await wait(500)
  }
  async function open(): Promise<void> {
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(
        <App
          searchSocketFactory={() => {
            searchSockets++
            throw new Error('No search socket here')
          }}
        />
      )
    })
  }
  const path = (): string => window.location.pathname
  /** The control on show that is so named, or that reads so. */
  const named = (label: string): HTMLElement | null =>
    [
      ...document.querySelectorAll<HTMLElement>('[aria-label], [role="button"]')
    ].find(
      node =>
        (node.getAttribute('aria-label') ?? node.textContent ?? '').startsWith(
          label
        ) && node.closest('[aria-hidden="true"]') == null
    ) ?? null
  const chosen = (): boolean =>
    named(HOME_TEAM) != null && named(AWAY_TEAM) != null
  const blank = (): boolean =>
    named(lstrings.practice_home_empty) != null &&
    named(lstrings.practice_away_empty) != null
  const playing = (): boolean =>
    mounted('BaseballScreen') != null && path() === '/practice-scoring/game'
  const asked = (): boolean =>
    document.body.textContent?.includes(lstrings.practice_exit) === true

  const start = async (): Promise<void> => {
    await press(named(lstrings.practice_start), lstrings.practice_start)
    await until(playing, 'the game opens')
    await rest()
  }
  /** Home to its setup screen, with the two placeholder teams. */
  const choose = async (): Promise<void> => {
    await open()
    await until(() => named(HOME_ROW) != null, 'Home offers it')
    await press(named(HOME_ROW), HOME_ROW)
    await until(blank, 'setup opens blank')
    await rest()
    expect(path()).equals('/practice-scoring')
    await press(
      named(lstrings.practice_placeholders),
      lstrings.practice_placeholders
    )
    await until(chosen, 'both sides fill')
  }
  const onSetup = async (): Promise<void> => {
    await until(
      () => path() === '/practice-scoring' && chosen(),
      'setup keeps both teams'
    )
    await rest()
    expect(mounted('BaseballScreen')).equals(undefined)
  }

  it('returns to the same two teams from a game, and forgets them on Home', async function () {
    await choose()
    const depth = window.history.length
    await start()
    expect(window.history.length).equals(depth + 1)
    // Its player search has no socket: it asks the game's own client.
    await menu('Set Team Rosters')
    await click('Away Team')
    await click('Roster')
    await click('Add Existing Player')
    await until(
      () => named(`Choose ${FREE_AGENTS[0].shortName}`) != null,
      'the free agents are offered'
    )
    expect(searchSockets).equals(0)
    await click('Cancel')
    // Nothing on it was changed, so the roster screen offers Back.
    await click('Back')
    // With no plays, Exit asks nothing, and takes the game's step back.
    await menu('Exit Current Game')
    await onSetup()
    expect(asked()).equals(false)
    expect(window.history.length).equals(depth + 1)

    // The next Start is a new game between the same two.
    await start()
    expect(screen().instruction).equals('Assign a pitcher')
    await menu('Exit Current Game')
    await onSetup()

    await act(async () => {
      window.history.back()
    })
    await until(() => named(HOME_ROW) != null && path() === '/', 'Home shows')
    await rest()
    await press(named(HOME_ROW), HOME_ROW)
    await until(blank, 'a new visit starts blank')
  })

  /** The tab bar's own choice of a tab. */
  const tabs = (): ((tab: string) => void) => {
    const { chrome } = mounted<{ chrome: unknown }>('StackNavigator')!
    return elementIn(
      chrome,
      props => 'selected' in props && typeof props.onSelect === 'function'
    )!.onSelect as (tab: string) => void
  }
  /** The shell's own controls, as they are held from before the game. */
  const shell = (): {
    onBack: () => void
    onSelect: (tab: string) => void
  } => {
    const { chrome } = mounted<{ chrome: unknown }>('StackNavigator')!
    return {
      onBack: elementIn(chrome, props => typeof props.onBack === 'function')!
        .onBack as () => void,
      onSelect: tabs()
    }
  }
  const moves: Array<{
    how: string
    go: (held: ReturnType<typeof shell>) => void
    lands: string
  }> = [
    {
      how: 'the browser’s Back',
      go: () => {
        window.history.back()
      },
      lands: '/practice-scoring'
    },
    {
      how: 'the header’s Back',
      go: held => {
        held.onBack()
      },
      lands: '/practice-scoring'
    },
    {
      how: 'another tab',
      go: held => {
        held.onSelect('schedule')
      },
      lands: '/schedule'
    }
  ]

  for (const move of moves)
    it(`asks before a game with plays is left by ${move.how}`, async function () {
      await choose()
      const held = shell()
      const leave = async (): Promise<void> => {
        await act(async () => {
          move.go(held)
        })
        await wait(60)
      }
      const landed = async (): Promise<void> => {
        await until(() => path() === move.lands, `${move.how} lands`)
        await rest()
        expect(mounted('BaseballScreen')).equals(undefined)
        expect(asked()).equals(false)
        // Home's own stack is back on setup, with both teams.
        if (move.lands !== '/practice-scoring')
          await act(async () => {
            tabs()('home')
          })
        await onSetup()
      }

      // With no plays it asks nothing.
      await start()
      await leave()
      await landed()

      await start()
      await ready()
      await pitch('ball')
      await leave()
      await until(asked, `${move.how} asks`)
      await click('Cancel')
      await rest()
      expect(playing()).equals(true)
      expect(asked()).equals(false)
      await leave()
      await until(asked, `${move.how} asks again`)
      await click('Discard and Exit')
      await landed()
    })

  it('opens setup at the game’s own address, with no game in memory', async function () {
    showRoute({ name: 'practiceGame' }, true)
    await open()
    await until(blank, 'setup opens')
    expect(path()).equals('/practice-scoring')
    expect(mounted('BaseballScreen')).equals(undefined)

    // Forward into a game that is over finds setup too: the step beneath, not
    // a second one that Back would walk into.
    const step = (): unknown => window.history.state?.tsRouteIndex
    const at = step()
    await press(
      named(lstrings.practice_placeholders),
      lstrings.practice_placeholders
    )
    await until(chosen, 'both sides fill')
    await start()
    await act(async () => {
      window.history.back()
    })
    await onSetup()
    await act(async () => {
      window.history.forward()
    })
    await wait(60)
    await until(() => step() === at, 'it lands on the setup beneath')
    await onSetup()
  })

  it('steps back to setup when a game is reloaded, so Back leaves for Home', async function () {
    await choose()
    const step = (): unknown => window.history.state?.tsRouteIndex
    const at = step()
    await start()
    expect(step()).not.equals(at)
    await act(async () => {
      root?.unmount()
    })
    document.body.innerHTML = ''
    await open()
    await until(blank, 'setup opens')
    await until(() => step() === at, 'it lands on the setup beneath')
    expect(path()).equals('/practice-scoring')
    await rest()
    await act(async () => {
      window.history.back()
    })
    await until(() => named(HOME_ROW) != null && path() === '/', 'Home shows')
  })
})

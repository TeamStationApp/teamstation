import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Platform } from 'react-native'

import { DICTATION_MODELS, TeamStationClient } from '../../common/api'
import { HttpError } from '../../common/errors'
import { withNamedSides } from '../../common/openSides'
import { ScoringSession } from '../../common/scoring/session'
import { userIdOfGumbo } from '../../common/userId'
import { confirmedChatAgeHooks } from '../../test/chatAgeTesting'
import { propsAround } from '../../test/drawnProps'
import { cameIn, frame } from '../../test/motionDom'
import { pageOf } from '../../test/pageOf'
import { scoringRoster } from '../../test/scoringSession'
import { testCachingClient } from '../../test/testCachingClient'
import { App, stackFor } from '../App'
import { Reveal } from '../components/Reveal'
import { BaseballScreen, controlsAboveStyle } from '../field/BaseballScreen'
import { fieldPalette } from '../field/fieldPalette'
import { compactToastBounds } from '../field/fieldSafeArea'
import { StandaloneField } from '../field/StandaloneField'
import { parseRoute } from '../navigation/routes'
import {
  currentRoute,
  setNavigationGuard,
  showRoute,
  useBrowserBack
} from '../navigation/useAddressBar'
import { ThemeProvider } from '../theme/ThemeContext'
import webMusic from '../walkup/walkUpMusic'
import type { PlaybackState, WalkUpMusic } from '../walkup/walkUpMusicTypes'
import { startingSetup, teamsOf } from './developmentSession'
import { gameFixture } from './isUnscoredGame.test'
import { scoringAudio } from './scoringAudio'
import { scoringPreferences } from './scoringPreferences'
import { ScoringScreen } from './ScoringScreen'
import { memoryStore, type ScoringSource } from './scoringSource'
import { useScoringExit as nativeExit } from './useScoringExit.native'

let root: Root | undefined
const originalFetch = globalThis.fetch
// Save the host method for restoration, not invocation.
// eslint-disable-next-line @typescript-eslint/unbound-method
const getContext = HTMLCanvasElement.prototype.getContext
async function render(element: React.ReactElement): Promise<void> {
  HTMLCanvasElement.prototype.getContext = (() => null) as typeof getContext
  const node = document.createElement('div')
  document.body.appendChild(node)
  root = createRoot(node)
  await act(async () => {
    root?.render(<ThemeProvider>{element}</ThemeProvider>)
  })
}
async function click(label: string): Promise<void> {
  const button = document.querySelector<HTMLElement>(`[aria-label="${label}"]`)
  expect(button, label).not.equals(null)
  await act(async () => {
    button?.click()
  })
}
afterEach(async function () {
  await act(async () => {
    root?.unmount()
  })
  root = undefined
  globalThis.fetch = originalFetch
  HTMLCanvasElement.prototype.getContext = getContext
})
function fixtureFetch(signedIn = true): void {
  globalThis.fetch = async input => {
    const path = (
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.href
          : input.url
    ).split('?')[0]
    const data = path.endsWith('/auth/me')
      ? { id: userIdOfGumbo(100), displayName: 'Scorer', isAdmin: false }
      : path.endsWith('/games/g1/events')
        ? { plays: [], currentPlay: null }
        : path.endsWith('/games/g1')
          ? { ...gameFixture, canScore: true }
          : path.endsWith('/roster')
            ? Array.from({ length: 9 }, (_, i) => ({
                userId: userIdOfGumbo(
                  (path.includes('/away/') ? 101 : 201) + i
                ),
                gumboId: (path.includes('/away/') ? 101 : 201) + i,
                shortName: `Player ${i + 1}`,
                jersey: String(i + 1),
                positions: [],
                isPlayer: true,
                role: 'member',
                section: 'player',
                staffRoles: [],
                inheritedFrom: null
              }))
            : path.endsWith('/live-streams')
              ? { streams: [] }
              : []
    return new Response(JSON.stringify(data), {
      status: path.endsWith('/auth/me') && !signedIn ? 401 : 200,
      headers: { 'Content-Type': 'application/json' }
    })
  }
}
function navigationFixture(past = false): void {
  fixtureFetch()
  const fetchFixture = globalThis.fetch
  globalThis.fetch = async (input, init) => {
    const path = (
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.href
          : input.url
    ).split('?')[0]
    if (path.endsWith('/events') && !path.includes('/games/')) {
      return new Response(
        JSON.stringify(
          pageOf([
            {
              ...gameFixture,
              startAt: new Date(
                Date.now() + (past ? -1 : 1) * 86400000
              ).toISOString(),
              homeTeamExternal: false,
              awayTeamExternal: false,
              videoCount: 1
            }
          ])
        ),
        { headers: { 'Content-Type': 'application/json' } }
      )
    }
    return await fetchFixture(input, init)
  }
}
async function clickTab(label: string): Promise<void> {
  const nav = document.querySelector('[aria-label="Schedule"]')?.parentElement
  const button = nav?.querySelector<HTMLElement>(`[aria-label="${label}"]`)
  expect(button, `${label} navigation tab`).not.equals(null)
  await act(async () => {
    button?.click()
  })
}
async function openListedGame(): Promise<void> {
  const label = document
    .querySelector('[aria-label^="Owls @ Hawks,"]')
    ?.getAttribute('aria-label')
  expect(
    label,
    Array.from(document.querySelectorAll('[aria-label]'))
      .map(node => node.getAttribute('aria-label'))
      .join(', ')
  ).to.be.a('string')
  await click(label!)
}
describe('scoring shell and exit', function () {
  // The Shell reads the account's chat age on mount: confirmed here.
  confirmedChatAgeHooks()
  for (const path of [
    '/',
    '/videos',
    '/schedule',
    '/account',
    '/players/p1',
    '/teams/t1/people/usr_1111111111111111111118'
  ]) {
    it(`keeps existing navigation reachable at ${path}`, async function () {
      fixtureFetch()
      const route = parseRoute(path)
      showRoute(route, true)
      await render(<App />)
      expect(document.querySelector('[aria-label="Home"]')).not.equals(null)
      expect(currentRoute().name).equals(route.name)
      await click('Schedule')
      expect(currentRoute().name).equals('schedule')
      await click('Videos')
      expect(currentRoute().name).equals('videos')
      await click('Home')
      if (['account', 'player', 'person'].includes(route.name)) {
        expect(currentRoute().name).equals(route.name)
        await click('Home')
      }
      expect(currentRoute().name).equals('home')
    })
  }
  it('keeps direct scoring links behind sign in', async function () {
    fixtureFetch(false)
    showRoute({ name: 'scoreGame', gameId: 'g1' }, true)
    await render(<App />)
    expect(document.body.textContent).includes('Sign in')
    expect(currentRoute()).deep.equals({ name: 'scoreGame', gameId: 'g1' })
  })
  it('opens the signed-in game and immersive scorer with no global field tab', async function () {
    fixtureFetch()
    showRoute({ name: 'game', gameId: 'g1' }, true)
    await render(<App />)
    await click('Score')
    expect(currentRoute()).deep.equals({
      name: 'scoreOptions',
      gameId: 'g1'
    })
    await click('Full game scoring')
    expect(currentRoute()).deep.equals({ name: 'scoreGame', gameId: 'g1' })
    expect(document.querySelector('[aria-label="Schedule"]')).equals(null)
    await click('Ball')
    expect(document.querySelector('[aria-label="Undo Ball"]')).not.equals(null)
    // The Undo control describes the play: one line, no hint below it.
    const undo = document.querySelector('[aria-label="Undo Ball"]')!
    expect(
      undo.querySelector('[data-testid="scoring-control-label"]')?.textContent
    ).equals('Ball')
    expect(undo.textContent).not.includes('Undo last action')
    await click('Called Strike')
    expect(
      document
        .querySelector('[aria-label="Undo Called Strike"]')
        ?.querySelector('[data-testid="scoring-control-label"]')?.textContent
    ).equals('Called strike')
    await click('Undo Called Strike')
    await click('Undo Ball')
    await click('Open scoring menu')
    // Below ☰, as the web draws it, so ☰ is never under the menu.
    let menuBox = document.querySelector<HTMLElement>(
      '[aria-label="Exit Current Game"]'
    )
    while (menuBox?.style.top === '') menuBox = menuBox.parentElement
    expect(menuBox?.style.top).equals('64px')
    expect(menuBox?.style.right).equals('12px')
    await click('Exit Current Game')
    expect(currentRoute().name).equals('game')
  })
  for (const when of ['upcoming', 'past'] as const) {
    it(`returns Schedule to its ${when} list after exiting scoring twice`, async function () {
      navigationFixture(when === 'past')
      showRoute({ name: 'schedule', when }, true)
      await render(<App />)
      for (let cycle = 0; cycle < 2; cycle++) {
        await openListedGame()
        await click('Score')
        await click('Full game scoring')
        await click('Open scoring menu')
        await click('Exit Current Game')
        expect(currentRoute()).include({
          name: 'game',
          gameId: 'g1'
        })
        expect(
          document.querySelector('[aria-label="Info"][aria-selected="true"]')
        ).not.equals(null)
        await clickTab('Videos')
        await clickTab('Schedule')
        expect(currentRoute()).deep.equals({ name: 'schedule', when })
        expect(
          document.querySelector('[aria-label="Open scoring menu"]')
        ).equals(null)
        expect(document.querySelector('[aria-label="Upcoming"]')).not.equals(
          null
        )
      }
    })
  }
  it('clears Videos after scoring exit and preserves the game held in Schedule', async function () {
    navigationFixture()
    showRoute({ name: 'schedule', when: 'upcoming' }, true)
    await render(<App />)
    await openListedGame()
    await click('Score')
    await clickTab('Videos')
    await openListedGame()
    await click('Score')
    await click('Full game scoring')
    await click('Open scoring menu')
    await click('Exit Current Game')
    await clickTab('Schedule')
    expect(currentRoute()).include({ name: 'scoreOptions', gameId: 'g1' })
    await clickTab('Videos')
    expect(currentRoute().name).equals('videos')
    expect(document.querySelector('[aria-label="Open scoring menu"]')).equals(
      null
    )
  })
  it('returns a direct scoring link to its game without leaving a scorer in Schedule', async function () {
    fixtureFetch()
    showRoute({ name: 'scoreGame', gameId: 'g1' }, true)
    await render(<App />)
    await click('Open scoring menu')
    await click('Exit Current Game')
    expect(currentRoute()).include({ name: 'game', gameId: 'g1' })
    expect(
      document.querySelector('[aria-label="Info"][aria-selected="true"]')
    ).not.equals(null)
    await clickTab('Schedule')
    expect(currentRoute().name).equals('schedule')
    await click('Home')
    expect(currentRoute()).include({ name: 'game', gameId: 'g1' })
  })
  it('asks on browser Back over a roster being edited, and goes to the scoring choices once it is discarded', async function () {
    fixtureFetch()
    showRoute({ name: 'scoreOptions', gameId: 'g1' }, true)
    showRoute({ name: 'scoreGame', gameId: 'g1' })
    await render(<App />)
    // No animation ends here, so each modal takes the whole of its time limit.
    const until = async (what: string, holds: () => boolean): Promise<void> => {
      for (let turn = 0; turn < 1500 && !holds(); turn++)
        await act(async () => {
          await new Promise(resolve => setTimeout(resolve, 10))
        })
      expect(holds(), what).equals(true)
    }
    const asked = (): boolean =>
      document.querySelector('[aria-label="Discard"]') != null
    // Drawn, it takes a tap only once the menu's sheet has gone.
    const answerable = (): boolean => {
      let at = document.querySelector('[aria-label="Discard"]')
      if (at == null) return false
      for (; at != null; at = at.parentElement)
        if (getComputedStyle(at).pointerEvents === 'none') return false
      return true
    }
    const back = async (): Promise<void> => {
      await act(async () => {
        window.history.back()
      })
      await until('the question', answerable)
    }
    await until(
      'the scorer',
      () => document.querySelector('[aria-label="Open scoring menu"]') != null
    )
    await click('Open scoring menu')
    await click('Set Team Rosters')
    await click('Lineup')
    const label = document
      .querySelector('[aria-label^="Remove "]')!
      .getAttribute('aria-label')!
    await click(label)
    await back()
    expect(currentRoute().name).equals('scoreGame')
    await click('Keep editing')
    await until('the question gone', () => !asked())
    expect(currentRoute().name).equals('scoreGame')
    expect(document.querySelector(`[aria-label="${label}"]`)).equals(null)
    await back()
    await click('Discard')
    await until('the choices', () => currentRoute().name === 'scoreOptions')
    expect(currentRoute()).include({ name: 'scoreOptions', gameId: 'g1' })
  })
  it('has a visible failure exit, retries the load, and ignores a late response after unmount', async function () {
    const client = new TeamStationClient({ baseUrl: '/api/v1' })
    let loads = 0
    client.game = async () => {
      loads++
      throw new Error('missing')
    }
    let exits = 0
    await render(
      <ScoringScreen
        client={client}
        gameId="g1"
        onExit={() => {
          exits++
        }}
      />
    )
    expect(document.body.textContent).includes('Unable to load scoring.')
    expect(loads).equals(1)
    await click('Retry loading scoring')
    expect(loads).equals(2)
    await click('Exit Current Game')
    expect(exits).equals(1)
  })
  it('fills the strip above the loading and failed views with their own background', async function () {
    const client = new TeamStationClient({ baseUrl: '/api/v1' })
    let fail: (error: Error) => void = () => undefined
    client.game = async () =>
      await new Promise((_resolve, reject) => {
        fail = reject
      })
    await render(
      <ScoringScreen client={client} gameId="g1" onExit={() => undefined} />
    )
    // It fills the scorer's one place, which alone follows the scroll.
    const place = document.querySelector<HTMLElement>(
      '[data-testid="scoring-viewport"]'
    )!
    expect(place.style.top).includes('--scoring-viewport-offset')
    expect(place.style.boxShadow).equals('')
    const loading = place.querySelector<HTMLElement>(
      '[data-testid="scoring-loading"]'
    )!
    expect(loading.style.top).not.includes('--scoring-viewport-offset')
    const expectOwnBand = (): void => {
      const { style } = document.querySelector<HTMLElement>(
        '[data-testid="scoring-loading"]'
      )!
      const [, colour] =
        /^0 calc\(.*--scoring-viewport-offset.*\)\) 0 0 (.+), 0 var\(.*\) 0 0 \1$/.exec(
          style.boxShadow
        ) ?? []
      expect(colour, style.boxShadow).not.equals(undefined)
      const band = document.createElement('div')
      band.style.backgroundColor = colour
      expect(band.style.backgroundColor).equals(style.backgroundColor)
      expect(colour).not.equals(fieldPalette.grass)
    }
    expect(document.querySelector('[aria-label="Loading game"]')).not.equals(
      null
    )
    expectOwnBand()
    await act(async () => {
      fail(new Error('missing'))
    })
    expect(document.body.textContent).includes('Unable to load scoring.')
    expectOwnBand()
  })
  it('fades the spinner and a failed load into each other, Exit Current Game moving with their height (U7)', async function () {
    const client = new TeamStationClient({ baseUrl: '/api/v1' })
    let answer: (() => void) | undefined
    client.game = async () => {
      await new Promise<void>(resolve => {
        answer = resolve
      })
      throw new Error('missing')
    }
    await render(
      <ScoringScreen client={client} gameId="g1" onExit={() => undefined} />
    )
    const spinner = (): Element | null =>
      document.querySelector('[aria-label="Loading game"]')
    const retry = (): Element | null =>
      document.querySelector('[aria-label="Retry loading scoring"]')
    const exit = document.querySelector('[aria-label="Exit Current Game"]')!
    const gives = async (
      from: Element,
      to: () => Element | null
    ): Promise<void> => {
      await frame()
      expect(from.isConnected).equals(false)
      expect(cameIn(to())).equals(true)
      expect(propsAround(to()!, Reveal)).include({ resizes: true })
    }
    const fail = async (): Promise<void> => {
      await act(async () => {
        answer!()
      })
    }
    const first = spinner()!
    expect(retry()).equals(null)
    expect(cameIn(first)).equals(false)
    await fail()
    expect(spinner()).equals(null)
    expect(document.body.textContent).includes('Unable to load scoring.')
    await gives(first, retry)
    const failed = retry()!
    await click('Retry loading scoring')
    expect(retry()).equals(null)
    await gives(failed, spinner)
    await fail()
    expect(retry()).not.equals(null)
    // It stands below them, in the loading view itself, all along.
    expect(document.querySelector('[aria-label="Exit Current Game"]')).equals(
      exit
    )
    expect(propsAround(exit, Reveal)).equals(undefined)
  })
  it('warns on dirty exit and document unload, while Undo clears the warning', async function () {
    const client = new TeamStationClient({ baseUrl: '/api/v1' })
    client.game = async () => gameFixture
    client.roster = async teamId =>
      scoringRoster(teamId === gameFixture.awayTeamId ? 1 : 10)
    let exits = 0
    // Save the host method solely for restoration.
    // eslint-disable-next-line @typescript-eslint/unbound-method
    const confirm = window.confirm
    try {
      await render(
        <ScoringScreen
          client={client}
          gameId="g1"
          onExit={() => {
            exits++
          }}
        />
      )
      await click('Ball')
      const unload = new window.Event('beforeunload', { cancelable: true })
      window.dispatchEvent(unload)
      expect(unload.defaultPrevented).equals(true)
      await click('Open scoring menu')
      await click('Exit Current Game')
      expect(exits).equals(0)
      await click('Cancel')
      await click('Open scoring menu')
      await click('Exit Current Game')
      await click('Discard and Exit')
      expect(exits).equals(1)
      await click('Undo Ball')
      const cleanUnload = new window.Event('beforeunload', { cancelable: true })
      window.dispatchEvent(cleanUnload)
      expect(cleanUnload.defaultPrevented).equals(false)
    } finally {
      window.confirm = confirm
    }
  })
  /**
   * A game kept on the server through the queued client, whose saves the
   * queue takes at once and the server answers on `release`, or refuses
   * once `refuse` is set; and the screen's leave check.
   */
  async function heldGame(): Promise<{
    leave: () => Promise<boolean>
    release: () => void
    refuse: { error?: Error }
    saved: () => number
    session: () => ScoringSession
    exits: () => number
  }> {
    const store = memoryStore()
    let saved = 0
    let release: () => void = () => undefined
    const held = new Promise<void>(resolve => {
      release = resolve
    })
    const refuse: { error?: Error } = {}
    let opened: ScoringSession | undefined
    const source: ScoringSource = {
      persistent: true,
      open: async (game, away, home) => {
        opened = await ScoringSession.open(
          {
            load: store.load.bind(store),
            save: async (id, change, handoff) => {
              if (refuse.error != null) throw refuse.error
              // On the device's queue, in order: the server answers later.
              handoff?.taken()
              await held
              saved++
              return await store.save(id, change)
            }
          },
          game.id,
          {
            gamePk: game.id,
            teams: teamsOf(withNamedSides(game)),
            setup: startingSetup(withNamedSides(game), away, home)
          }
        )
        return opened
      }
    }
    const client = testCachingClient()
    client.game = async () => gameFixture
    client.roster = async teamId =>
      scoringRoster(teamId === gameFixture.awayTeamId ? 1 : 10)
    let leave: (() => Promise<boolean>) | undefined
    let exits = 0
    await render(
      <ScoringScreen
        client={client}
        gameId="g1"
        source={source}
        onExit={() => {
          exits++
        }}
        onBeforeLeave={check => {
          leave = check
          return () => undefined
        }}
      />
    )
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    if (document.querySelector('[aria-label="OK"]') != null) await click('OK')
    return {
      leave: async () => await leave!(),
      release,
      refuse,
      saved: () => saved,
      session: () => opened!,
      exits: () => exits
    }
  }

  it('leaves at once with a save held, handed to the queue, and the save still lands', async function () {
    const game = await heldGame()
    await click('Ball')
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    expect(game.session().pending).greaterThan(0)
    let left: boolean | undefined
    await act(async () => {
      left = await game.leave()
    })
    // Not asked, and not waited on: the save is still out.
    expect(left).equals(true)
    expect(document.querySelector('[aria-label="Discard and Exit"]')).equals(
      null
    )
    expect(game.saved()).equals(0)
    game.release()
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    expect(game.saved()).greaterThan(0)
    expect(game.session().pending).equals(0)
  })

  it('still asks before discarding the changes of a session the server refused', async function () {
    const game = await heldGame()
    game.refuse.error = new HttpError('forbidden', 'Not yours to score')
    game.release()
    await click('Ball')
    await act(async () => {
      await game.session().flush()
    })
    expect(game.session().readOnly).equals(true)
    let left: Promise<boolean> | undefined
    await act(async () => {
      left = game.leave()
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    expect(
      document.querySelector('[aria-label="Discard and Exit"]')
    ).not.equals(null)
    await click('Discard and Exit')
    expect(await left).equals(true)
  })

  it('keeps a refused session open when the scorer cancels leaving', async function () {
    const game = await heldGame()
    game.refuse.error = new HttpError('forbidden', 'Not yours to score')
    game.release()
    await click('Ball')
    await act(async () => {
      await game.session().flush()
    })
    expect(game.session().readOnly).equals(true)
    const session = game.session()
    const close = session.close.bind(session)
    let closes = 0
    session.close = () => {
      closes++
      close()
    }
    let left: Promise<boolean> | undefined
    await act(async () => {
      left = game.leave()
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    expect(
      document.querySelector('[aria-label="Discard and Exit"]')
    ).not.equals(null)
    expect(closes).equals(0)
    await click('Cancel')
    expect(await left).equals(false)
    // Still the live session: the scorer goes on scoring on it.
    expect(closes).equals(0)
    await click('Ball')
    expect(closes).equals(0)
    await act(async () => {
      left = game.leave()
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    await click('Discard and Exit')
    expect(await left).equals(true)
  })

  it('retains the standalone field controls and repeated undo', async function () {
    let exits = 0
    await render(
      <StandaloneField
        onExit={() => {
          exits++
        }}
      />
    )
    for (const pitch of [
      'Ball',
      'Called Strike',
      'Swing and Miss',
      'Foul Ball',
      'Ball in Play'
    ])
      await click(pitch)
    for (const pitch of [
      'Ball in Play',
      'Foul Ball',
      'Swing and Miss',
      'Called Strike',
      'Ball'
    ])
      await click(`Undo ${pitch}`)
    await click('More')
    await click('Reset camera')
    await click('More')
    await click('Reset players')
    await click('Open field menu')
    await click('Resume field')
    await click('Open field menu')
    await click('Exit field')
    expect(exits).equals(1)
  })
  it('maps scoring and existing pushed destinations and retains native exit compatibility', function () {
    expect(stackFor({ name: 'scoreGame', gameId: 'g1' })).deep.equals({
      home: [{ name: 'scoreGame', gameId: 'g1' }]
    })
    for (const route of [
      { name: 'account' } as const,
      { name: 'player', userId: 'p1' } as const,
      {
        name: 'person',
        kind: 'team',
        id: 't1',
        userId: userIdOfGumbo(7)
      } as const
    ])
      expect(stackFor(route).home).has.length(1)
    let exits = 0
    nativeExit('g1', false, () => {
      exits++
    })()
    expect(exits).equals(1)
  })
  it('declines and accepts browser Back without adding history entries', async function () {
    const routes: string[] = []
    function Observer(): null {
      useBrowserBack(route => {
        routes.push(route.name)
      })
      return null
    }
    showRoute({ name: 'game', gameId: 'g1' }, true)
    showRoute({ name: 'scoreGame', gameId: 'g1' })
    await render(<Observer />)
    let resolveCheck: ((value: boolean) => void) | undefined
    const remove = setNavigationGuard(
      async () =>
        await new Promise<boolean>(resolve => {
          resolveCheck = resolve
        }),
      { name: 'game', gameId: 'g1' }
    )
    const length = window.history.length
    await act(async () => {
      window.history.back()
      await new Promise(resolve => setTimeout(resolve, 30))
    })
    expect(currentRoute().name).equals('scoreGame')
    expect(resolveCheck).not.equals(undefined)
    await act(async () => {
      resolveCheck?.(false)
    })
    expect(routes).deep.equals([])
    expect(window.history.length).equals(length)
    await act(async () => {
      window.history.back()
      await new Promise(resolve => setTimeout(resolve, 30))
    })
    await act(async () => {
      resolveCheck?.(true)
      await new Promise(resolve => setTimeout(resolve, 30))
    })
    expect(routes).deep.equals(['game'])
    expect(currentRoute().name).equals('game')
    remove()
  })
  it('puts the walk-up note in its own row directly above the row More starts', async function () {
    const screen = (walkUp?: React.ReactElement): React.ReactElement => (
      <BaseballScreen
        field={{
          players: [],
          selected: '',
          onSelect: () => undefined,
          view: 'home',
          zoom: 1
        }}
        onMenu={() => undefined}
        onUndo={() => undefined}
        onPitch={() => undefined}
        canPitch
        summary="Game"
        moreControl={<button aria-label="More" />}
        walkUpControl={walkUp}
      />
    )
    await render(screen())
    expect(document.querySelector('[data-testid="walk-up-row"]')).equals(null)
    await act(async () => {
      root?.render(
        <ThemeProvider>{screen(<button aria-label="Note" />)}</ThemeProvider>
      )
    })
    const row = document.querySelector('[data-testid="walk-up-row"]')!
    const note = document.querySelector('[aria-label="Note"]')!
    const more = document.querySelector('[aria-label="More"]')!
    expect(row.contains(note)).equals(true)
    expect(row.contains(more)).equals(false)
    // The next thing down is the deck, whose first row starts with More.
    const deck = row.nextElementSibling!
    expect(deck.contains(more)).equals(true)
    const moreRow = more.parentElement!
    expect(moreRow.firstElementChild).equals(more)
    expect(deck.firstElementChild?.firstElementChild).equals(moreRow)
  })
  it('lifts the controls, and an open menu in them, above the compact toast and the hint', async function () {
    const screen = (controlsAbove: boolean): React.ReactElement => (
      <BaseballScreen
        field={{
          players: [],
          selected: '',
          onSelect: () => undefined,
          view: 'home',
          zoom: 1
        }}
        onMenu={() => undefined}
        onUndo={() => undefined}
        onPitch={() => undefined}
        canPitch
        summary="Game"
        moreControl={<button aria-label="More" />}
        onDismissHint={() => undefined}
        controlsAbove={controlsAbove}
      />
    )
    const z = (element: Element): number => {
      const value = getComputedStyle(element).zIndex
      return value === '' || value === 'auto' ? 0 : Number(value)
    }
    const controls = (): Element =>
      document.querySelector('[data-testid="scoring-controls"]')!
    const hint = (): Element =>
      document.querySelector('[aria-label="Drag to the other batter box"]')!
        .parentElement!
    // The compact toast draws at 1, over the controls row (#437).
    const toast = 1
    await render(screen(false))
    // No menu open: the toast and the hint (and its OK) are above the
    // controls, as before.
    expect(z(controls())).lessThan(toast)
    expect(z(controls())).lessThan(z(hint()))
    await act(async () => {
      root?.render(<ThemeProvider>{screen(true)}</ThemeProvider>)
    })
    // A menu open in the controls: the whole deck, and the menu with it, is
    // above both, so its top rows take the taps.
    expect(z(controls())).greaterThan(toast)
    expect(z(controls())).greaterThan(z(hint()))
    await act(async () => {
      root?.render(<ThemeProvider>{screen(false)}</ThemeProvider>)
    })
    expect(z(controls())).lessThan(z(hint()))
  })
  it('keeps the controls where they are on a phone while a menu opens, so a drag from its button goes on', async function () {
    // On a phone the menu draws in a modal above everything; a zIndex
    // changed under the finger reorders the native views and cancels the
    // press that is opening the menu by a drag.
    expect(controlsAboveStyle(true, 'web')).deep.equals({ zIndex: 2 })
    expect(controlsAboveStyle(false, 'web')).equals(undefined)
    expect(controlsAboveStyle(true, 'ios')).equals(undefined)
    expect(controlsAboveStyle(true, 'android')).equals(undefined)
    const os = Platform.OS
    try {
      Platform.OS = 'ios'
      const screen = (controlsAbove: boolean): React.ReactElement => (
        <BaseballScreen
          field={{
            players: [],
            selected: '',
            onSelect: () => undefined,
            view: 'home',
            zoom: 1
          }}
          onMenu={() => undefined}
          onUndo={() => undefined}
          onPitch={() => undefined}
          canPitch
          summary="Game"
          moreControl={<button aria-label="More" />}
          controlsAbove={controlsAbove}
        />
      )
      const z = (): string =>
        getComputedStyle(
          document.querySelector('[data-testid="scoring-controls"]')!
        ).zIndex
      await render(screen(false))
      const closed = z()
      const more = document.querySelector('[aria-label="More"]')
      await act(async () => {
        root?.render(<ThemeProvider>{screen(true)}</ThemeProvider>)
      })
      expect(z()).equals(closed)
      // The same button, never taken out and put back.
      expect(document.querySelector('[aria-label="More"]')).equals(more)
    } finally {
      Platform.OS = os
    }
  })
  it('leaves the controls, mic and Done with them, under the compact toast while the walk-up notice shows', async function () {
    const song = {
      provider: 'localFile',
      providerId: 'lf:000000000000000b',
      isrc: null,
      title: 'Walk This Way',
      artist: 'Band',
      album: null,
      artworkUrl: null,
      durationMs: 90000,
      startMs: 10000,
      endMs: 25000
    }
    const roster = (base: number): unknown[] =>
      Array.from({ length: 9 }, (_, index) => ({
        userId: userIdOfGumbo(base + index),
        gumboId: base + index,
        shortName: `P${base + index}`,
        fullName: null,
        avatarUrl: null,
        jersey: String(index + 1),
        positions: [],
        isPlayer: true,
        role: 'member',
        section: 'player',
        staffRoles: [],
        inheritedFrom: null,
        walkUpSong: song
      }))
    globalThis.fetch = async input => {
      const path = (
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.href
            : input.url
      ).split('?')[0]
      const data = path.endsWith('/games/g1')
        ? gameFixture
        : path.endsWith('/teams/away/roster')
          ? roster(100)
          : path.endsWith('/teams/home/roster')
            ? roster(200)
            : []
      return new Response(JSON.stringify(data), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })
    }
    const client = new TeamStationClient({ baseUrl: 'http://api.test' })
    const listeners = new Set<(state: PlaybackState) => void>()
    const played: string[] = []
    const stops: number[] = []
    const phone: WalkUpMusic = {
      ...webMusic,
      available: true,
      play: async handle => {
        played.push(handle)
      },
      stop: async fadeMs => {
        stops.push(fadeMs)
      },
      onState: listener => {
        listeners.add(listener)
        return () => {
          listeners.delete(listener)
        }
      }
    }
    // The song is not on this phone: a press shows the 2.5 s notice.
    await render(
      <ScoringScreen
        client={client}
        gameId="g1"
        onExit={() => undefined}
        music={phone}
        resolveSong={async () => null}
      />
    )
    const z = (element: Element): number => {
      const value = getComputedStyle(element).zIndex
      return value === '' || value === 'auto' ? 0 : Number(value)
    }
    const controls = (): Element =>
      document.querySelector('[data-testid="scoring-controls"]')!
    // The compact toast draws at 1, over the controls row (#437).
    const toast = 1
    const until = async (what: string, done: () => boolean): Promise<void> => {
      const deadline = Date.now() + 6000
      while (!done()) {
        expect(Date.now(), what).lessThan(deadline)
        await act(async () => {
          await new Promise(resolve => setTimeout(resolve, 20))
        })
      }
    }
    const note = (): HTMLElement | null =>
      document.querySelector<HTMLElement>('[data-testid="walk-up-note"]')
    await until('the walk-up note never showed', () => note() != null)
    expect(z(controls())).lessThan(toast)
    await act(async () => {
      note()?.click()
    })
    const notice = (): Element | null =>
      document.querySelector('[data-testid="walk-up-toast"]')
    expect(notice(), 'the not-on-this-phone notice').not.equals(null)
    expect(played).deep.equals([])
    // Lifting the controls for the notice would lift the dictation mic over
    // the toast's Finish (#437) and the deck over the tiebreaker's Cancel:
    // only an open menu lifts them.
    expect(z(controls())).lessThan(toast)
    await until('the notice never ended', () => notice() == null)
    expect(z(controls())).lessThan(toast)
  })
  it('shows the batter’s note on a phone, and never on the web', async function () {
    const song = {
      provider: 'localFile',
      providerId: 'lf:000000000000000b',
      isrc: null,
      title: 'Walk This Way',
      artist: 'Band',
      album: null,
      artworkUrl: null,
      durationMs: 90000,
      startMs: 10000,
      endMs: 25000
    }
    const roster = (base: number): unknown[] =>
      Array.from({ length: 9 }, (_, index) => ({
        userId: userIdOfGumbo(base + index),
        gumboId: base + index,
        shortName: `P${base + index}`,
        fullName: null,
        avatarUrl: null,
        jersey: String(index + 1),
        positions: [],
        isPlayer: true,
        role: 'member',
        section: 'player',
        staffRoles: [],
        inheritedFrom: null,
        walkUpSong: song
      }))
    globalThis.fetch = async input => {
      const path = (
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.href
            : input.url
      ).split('?')[0]
      const data = path.endsWith('/games/g1')
        ? gameFixture
        : path.endsWith('/teams/away/roster')
          ? roster(100)
          : path.endsWith('/teams/home/roster')
            ? roster(200)
            : []
      return new Response(JSON.stringify(data), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })
    }
    const client = new TeamStationClient({ baseUrl: 'http://api.test' })
    const listeners = new Set<(state: PlaybackState) => void>()
    const played: string[] = []
    const stops: number[] = []
    const phone: WalkUpMusic = {
      ...webMusic,
      available: true,
      play: async handle => {
        played.push(handle)
      },
      stop: async fadeMs => {
        stops.push(fadeMs)
      },
      onState: listener => {
        listeners.add(listener)
        return () => {
          listeners.delete(listener)
        }
      }
    }
    const owners: string[] = []
    await render(
      <ScoringScreen
        client={client}
        gameId="g1"
        onExit={() => undefined}
        music={phone}
        resolveSong={async (_song, owner) => {
          owners.push(`${owner.teamId}:${owner.userId}`)
          return 'content://walk'
        }}
      />
    )
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 50))
    })
    const note = document.querySelector<HTMLElement>(
      '[data-testid="walk-up-note"]'
    )
    expect(note, 'note').not.equals(null)
    expect(
      Array.from({ length: 10 }, (_, i) => `away:${userIdOfGumbo(100 + i)}`)
    ).includes(owners[0])
    await act(async () => {
      note?.click()
    })
    expect(played).deep.equals(['content://walk'])
    // A pitch ends the walk-up: the note goes.
    await click('Ball')
    expect(document.querySelector('[data-testid="walk-up-note"]')).equals(null)
    expect(stops).deep.equals([1500])
    // Undo brings it back idle; leaving stops the song at once.
    await click('Undo Ball')
    await act(async () => {
      document
        .querySelector<HTMLElement>('[data-testid="walk-up-note"]')
        ?.click()
    })
    expect(played).deep.equals(['content://walk', 'content://walk'])
    await click('Open scoring menu')
    await click('Exit Current Game')
    expect(stops).deep.equals([1500, 0])
    await act(async () => {
      root?.unmount()
    })
    root = undefined

    // The web's music has nothing to play: no note, and nothing looked for.
    owners.length = 0
    await render(
      <ScoringScreen
        client={client}
        gameId="g1"
        onExit={() => undefined}
        music={webMusic}
        resolveSong={async (_song, owner) => {
          owners.push(owner.userId)
          return 'content://walk'
        }}
      />
    )
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 50))
    })
    expect(document.querySelector('[data-testid="walk-up-note"]')).equals(null)
    expect(owners).deep.equals([])
  })

  it('gets both rosters’ Apple Music songs onto an iPhone, and says once when some are waiting', async function () {
    const song = (providerId: string): unknown => ({
      provider: 'appleMusic',
      providerId,
      isrc: null,
      title: 'Centerfield',
      artist: 'Band',
      album: null,
      artworkUrl: null,
      durationMs: 90000,
      startMs: 10000,
      endMs: 25000
    })
    const roster = (base: number, ids: string[]): unknown[] =>
      Array.from({ length: 9 }, (_, index) => ({
        userId: userIdOfGumbo(base + index),
        gumboId: base + index,
        shortName: `P${base + index}`,
        fullName: null,
        avatarUrl: null,
        jersey: String(index + 1),
        positions: [],
        isPlayer: true,
        role: 'member',
        section: 'player',
        staffRoles: [],
        inheritedFrom: null,
        walkUpSong: index < ids.length ? song(ids[index]) : null
      }))
    globalThis.fetch = async input => {
      const path = (
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.href
            : input.url
      ).split('?')[0]
      const data = path.endsWith('/games/g1')
        ? gameFixture
        : path.endsWith('/teams/away/roster')
          ? roster(100, ['111', '222'])
          : path.endsWith('/teams/home/roster')
            ? roster(200, ['222', '333'])
            : []
      return new Response(JSON.stringify(data), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })
    }
    const asked: string[][] = []
    const phone: WalkUpMusic = {
      ...webMusic,
      available: true,
      djSupported: true,
      prepareOffline: async ids => {
        asked.push(ids)
        return {
          authorized: true,
          subscribed: true,
          syncLibrary: true,
          songs: ids.map(providerId => ({
            providerId,
            state: providerId === '333' ? 'pending' : 'downloaded'
          }))
        }
      }
    }
    const written: unknown[] = []
    await render(
      <ScoringScreen
        client={new TeamStationClient({ baseUrl: 'http://api.test' })}
        gameId="g1"
        onExit={() => undefined}
        music={phone}
        readiness={{
          read: async () => ({ onboarded: false, promptShown: false }),
          write: async value => {
            written.push(value)
          }
        }}
      />
    )
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 50))
    })
    // The notice waits for the screen to settle before it presents.
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 700))
    })
    expect(asked).deep.equals([['111', '222', '333']])
    // Scoring never opens the walkthrough by itself, only the notice.
    expect(document.body.textContent).not.includes(
      'TeamStation DJ, enable the following'
    )
    expect(document.body.textContent).includes(
      'Some walk-up songs still need to be downloaded.'
    )
    await act(async () => {
      root?.unmount()
    })
    root = undefined
  })
})

describe('muting the game', function () {
  // The Shell reads the account's chat age on mount: confirmed here.
  confirmedChatAgeHooks()
  const MUTE = 'Mute game sounds'
  const UNMUTE = 'Unmute game sounds'
  const song = {
    provider: 'localFile',
    providerId: 'lf:000000000000000b',
    isrc: null,
    title: 'Walk This Way',
    artist: 'Band',
    album: null,
    artworkUrl: null,
    durationMs: 90000,
    startMs: 10000,
    endMs: 25000
  }
  const roster = (base: number): unknown[] =>
    Array.from({ length: 9 }, (_, index) => ({
      userId: userIdOfGumbo(base + index),
      gumboId: base + index,
      shortName: `P${base + index}`,
      fullName: null,
      avatarUrl: null,
      jersey: String(index + 1),
      positions: [],
      isPlayer: true,
      role: 'member',
      section: 'player',
      staffRoles: [],
      inheritedFrom: null,
      walkUpSong: song
    }))
  const originalFetch = globalThis.fetch

  const setEnabled = scoringAudio.setEnabled
  let enabled: boolean[] = []
  beforeEach(function () {
    enabled = []
    scoringAudio.setEnabled = value => {
      enabled.push(value)
      setEnabled(value)
    }
    globalThis.fetch = async input => {
      const path = (
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.href
            : input.url
      ).split('?')[0]
      const data = path.endsWith('/games/g1')
        ? gameFixture
        : path.endsWith('/teams/away/roster')
          ? roster(100)
          : path.endsWith('/teams/home/roster')
            ? roster(200)
            : []
      return new Response(JSON.stringify(data), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })
    }
  })
  afterEach(async function () {
    scoringAudio.setEnabled = setEnabled
    globalThis.fetch = originalFetch
    await act(async () => {
      root?.unmount()
    })
    root = undefined
  })
  async function settle(): Promise<void> {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 50))
    })
  }
  async function scoring(music: WalkUpMusic = webMusic): Promise<void> {
    await render(
      <ScoringScreen
        client={new TeamStationClient({ baseUrl: 'http://api.test' })}
        gameId="g1"
        userId="muter"
        onExit={() => undefined}
        music={music}
        resolveSong={async () => 'content://walk'}
      />
    )
    await settle()
  }

  it('mutes and unmutes the game from the upper left, keeping every other preference', async function () {
    await scoringPreferences.write('muter', {
      help: false,
      shown: 2,
      animations: false,
      dictationModel: DICTATION_MODELS[0]
    })
    await scoring()
    expect(enabled.at(-1)).equals(true)
    // The volume button: white, with a black glyph.
    const button = document.querySelector<HTMLElement>(`[aria-label="${MUTE}"]`)
    expect(button?.style.backgroundColor).equals('rgb(255, 255, 255)')
    expect(button?.textContent).equals('volume_up')
    await click(MUTE)
    await settle()
    expect(enabled.at(-1)).equals(false)
    expect(document.querySelector(`[aria-label="${UNMUTE}"]`)).not.equals(null)
    expect(await scoringPreferences.read('muter')).deep.equals({
      help: false,
      shown: 2,
      animations: false,
      dictationModel: DICTATION_MODELS[0],
      sound: false
    })
    await click(UNMUTE)
    await settle()
    expect(enabled.at(-1)).equals(true)
    expect(document.querySelector(`[aria-label="${MUTE}"]`)).not.equals(null)
    expect(await scoringPreferences.read('muter')).deep.include({
      help: false,
      shown: 2,
      animations: false,
      sound: true
    })
  })

  it('opens muted when the game’s sounds were turned off', async function () {
    await scoringPreferences.write('muter', {
      help: false,
      shown: 0,
      sound: false
    })
    await scoring()
    expect(enabled.at(-1)).equals(false)
    expect(document.querySelector(`[aria-label="${UNMUTE}"]`)).not.equals(null)
  })

  it('still plays a walk-up song while muted', async function () {
    await scoringPreferences.write('muter', { help: false, shown: 0 })
    const listeners = new Set<(state: PlaybackState) => void>()
    const played: string[] = []
    const phone: WalkUpMusic = {
      ...webMusic,
      available: true,
      play: async handle => {
        played.push(handle)
        for (const listener of listeners)
          listener({ kind: 'playing', handle, positionMs: 0 })
      },
      stop: async () => undefined,
      onState: listener => {
        listeners.add(listener)
        return () => {
          listeners.delete(listener)
        }
      }
    }
    await scoring(phone)
    await click(MUTE)
    await settle()
    expect(enabled.at(-1)).equals(false)
    const note = document.querySelector<HTMLElement>(
      '[data-testid="walk-up-note"]'
    )
    expect(note, 'note').not.equals(null)
    await act(async () => {
      note?.click()
    })
    await settle()
    expect(played).deep.equals(['content://walk'])
    expect(document.querySelector(`[aria-label="${UNMUTE}"]`)).not.equals(null)
  })

  it('keeps every field when the speaker and other writers update at once', async function () {
    await scoringPreferences.write('muter', { help: true, shown: 1 })
    await Promise.all([
      scoringPreferences.update('muter', stored => ({
        ...stored,
        sound: false
      })),
      scoringPreferences.update('muter', stored => ({
        ...stored,
        shown: stored.shown + 1
      })),
      scoringPreferences.update('muter', stored => ({
        ...stored,
        animations: false
      })),
      scoringPreferences.update('muter', () => null)
    ])
    expect(await scoringPreferences.read('muter')).deep.equals({
      help: true,
      shown: 2,
      sound: false,
      animations: false
    })
  })

  it('keeps a tap made before the stored setting is read', async function () {
    await scoringPreferences.write('muter', { help: false, shown: 0 })

    const read = scoringPreferences.read
    let release = (): void => undefined
    const held = new Promise<void>(resolve => {
      release = resolve
    })
    scoringPreferences.read = async userId => {
      await held
      return await read(userId)
    }
    try {
      await scoring()
      await click(MUTE)
      release()
      await settle()
      expect(enabled.at(-1)).equals(false)
      expect(document.querySelector(`[aria-label="${UNMUTE}"]`)).not.equals(
        null
      )
      expect((await read('muter')).sound).equals(false)
    } finally {
      scoringPreferences.read = read
    }
  })

  it('keeps the speaker first in the header row, and the compact toast clear of it', async function () {
    await scoring()
    const speaker = document.querySelector(`[aria-label="${MUTE}"]`)
    const menu = document.querySelector('[aria-label="Open scoring menu"]')
    expect(speaker, 'speaker').not.equals(null)
    expect(
      speaker!.compareDocumentPosition(menu!) & Node.DOCUMENT_POSITION_FOLLOWING
    ).not.equals(0)
    const header = { x: 8, y: 8, width: 899, height: 48 }
    const toast = compactToastBounds(header, true)
    expect(toast.x).at.least(header.x + 56)
    expect(toast.x + toast.width).at.most(header.x + header.width - 56)
    const plain = compactToastBounds(header, false)
    expect(plain.x).equals(header.x)
    expect(plain.x + plain.width).at.most(header.x + header.width - 56)
  })
})

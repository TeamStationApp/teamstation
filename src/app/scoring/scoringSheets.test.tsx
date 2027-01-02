import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Text } from 'react-native'

import { TeamStationClient } from '../../common/api'
import type { ScoringAction } from '../../common/scoring/actions'
import { applyAction, ScoringSession } from '../../common/scoring/session'
import { userIdOfGumbo } from '../../common/userId'
import { pass, untilGone } from '../../test/easedIn'
import { candidate } from '../../test/fakeCandidateClient'
import { preferMotion } from '../../test/gameFormDom'
import { endModalAnimations, onPlatform } from '../../test/heldSheets'
import { measureBoxes } from '../../test/measureBoxes'
import { mintedRosterEntry } from '../../test/mintedRosterEntry'
import { leaveRosters } from '../../test/rosterSheet'
import { scoringSession } from '../../test/scoringSession'
import { softballGame } from '../../test/softballRules'
import {
  installSteadyClock,
  onSteadyClock,
  steadily
} from '../../test/steadyClock'
import { testCachingClient } from '../../test/testCachingClient'
import {
  createModalPresence,
  ModalPresenceProvider
} from '../components/modalPresence'
import { showRoute, useBrowserBack } from '../navigation/useAddressBar'
import { getTheme, ThemeProvider } from '../theme/ThemeContext'
import { addDevelopmentPlayer } from './developmentSession'
import { gameFixture } from './isUnscoredGame.test'
import { draftOfLocalPlayer, rosterPlayerBody } from './playerDraft'
import {
  RosterDrag as NativeDrag,
  RosterDragGroup as NativeGroup
} from './RosterDrag.native'
import { scoringPreferences } from './scoringPreferences'
import { ScoringScreen } from './ScoringScreen'
import { playerRef } from './scoringSelectors'
import { ScoringSheet } from './ScoringSheet'
import { memoryStore, type ScoringSource } from './scoringSource'
import { isPosition, type ScoringSessionState } from './scoringTypes'
let root: Root | undefined
/** What Add to Roster and Add as Pool Player sent, in order. */
const existingSent: unknown[] = []
let mountedClient: TeamStationClient | undefined
let openedGame: ScoringSession
let gameListeners: Set<() => void>
// eslint-disable-next-line @typescript-eslint/unbound-method
const getContext = HTMLCanvasElement.prototype.getContext
async function click(label: string): Promise<void> {
  const node = document
    .querySelectorAll<HTMLElement>(`[aria-label="${label}"]`)
    .item(document.querySelectorAll(`[aria-label="${label}"]`).length - 1)
  expect(node, label).not.equals(null)
  await act(async () => {
    node.click()
  })
}
async function keys(label: string, keys: string[]): Promise<void> {
  for (const key of keys)
    for (const type of ['keydown', 'keyup'])
      await act(async () => {
        document
          .querySelector(`[aria-label="${label}"]`)!
          .dispatchEvent(new window.KeyboardEvent(type, { key, bubbles: true }))
      })
}
async function drag(
  sourceSelector: string,
  targetId: string,
  cancel = false,
  after = false
): Promise<void> {
  const source = document.querySelector(sourceSelector)!
  // eslint-disable-next-line @typescript-eslint/unbound-method
  const original = HTMLElement.prototype.getBoundingClientRect
  HTMLElement.prototype.getBoundingClientRect = function () {
    const target = this.getAttribute('data-roster-target')
    const x = target == null ? 0 : target === targetId ? 200 : -1000
    return {
      x,
      y: 0,
      left: x,
      top: 0,
      right: x + 400,
      bottom: 800,
      width: 400,
      height: 800,
      toJSON: () => ({})
    }
  }
  try {
    for (const [type, x] of [
      ['pointerdown', 0],
      ['pointermove', 250],
      [cancel ? 'pointercancel' : 'pointerup', 250]
    ] as const) {
      await act(async () => {
        const event = new window.MouseEvent(type, {
          bubbles: true,
          button: 0,
          clientX: x,
          clientY: after ? 600 : 10
        })
        Object.defineProperty(event, 'pointerId', { value: 1 })
        source.dispatchEvent(event)
        await new Promise(resolve =>
          setTimeout(resolve, type === 'pointerdown' ? 520 : 20)
        )
      })
    }
  } finally {
    HTMLElement.prototype.getBoundingClientRect = original
  }
}
async function input(label: string, value: string): Promise<void> {
  const node = document.querySelector<HTMLInputElement>(
    `[aria-label="${label}"]`
  )!
  expect(node, label).not.equals(null)
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      'value'
    )!.set!.call(node, value)
    node.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
}
async function mount(
  prepare?: (session: ScoringSessionState) => void,
  onStoreWrite?: () => void,
  presence = createModalPresence(0)
): Promise<void> {
  HTMLCanvasElement.prototype.getContext = (() => null) as typeof getContext
  const client = testCachingClient()
  mountedClient = client
  client.game = async () => gameFixture
  client.roster = async () => []
  // These player-entry tests act as the roster manager of both teams.
  // Opponent-only guest permissions are exercised in the dedicated suite.
  client.myRoles = async () => ({
    teams: { away: ['scorekeeper'], home: ['scorekeeper'] },
    guardianOf: []
  })
  client.createGuestPlayer = async (_gameId, _side, player) =>
    mintedRosterEntry(player)
  client.createRosterPlayer = async (_teamId, player) =>
    mintedRosterEntry(player)
  client.rosterCandidates = async () => [
    candidate('Mookie Betts', { userId: 'usr_betts' }),
    candidate('Aaron Judge', { userId: 'usr_judge' })
  ]
  const betts = (): ReturnType<typeof mintedRosterEntry> =>
    mintedRosterEntry({
      firstName: 'Mookie',
      lastName: 'Betts',
      jersey: null,
      bats: 'right',
      throws: 'right',
      positions: []
    })
  client.addExistingRosterPlayer = async (teamId, body) => {
    existingSent.push({ roster: teamId, body })
    return { entry: betts(), noticeId: null }
  }
  client.addExistingGuest = async (gameId, side, body, teamId) => {
    existingSent.push({ guest: { gameId, side, teamId }, body })
    return { entry: betts(), noticeId: null }
  }
  const source: ScoringSource = {
    open: async () => {
      const session = scoringSession(gameFixture)
      prepare?.(session)
      const store = memoryStore()
      const save = store.save
      store.save = async (gameId, change) => {
        onStoreWrite?.()
        return await save(gameId, change)
      }
      openedGame = ScoringSession.start(store, 'g1', session)
      gameListeners = new Set()
      const subscribe = openedGame.subscribe.bind(openedGame)
      openedGame.subscribe = listener => {
        gameListeners.add(listener)
        const stop = subscribe(listener)
        return () => {
          gameListeners.delete(listener)
          stop()
        }
      }
      return openedGame
    }
  }
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(
      <ThemeProvider>
        <ModalPresenceProvider presence={presence}>
          <ScoringScreen
            client={client}
            gameId="g1"
            source={source}
            userId={12}
            onExit={() => undefined}
          />
        </ModalPresenceProvider>
      </ThemeProvider>
    )
  })
}
/** Waits for what `label` names to be on the page. */
async function untilThere(label: string): Promise<void> {
  const there = (): boolean =>
    document.querySelector(`[aria-label="${label}"]`) != null
  for (let turn = 0; turn < 200 && !there(); turn++) await pass(20)
  expect(there(), label).equals(true)
}
async function menu(label: string): Promise<void> {
  await click('Open scoring menu')
  await click(label)
}
async function unmountSheet(): Promise<void> {
  await act(async () => {
    root?.unmount()
  })
  root = undefined
  HTMLCanvasElement.prototype.getContext = getContext
}
/** Softball for nine from 0-0, where a spot nobody fills is an out. */
const NINE_AND_EMPTY = softballGame({ startCount: '0-0', fielders: 9 })

describe('scoring slide-up sheets', function () {
  /** Puts the machine's own clock back. */
  let restoreClock: (() => void) | undefined
  /**
   * Has the test's waits pass on the tests' steady clock, until it ends: a
   * drag holds its card half a second, which is then no part of the time the
   * test takes.
   */
  const steadyClock = (): void => {
    restoreClock = installSteadyClock()
  }
  afterEach(async () => {
    try {
      // Unmount portals before the root DOM hook clears their host elements.
      await unmountSheet()
    } finally {
      restoreClock?.()
      restoreClock = undefined
    }
  })
  it('opens a position’s sheet from a field tap on a position’s label, SF included, and never a runner’s', function () {
    // The guard the field's tap passes (`ScoringScreen`): a drawn SF needs
    // the field template softball brings, so only the guard is tested here.
    expect(isPosition('SF')).equals(true)
    expect(isPosition('SS')).equals(true)
    expect(isPosition('R1')).equals(false)
    expect(isPosition('defense-14')).equals(false)
  })
  it('keeps an override draft and its refusal visible when read-only arrives just before Apply', async function () {
    await mount()
    await menu('Overrides')
    await click('Balls 2')
    const apply = document.querySelector<HTMLElement>(
      '[aria-label="Apply Override"]'
    )!
    apply.addEventListener(
      'click',
      () => {
        Object.defineProperty(openedGame, 'readOnly', { get: () => true })
        for (const listener of gameListeners) listener()
      },
      { capture: true, once: true }
    )
    await act(async () => {
      apply.click()
    })
    expect(document.querySelector('[aria-label="Apply Override"]')).not.equals(
      null
    )
    expect(
      document
        .querySelector('[aria-label="Balls 2"]')
        ?.getAttribute('aria-checked')
    ).equals('true')
    expect(
      document.querySelector('[data-testid="Scoring sheet footer"]')
        ?.textContent
    ).includes('Scoring is read-only')
  })
  it('closes an override sheet only after the reducer accepts its draft', async function () {
    await mount()
    await menu('Overrides')
    await click('Balls 2')
    const before = openedGame.actions.length
    const apply = document.querySelector<HTMLElement>(
      '[aria-label="Apply Override"]'
    )!
    await act(async () => {
      apply.click()
      apply.click()
    })
    expect(openedGame.actions.length).equals(before + 1)
    expect(document.querySelector('[aria-label="Apply Override"]')).equals(null)
  })
  it("renames a corrected game-only player's account before saving the rosters", async function () {
    HTMLCanvasElement.prototype.getContext = (() => null) as typeof getContext
    const session = scoringSession(gameFixture)
    const id = session.liveData.boxscore.teams.away.players[0]
    const was = session.gameData.players[id]
    const guestUser = userIdOfGumbo(id)
    const calls: string[] = []
    const renames: unknown[] = []
    const client = testCachingClient()
    client.game = async () => ({
      ...gameFixture,
      guestPlayers: {
        away: [
          {
            ...mintedRosterEntry(rosterPlayerBody(draftOfLocalPlayer(was))),
            userId: guestUser,
            gumboId: id
          }
        ],
        home: []
      }
    })
    client.roster = async () => []
    client.myRoles = async () => ({
      teams: { away: ['scorekeeper'], home: ['scorekeeper'] },
      guardianOf: []
    })
    client.renameGuestPlayer = async (gameId, userId, name, gumboId) => {
      calls.push('rename')
      renames.push({ gameId, userId, name, gumboId })
      return mintedRosterEntry(
        rosterPlayerBody({ ...draftOfLocalPlayer(was), ...name })
      )
    }
    const store = memoryStore()
    const save = store.save
    store.save = async (gameId, change) => {
      calls.push('save')
      return await save(gameId, change)
    }
    const source: ScoringSource = {
      persistent: true,
      open: async () => ScoringSession.start(store, 'g1', session)
    }
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <ScoringScreen
            client={client}
            gameId="g1"
            source={source}
            userId={12}
            onExit={() => undefined}
          />
        </ThemeProvider>
      )
    })
    await menu('Set Team Rosters')
    await click('Roster')
    await act(async () => {
      document
        .querySelector<HTMLElement>('[aria-label*="game-only player"]')!
        .click()
    })
    await input('First Name', 'Jose')
    await click('Save Player')
    await click('Save Rosters')
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    expect(renames).deep.equals([
      {
        gameId: 'g1',
        userId: guestUser,
        name: {
          firstName: 'Jose',
          lastName: draftOfLocalPlayer(was).lastName
        },
        gumboId: id
      }
    ])
    // One rename, before the setup that shows the new name is saved.
    expect(calls[0]).equals('rename')
    expect(calls.filter(call => call === 'rename')).has.length(1)
    expect(calls).includes('save')
  })

  it('renames a guest another device added after the game opened, looking him up once, and saves the rosters', async function () {
    HTMLCanvasElement.prototype.getContext = (() => null) as typeof getContext
    const session = scoringSession(gameFixture)
    const id = session.liveData.boxscore.teams.away.players[0]
    const was = session.gameData.players[id]
    const guestUser = userIdOfGumbo(id)
    const calls: string[] = []
    const renames: unknown[] = []
    // The game as it opened lists no guest: another device adds him after.
    let added = false
    let reads = 0
    const client = testCachingClient()
    client.game = async () => {
      if (added) reads++
      return {
        ...gameFixture,
        guestPlayers: {
          away: added
            ? [
                {
                  ...mintedRosterEntry(
                    rosterPlayerBody(draftOfLocalPlayer(was))
                  ),
                  userId: guestUser,
                  gumboId: id
                }
              ]
            : [],
          home: []
        }
      }
    }
    client.roster = async () => []
    client.myRoles = async () => ({
      teams: { away: ['scorekeeper'], home: ['scorekeeper'] },
      guardianOf: []
    })
    client.renameGuestPlayer = async (gameId, userId, name, gumboId) => {
      calls.push('rename')
      renames.push({ gameId, userId, name, gumboId })
      return mintedRosterEntry(
        rosterPlayerBody({ ...draftOfLocalPlayer(was), ...name })
      )
    }
    const store = memoryStore()
    const save = store.save
    store.save = async (gameId, change) => {
      calls.push('save')
      return await save(gameId, change)
    }
    const source: ScoringSource = {
      persistent: true,
      open: async () => ScoringSession.start(store, 'g1', session)
    }
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <ScoringScreen
            client={client}
            gameId="g1"
            source={source}
            userId={12}
            onExit={() => undefined}
          />
        </ThemeProvider>
      )
    })
    added = true
    await menu('Set Team Rosters')
    await click('Roster')
    await act(async () => {
      document
        .querySelector<HTMLElement>('[aria-label*="game-only player"]')!
        .click()
    })
    await input('First Name', 'Jose')
    await click('Save Player')
    await click('Save Rosters')
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    expect(reads).equals(1)
    expect(renames).deep.equals([
      {
        gameId: 'g1',
        userId: guestUser,
        name: {
          firstName: 'Jose',
          lastName: draftOfLocalPlayer(was).lastName
        },
        gumboId: id
      }
    ])
    expect(calls[0]).equals('rename')
    expect(calls).includes('save')
    expect(document.body.textContent).not.includes('cannot be corrected here')
  })

  it('renames nobody for a game kept only on the device', async function () {
    let renamed = 0
    // eslint-disable-next-line @typescript-eslint/unbound-method
    const rename = TeamStationClient.prototype.renameGuestPlayer
    TeamStationClient.prototype.renameGuestPlayer = async () => {
      renamed++
      throw new Error('Not sent')
    }
    try {
      let saves = 0
      await mount(undefined, () => {
        saves++
      })
      await menu('Set Team Rosters')
      await click('Roster')
      await act(async () => {
        document
          .querySelector<HTMLElement>('[aria-label*="game-only player"]')!
          .click()
      })
      await input('First Name', 'Jose')
      await click('Save Player')
      await click('Save Rosters')
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 20))
      })
      expect(renamed).equals(0)
      expect(saves).greaterThan(0)
    } finally {
      TeamStationClient.prototype.renameGuestPlayer = rename
    }
  })

  it('adds an existing player to the roster and as a pool player through the client', async function () {
    existingSent.length = 0
    const restore = measureBoxes()
    try {
      await mount()
      await menu('Set Team Rosters')
      for (const [name, action] of [
        ['Mookie B', 'Add to Roster'],
        ['Aaron J', 'Add as Pool Player']
      ]) {
        // Nothing answers the screen's own requests here, which leaves the
        // client offline; the search is answered.
        await act(async () => {
          mountedClient!.offline = false
        })
        await click('Add Existing Player')
        await untilThere(`Choose ${name}`)
        // Somebody added already leaves the list once the sheet is back.
        if (name !== 'Mookie B') await untilGone('Choose Mookie B')
        await click(`Choose ${name}`)
        await click(action)
      }
      expect(existingSent).deep.equals([
        {
          roster: 'away',
          body: { userId: 'usr_betts', jersey: null, positions: [] }
        },
        {
          guest: { gameId: 'g1', side: 'away', teamId: 'away' },
          body: { userId: 'usr_judge', jersey: null, positions: [] }
        }
      ])
      await leaveRosters()
    } finally {
      restore()
    }
  })

  it('opens the rosters at once while the game is still being read again (U39)', async function () {
    HTMLCanvasElement.prototype.getContext = (() => null) as typeof getContext
    const session = scoringSession(gameFixture)
    const client = testCachingClient()
    client.game = async () => gameFixture
    client.roster = async () => []
    client.myRoles = async () => ({
      teams: { away: ['scorekeeper'], home: ['scorekeeper'] },
      guardianOf: []
    })
    client.gameLineups = async () => await new Promise(() => undefined)
    const store = memoryStore()
    const load = store.load
    let hold = false
    let reads = 0
    store.load = async gameId => {
      if (hold) {
        reads++
        return await new Promise(() => undefined)
      }
      return await load(gameId)
    }
    const source: ScoringSource = {
      persistent: true,
      open: async () => {
        const opened = ScoringSession.start(store, 'g1', session)
        return opened
      }
    }
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <ScoringScreen
            client={client}
            gameId="g1"
            source={source}
            userId={12}
            onExit={() => undefined}
          />
        </ThemeProvider>
      )
    })
    hold = true
    await menu('Set Team Rosters')
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    // The game's read behind the sheet has not come back.
    expect(reads).lessThan(2)
    expect(document.querySelector('[aria-label="Refreshing game"]')).equals(
      null
    )
    expect(document.querySelector('[aria-label="Save Rosters"]')).not.equals(
      null
    )
    // An edit and Save go through with the read still out. The scorekeeper's
    // Clear is the sheet's red, as the coach's is.
    await click('Lineup')
    const clearLineup = document.querySelector<HTMLElement>(
      '[aria-label="Clear Lineup"]'
    )!
    expect(
      window.getComputedStyle(clearLineup.firstElementChild!).color
    ).equals('rgb(248, 113, 113)')
    await click('Clear Lineup')
    await click('Save Rosters')
    expect(document.querySelector('[aria-label="Save Rosters"]')).equals(null)
  })

  it('names the teams inside the Away/Home pill and nowhere else', async function () {
    await mount()
    // The scoreboard behind the sheet names the teams too; the sheet adds each
    // name exactly once, inside the pill.
    const count = (name: string): number =>
      document.body.textContent!.split(name).length - 1
    const owls = count('Owls')
    const hawks = count('Hawks')
    await menu('Set Team Rosters')
    try {
      const captions = document.querySelector(
        '[data-testid="Roster selector captions"]'
      )!
      expect(captions.textContent).equals('AwayHome')
      expect(
        document.querySelector('[aria-label="Away Team"]')!.textContent
      ).equals('Owls')
      expect(
        document.querySelector('[aria-label="Home Team"]')!.textContent
      ).equals('Hawks')
      expect(count('Owls') - owls).equals(1)
      expect(count('Hawks') - hawks).equals(1)
      await click('Home Team')
      expect(count('Owls') - owls).equals(1)
      expect(count('Hawks') - hawks).equals(1)
    } finally {
      await leaveRosters()
    }
  })

  const card = (position: string): string =>
    `[data-roster-target="defense-${position}"]`
  it('writes the defense draft only after Save Rosters', async function () {
    steadyClock()
    let writes = 0
    await mount(undefined, () => {
      writes++
    })
    await menu('Set Team Rosters')
    await click('Defense')
    const originalWrites = writes
    await click('Clear P')
    await drag(
      '[data-roster-target="roster"] [data-roster-player="1"]',
      'defense-C'
    )
    await drag(
      '[data-roster-target="roster"] [data-roster-player="2"]',
      'defense-P'
    )
    expect(writes).equals(originalWrites)
    await click('Save Rosters')
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    expect(writes).greaterThan(originalWrites)
    const { P, C } = openedGame.state.liveData.boxscore.teams.away.defense
    expect([P, C], 'the pitcher and the catcher saved').deep.equals([2, 1])
  })
  it('opens on the defense just saved', async function () {
    steadyClock()
    await mount()
    await menu('Set Team Rosters')
    await click('Defense')
    // The pitcher and the catcher trade places.
    await drag(card('P'), 'defense-C')
    await click('Save Rosters')
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    await menu('Set Team Rosters')
    await click('Defense')
    expect(document.querySelector(card('P'))!.textContent).includes('Player 2')
    expect(document.querySelector(card('C'))!.textContent).includes('Player 1')
    await leaveRosters()
  })
  it('uses a compact roster shell', async function () {
    await mount()
    await menu('Set Team Rosters')
    expect(document.querySelector('[role="heading"]')?.textContent).not.equals(
      'Set Team Rosters'
    )
    expect(document.querySelectorAll('[aria-label="Cancel"]')).length(0)
    expect(document.querySelectorAll('[aria-label="Back"]')).length(1)
    expect(
      document.querySelector('[aria-label="Create Placeholder Player"]')
    ).equals(null)
    const footer = document.querySelector('[data-testid="Roster footer bar"]')!
    // One row: Back on the left, Save Rosters on the right.
    expect(footer.textContent).matches(/Back.*Save Rosters$/)
    await click('Defense')
    // Help on the field, rather than an instruction line.
    expect(document.body.textContent).not.includes(
      'Drag a player into position'
    )
    expect(document.querySelector('[aria-label="Defense help"]')).not.equals(
      null
    )
    expect(
      document.querySelector('[aria-label="Top-down baseball field"]')
    ).not.equals(null)
    expect(
      document.querySelectorAll('[data-roster-target^="defense-"]')
    ).length(9)
    const grid = document.querySelector<HTMLElement>(
      '[data-testid="Defense roster grid"]'
    )!
    expect(grid.style.flexDirection).equals('row')
    await leaveRosters()
  })
  it('drafts field assignment, replacement and clear', async function () {
    steadyClock()
    await mount()
    await menu('Set Team Rosters')
    await click('Defense')
    await act(async () => {
      document.querySelector('[data-roster-target="defense-P"]')!.dispatchEvent(
        new window.MouseEvent('pointerout', {
          bubbles: true,
          relatedTarget: document.body
        })
      )
    })
    await click('Clear P')
    const roster = (): string =>
      document.querySelector('[data-roster-target="roster"]')!.textContent!
    expect(roster()).includes('Player 1')
    await drag(
      '[data-roster-target="roster"] [data-roster-player="1"]',
      'defense-C'
    )
    expect(
      document.querySelector('[data-roster-target="defense-C"]')!.textContent
    ).includes('Player 1')
    expect(roster()).not.includes('#1 Player 1')
    expect(roster()).includes('Player 2')
    await click('Clear C')
    await drag(
      '[data-roster-target="roster"] [data-roster-player="2"]',
      'defense-P'
    )
    expect(
      document.querySelector('[data-roster-target="defense-P"]')!.textContent
    ).includes('Player 2')
  })
  it('keeps the drafted defense while the other team is shown', async function () {
    steadyClock()
    await mount()
    await menu('Set Team Rosters')
    await click('Defense')
    // The pitcher and the catcher trade places.
    await drag(card('P'), 'defense-C')
    await click('Home Team')
    await click('Away Team')
    expect(document.querySelector(card('P'))!.textContent).includes('Player 2')
  })
  it('drops the drafted defense on Cancel', async function () {
    steadyClock()
    await mount()
    await menu('Set Team Rosters')
    await click('Defense')
    await drag(card('P'), 'defense-C')
    expect(document.querySelector(card('P'))!.textContent).includes('Player 2')
    await leaveRosters()
    await menu('Set Team Rosters')
    await click('Defense')
    expect(
      document.querySelector('[data-roster-target="defense-P"]')!.textContent
    ).includes('Player 1')
    await leaveRosters()
  })
  /** The player id at a position, or null when it is empty. */
  const fielder = (position: string): string | null =>
    document
      .querySelector(`[data-roster-target="defense-${position}"]`)!
      .getAttribute('data-roster-player')
  /** Whether a card let go is on its way back to its place. */
  const goesBack = (): boolean =>
    document.querySelector('[data-testid="Roster returning card"]') != null
  it(
    'moves a fielder dragged to an empty position, swaps him with an occupied one, and clears on a tap (U32)',
    steadily(async () => {
      await mount()
      await menu('Set Team Rosters')
      await click('Defense')
      const pitcher = fielder('P')
      const catcher = fielder('C')
      const first = fielder('1B')
      expect(pitcher).not.equals(null)
      expect(catcher).not.equals(null)
      // Swap: the pitcher dropped on the catcher's spot trades places with him.
      await drag(card('P'), 'defense-C')
      expect(goesBack()).equals(false)
      expect(fielder('C')).equals(pitcher)
      expect(fielder('P')).equals(catcher)
      // Tap: first base empties and his man goes back to the roster.
      await click('Clear 1B')
      expect(fielder('1B')).equals(null)
      expect(
        document.querySelector(
          `[data-roster-target="roster"] [data-roster-player="${first}"]`
        )
      ).not.equals(null)
      // Move: the man now pitching, dropped on empty first, leaves P empty.
      await drag(card('P'), 'defense-1B')
      expect(fielder('1B')).equals(catcher)
      expect(fielder('P')).equals(null)
      expect(document.querySelector(card('P'))!.textContent).includes(
        'Unassigned'
      )
      // Dropped on his own spot nothing changes, and his card goes back.
      await drag(card('1B'), 'defense-1B')
      expect(goesBack()).equals(true)
      expect(fielder('1B')).equals(catcher)
      // A roster card dropped on an occupied spot replaces him.
      await drag(
        `[data-roster-target="roster"] [data-roster-player="${first}"]`,
        'defense-C'
      )
      expect(fielder('C')).equals(first)
      await leaveRosters()
    })
  )
  it('clears every position, the pitcher too, from the red Clear at the field’s top right (U34)', async function () {
    await mount()
    await menu('Set Team Rosters')
    await click('Defense')
    expect(
      document.querySelector('[data-testid="Defense roster header"]')
    ).equals(null)
    const clear = document.querySelector<HTMLElement>(
      '[aria-label="Clear Defense"]'
    )!
    expect(
      document.querySelector('[data-testid="Defensive field"]')!.contains(clear)
    ).equals(true)
    expect(clear.style.right).equals('4px')
    const label = clear.firstElementChild as HTMLElement
    const red = document.createElement('div')
    red.style.color = getTheme().scoringSurface.danger
    expect(window.getComputedStyle(label).color).equals(red.style.color)
    await click('Clear Defense')
    for (const position of ['P', 'C', '1B', '2B', '3B', 'SS', 'LF', 'CF', 'RF'])
      expect(fielder(position), position).equals(null)
    await leaveRosters()
  })
  it('adds placeholders through player entry while keeping additions in the roster draft', async function () {
    await mount()
    await menu('Set Team Rosters')
    await click('Create Player')
    const more = document.querySelector(
      '[aria-label="Save and Create Another Player"]'
    )!
    const placeholders = document.querySelector(
      '[aria-label="Create Placeholder Player"]'
    )!
    expect(more.compareDocumentPosition(placeholders) & 4).equals(4)
    await click('Create Placeholder Player')
    await click('Player count 3')
    await click('Create')
    // In the draft at once, while the sheet is still on its way out.
    expect(
      document.querySelector('[data-testid="Edit roster players"]')!.textContent
    ).includes('OWLS A')
    await untilGone('First Name')
    await click('Lineup')
    expect(
      document.querySelector('[data-roster-target="roster"]')!.textContent
    ).includes('OWLS A')
  })
  it('drops the placeholders with the rest of the draft', async function () {
    await mount()
    await menu('Set Team Rosters')
    await click('Create Player')
    await click('Create Placeholder Player')
    await click('Player count 3')
    await click('Create')
    await untilGone('First Name')
    expect(document.body.textContent).includes('OWLS A')
    await leaveRosters()
    await menu('Set Team Rosters')
    expect(
      document.querySelector('[data-testid="Edit roster players"]')!.textContent
    ).not.includes('OWLS A')
  })

  it('lists the roster by jersey number, numbers first and no number last, in both modes', async function () {
    // There before the player with a number: the list is not in this order.
    await mount(session => {
      addDevelopmentPlayer(session, 'away', 99, 'Amy Blank')
    })
    await menu('Set Team Rosters')
    await click('Create Player')
    await input('First Name', 'Zed')
    await input('Last Name', 'Ten')
    await input('Jersey Number', '10')
    await click('Create Player')
    await untilGone('First Name')
    // Each card's name, without its grip's three bars.
    const roster = (): string[] =>
      Array.from(
        document.querySelectorAll(
          '[data-roster-target="roster"] [data-roster-player]'
        )
      ).map(node => node.textContent!.replace('≡', '').trim())
    const inOrder = (rows: string[]): void => {
      const numbers = rows.map(row => /^#(\d+)/.exec(row)?.[1])
      const numbered = numbers.filter(number => number != null)
      expect(numbers.slice(0, numbered.length)).deep.equals(numbered)
      expect(numbered.map(Number)).deep.equals(
        [...numbered].map(Number).sort((a, b) => a - b)
      )
      expect(rows.at(-1)).includes('Amy')
    }
    await click('Lineup')
    const lineup = roster()
    inOrder(lineup)
    expect(lineup.findIndex(row => row.includes('Zed'))).equals(
      lineup.findIndex(row => row.startsWith('#10 '))
    )
    await click('Defense')
    inOrder(roster())
    expect(roster().every(row => lineup.includes(row))).equals(true)
  })

  /** The cues the device gave while `work` ran. */
  const cuesOf = async (work: () => Promise<void>): Promise<number> => {
    const vibration = Object.getOwnPropertyDescriptor(navigator, 'vibrate')
    let cues = 0
    Object.defineProperty(navigator, 'vibrate', {
      configurable: true,
      value: () => {
        cues++
        return false
      }
    })
    try {
      await work()
    } finally {
      if (vibration == null) delete (navigator as Partial<Navigator>).vibrate
      else Object.defineProperty(navigator, 'vibrate', vibration)
    }
    return cues
  }
  const slot = (index: number): string =>
    document.querySelector(`[data-roster-target="lineup-${index}"]`)!
      .textContent!
  it('moves a batter up and down from the keyboard, with no cue from the device', async function () {
    await mount()
    await menu('Set Team Rosters')
    await click('Lineup')
    const cues = await cuesOf(async () => {
      await keys('Reorder Player 9', [' ', 'ArrowUp', 'Enter'])
      expect(slot(7)).includes('Player 9')
      await keys('Reorder Player 9', [' ', 'ArrowDown', 'Enter'])
      expect(slot(8)).includes('Player 9')
    })
    expect(cues).equals(0)
  })
  it('puts a batter removed and added again last in the lineup', async function () {
    await mount()
    await menu('Set Team Rosters')
    await click('Lineup')
    await click('Remove Player 2')
    await click('Add Player 2 to Lineup')
    expect(slot(8)).includes('Player 2')
  })
  it('drops a move from the keyboard on Escape, and keeps the sheet open', async function () {
    await mount()
    await menu('Set Team Rosters')
    // The sheet hears no Escape until it has opened, which jsdom never ends.
    await act(async () => {
      endModalAnimations()
    })
    await click('Lineup')
    const cues = await cuesOf(async () => {
      // The last Space would put him down a place up, were he still in hand.
      await keys('Reorder Player 9', [' ', 'ArrowUp', 'Escape', ' '])
    })
    expect(document.querySelector('[aria-label="Save Rosters"]')).not.equals(
      null
    )
    expect(slot(8)).includes('Player 9')
    expect(cues).equals(0)
  })
  it('adds a created player at the end of the lineup, saved and undone in one', async function () {
    await mount()
    await menu('Set Team Rosters')
    await click('Lineup')
    await click('Create Player')
    await input('First Name', 'Alex')
    await input('Last Name', 'Rodriguez')
    await input('Jersey Number', '0')
    await click('Create Player')
    // Adding to the lineup puts him last there; the lineup is not sorted.
    await click('Add Alex R to Lineup')
    const last = Array.from(
      document.querySelectorAll(
        '[data-roster-target^="lineup-"][data-roster-player]'
      )
    ).at(-1)!
    expect(last.textContent).includes('Alex')
    const batters = (): number =>
      openedGame.state.liveData.boxscore.teams.away.battingOrder.length
    await click('Save Rosters')
    expect(batters(), 'the batters saved').equals(10)
    await click('Undo Set team roster')
    expect(batters(), 'the batters once undone').equals(9)
    expect(document.querySelector('[aria-label="Nothing to undo"]')).not.equals(
      null
    )
  })
  it('opens without a created player once he is undone', async function () {
    await mount()
    await menu('Set Team Rosters')
    await click('Create Player')
    await input('First Name', 'Alex')
    await input('Last Name', 'Rodriguez')
    await click('Create Player')
    expect(document.body.textContent).includes('Alex R')
    await click('Save Rosters')
    await click('Undo Set team roster')
    await menu('Set Team Rosters')
    expect(document.body.textContent).not.includes('Alex R')
    await leaveRosters()
  })
  it('edits the lineup of the other team alone', async function () {
    await mount()
    await menu('Set Team Rosters')
    await click('Home Team')
    await click('Lineup')
    await click('Remove Player 9')
    await click('Save Rosters')
    const { away, home } = openedGame.state.liveData.boxscore.teams
    expect(home.battingOrder, 'the batters of the other team').has.length(8)
    expect(away.battingOrder, 'the batters of the first').has.length(9)
  })
  it('commits a lineup and a defense edited together as one change, undone in one', async function () {
    await mount()
    await menu('Set Team Rosters')
    await click('Lineup')
    await click('Remove Player 9')
    await click('Defense')
    await click('Clear P')
    await click('Save Rosters')
    const { battingOrder, defense } =
      openedGame.state.liveData.boxscore.teams.away
    expect(battingOrder, 'the batters saved').has.length(8)
    expect(defense.P, 'the pitcher cleared').equals(null)
    await click('Undo Set team roster')
    expect(document.querySelector('[aria-label="Nothing to undo"]')).not.equals(
      null
    )
  })
  it('edits the defense of both teams, and commits them once with undo', async function () {
    await mount()
    await menu('Set Team Rosters')
    await click('Defense')
    await click('Clear P')
    expect(
      document
        .querySelector('[aria-label="Save Rosters"]')
        ?.getAttribute('aria-disabled')
    ).not.equals('true')
    await click('Home Team')
    expect(document.body.textContent).includes('Hawks')
    await click('Clear C')
    await click('Save Rosters')
    const { away, home } = openedGame.state.liveData.boxscore.teams
    expect(away.defense.P, 'the pitcher cleared').equals(null)
    expect(away.defense.C, 'the first team keeps its catcher').not.equals(null)
    expect(home.defense.C, 'the catcher of the other team cleared').equals(null)
    expect(
      document.querySelector('[aria-label="Undo Set team roster"]')
    ).not.equals(null)
    await click('Undo Set team roster')
    expect(document.querySelector('[aria-label="Nothing to undo"]')).not.equals(
      null
    )
  })
  it('inserts at row boundaries before the first pitch, adjusts existing indices, and styles numbered roster rows (U29)', async function () {
    steadyClock()
    await mount()
    await menu('Set Team Rosters')
    await click('Lineup')
    const lineup = (): number[] =>
      Array.from(
        document.querySelectorAll(
          '[data-roster-target^="lineup-"][data-roster-player]'
        )
      ).map(n => Number(n.getAttribute('data-roster-player')))
    await drag('[aria-label="Reorder Player 1"]', 'lineup-2', false, true)
    expect(lineup().slice(0, 3)).deep.equals([2, 3, 1])
    await drag('[aria-label="Reorder Player 1"]', 'lineup-0')
    expect(lineup().slice(0, 3)).deep.equals([1, 2, 3])
    await drag('[aria-label="Reorder Player 1"]', 'lineup-0', false, true)
    expect(lineup().slice(0, 3)).deep.equals([1, 2, 3])
    expect(
      document.querySelector('[data-roster-target="roster"]')!.textContent
    ).not.includes('#1 Player 1')
    await click('Defense')
    // The field names him by his short name, with no jersey, on one line or
    // two as the sheet's height allows.
    const pitcher = String(
      document.querySelector('[data-roster-target="defense-P"]')!.textContent
    )
    expect(pitcher).includes('Player 1')
    expect(pitcher).not.includes('#1')
    expect(
      document.querySelector('[data-roster-target="roster"]')!.textContent
    ).not.includes('#1 Player 1')
    await leaveRosters()
  })
  const lineupOrder = (): number[] =>
    Array.from(
      document.querySelectorAll(
        '[data-roster-target^="lineup-"][data-roster-player]'
      )
    ).map(n => Number(n.getAttribute('data-roster-player')))
  const benched = (id: number): boolean =>
    document.querySelector(
      `[data-roster-target="roster"] [data-roster-player="${id}"]`
    ) != null
  it('clears the lineup before the first pitch, every player back on the roster (U26)', async function () {
    await mount()
    await menu('Set Team Rosters')
    await click('Lineup')
    expect(lineupOrder()).deep.equals([1, 2, 3, 4, 5, 6, 7, 8, 9])
    expect(document.querySelector('[aria-label="Remove Player 1"]')).not.equals(
      null
    )
    await click('Clear Lineup')
    expect(lineupOrder()).deep.equals([])
    for (const id of [1, 2, 3, 4, 5, 6, 7, 8, 9])
      expect(benched(id), String(id)).equals(true)
    await leaveRosters()
  })
  it(
    'locks the lineup at the first pitch: no Clear or X, a bat on the slot due, replace and swap in place (U27, U28)',
    steadily(async () => {
      await mount(session => {
        // Player 9 sits; the leadoff man takes a ball.
        session.liveData.boxscore.teams.away.battingOrder.pop()
        Object.assign(
          session,
          applyAction(session, { type: 'pitch', call: 'B' }).state
        )
      })
      await menu('Set Team Rosters')
      await click('Lineup')
      expect(document.querySelector('[aria-label="Clear Lineup"]')).equals(null)
      expect(document.querySelector('[aria-label^="Remove Player"]')).equals(
        null
      )
      const bat = (): string | null =>
        document
          .querySelector('[data-testid="batIcon"]')!
          .closest('[data-roster-target]')!
          .getAttribute('data-roster-target')
      expect(bat()).equals('lineup-0')
      expect(
        document.querySelector('[data-roster-target="roster"]')!.textContent
      ).not.includes('Drop here to remove')
      // The roster column takes no lineup drop.
      await drag('[aria-label="Reorder Player 2"]', 'roster')
      expect(goesBack()).equals(true)
      // Nor does a slot take the man already in it.
      await drag('[aria-label="Reorder Player 2"]', 'lineup-1')
      expect(goesBack()).equals(true)
      expect(lineupOrder()).deep.equals([1, 2, 3, 4, 5, 6, 7, 8])
      // The bench player dropped on the second slot replaces him there.
      await drag(
        '[data-roster-target="roster"] [data-roster-player="9"]',
        'lineup-1'
      )
      expect(goesBack()).equals(false)
      expect(lineupOrder()).deep.equals([1, 9, 3, 4, 5, 6, 7, 8])
      expect(benched(2)).equals(true)
      expect(benched(9)).equals(false)
      // A lineup player dropped on another slot swaps with him; the bat stays
      // on the first slot, now Player 9's.
      await drag('[aria-label="Reorder Player 1"]', 'lineup-1')
      expect(lineupOrder()).deep.equals([9, 1, 3, 4, 5, 6, 7, 8])
      expect(bat()).equals('lineup-0')
      expect(
        document
          .querySelector('[data-testid="batIcon"]')!
          .getAttribute('aria-label')
      ).equals('Player 9 bats')
      // A late arrival still joins at the end of the order.
      await drag(
        '[data-roster-target="roster"] [data-roster-player="2"]',
        'lineup-end'
      )
      expect(lineupOrder()).deep.equals([9, 1, 3, 4, 5, 6, 7, 8, 2])
      await leaveRosters()
    })
  )
  it('draws empty spots, fills them, removes them, and leaves one mid-game', async function () {
    const slot = (index: number): string =>
      document.querySelector(`[data-roster-target="lineup-${index}"]`)
        ?.textContent ?? ''
    await mount(session => {
      session.gameData.rules = NINE_AND_EMPTY
      const { away } = session.liveData.boxscore.teams
      away.battingOrder = [1, -1, 3, -1, 5, 6, 7, 8, 9]
    })
    await menu('Set Team Rosters')
    await click('Lineup')
    expect(slot(1)).includes('2. Empty — automatic out')
    expect(slot(3)).includes('4. Empty — automatic out')
    // Added, a player takes the first empty spot.
    await click('Add Player 2 to Lineup')
    expect(slot(1)).includes('Player 2')
    // Dropped on one, he takes that one.
    await drag(
      '[data-roster-target="roster"] [data-roster-player="4"]',
      'lineup-3'
    )
    expect(slot(3)).includes('Player 4')
    expect(lineupOrder()).deep.equals([1, 2, 3, 4, 5, 6, 7, 8, 9])
    await click('Cancel')
  })

  it('gives a newcomer dropped at the end the first empty spot', async function () {
    await mount(session => {
      session.gameData.rules = NINE_AND_EMPTY
      const { away } = session.liveData.boxscore.teams
      away.battingOrder = [1, -1, 3, 4, 5, 6, 7, 8, 9]
    })
    await menu('Set Team Rosters')
    await click('Lineup')
    await drag(
      '[data-roster-target="roster"] [data-roster-player="2"]',
      'lineup-end'
    )
    expect(lineupOrder()).deep.equals([1, 2, 3, 4, 5, 6, 7, 8, 9])
    await click('Cancel')
  })

  it('takes an empty spot out before the first pitch, and leaves one after it', async function () {
    await mount(session => {
      session.gameData.rules = NINE_AND_EMPTY
      const { away } = session.liveData.boxscore.teams
      away.battingOrder = [1, 2, 3, -1, 5, 6, 7, 8, 9]
      // The home pitcher bats second, so the bat is not on his row.
      const { home } = session.liveData.boxscore.teams
      home.battingOrder = [11, 10, 12, 13, 14, 15, 16, 17, 18]
    })
    await menu('Set Team Rosters')
    await click('Lineup')
    await click('Remove empty spot 4')
    expect(lineupOrder()).deep.equals([1, 2, 3, 5, 6, 7, 8, 9])
    // Its card fades out, read by nobody.
    expect(
      document.querySelector(
        '[aria-label="Remove empty spot 4"]:not([aria-hidden="true"] *)'
      )
    ).equals(null)
    await click('Add Player 4 to Lineup')
    await click('Save Rosters')
    await click('Called Strike')
    await menu('Set Team Rosters')
    await click('Lineup')
    expect(document.querySelector('[aria-label="Remove empty spot 4"]')).equals(
      null
    )
    const fielders = (): string[] =>
      Array.from(
        document.querySelectorAll(
          '[data-roster-target^="defense-"][data-roster-player]'
        )
      ).map(node => node.getAttribute('data-roster-player')!)
    await click('Player 3 left the game with no substitute')
    expect(lineupOrder()).deep.equals([1, 2, 5, 6, 7, 8, 9, 4])
    expect(
      document.querySelector('[data-roster-target="lineup-2"]')!.textContent
    ).includes('3. Empty — automatic out')
    await click('Defense')
    expect(fielders()).includes('2')
    expect(fielders()).not.includes('3')
    // The pitcher of the side in the field leaves too: his spot is named.
    await click('Home Team')
    await click('Lineup')
    // Due up, but in the field: he may leave too.
    expect(
      document.querySelector(
        '[aria-label="Player 2 left the game with no substitute"]'
      )
    ).not.equals(null)
    await click('Player 1 left the game with no substitute')
    await click('Save Rosters')
    expect(
      document.querySelector('[aria-label="Undo Set team roster"]')
    ).not.equals(null)
    expect(document.body.textContent).includes('Assign a pitcher')
  })

  it('validates override fields and player collisions, then reconciles the chosen half', async function () {
    await mount()
    await menu('Overrides')
    await click('Balls 3')
    await click('Bottom')
    await click('Inning')
    const chooseWheel = async (value: string): Promise<void> => {
      const row = [
        ...document.querySelectorAll<HTMLElement>('[role="button"]')
      ].find(node => node.textContent === value)!
      await act(async () => {
        row.click()
      })
    }
    await chooseWheel('2')
    await click('Done')
    await click('Hawks score')
    await chooseWheel('5')
    await click('Done')
    await click('Owls score')
    await chooseWheel('4')
    await click('Done')
    await click('Outs 2')
    await click('Strikes 1')
    await click('Apply Override')
    expect(document.body.textContent).includes('Owls 4 · Hawks 5 · Bottom 2nd')
    await click('Undo Override game state')
    expect(document.body.textContent).includes('Owls 0 · Hawks 0 · Top 1st')
    await menu('Overrides')
    await click('Dismiss sheet')
  })
  it('controls device help and confirms half endings, while pending plays disable destructive sheets', async function () {
    await mount()
    await menu('Settings')
    await click('Toggle switch-hitter help')
    await click('Reset shown count')
    expect(await scoringPreferences.read('12')).deep.equals({
      help: false,
      shown: 0
    })
    await click('Done')
    await menu('End Half Inning')
    await click('Cancel')
    expect(document.body.textContent).includes('Top 1st')
    await menu('End Half Inning')
    await click('Confirm End Half Inning')
    expect(document.body.textContent).includes('Bottom 1st')
    await click('Undo End half inning')
    for (let pitch = 0; pitch < 3; pitch++) await click('Called Strike')
    await click('Open scoring menu')
    for (const label of ['Overrides', 'Set Team Rosters', 'End Half Inning'])
      expect(
        document
          .querySelector(`[aria-label="${label}"]`)
          ?.getAttribute('aria-disabled')
      ).equals('true')
    await click('Dismiss scoring menu')
    await menu('Settings')
    await click('Done')
    await menu('Exit Current Game')
    await click('Cancel')
  })
  it('ends one half for a second press while its sheet is leaving', async function () {
    await mount(undefined, undefined, createModalPresence(1000))
    await menu('End Half Inning')
    const confirm = document.querySelector<HTMLElement>(
      '[aria-label="Confirm End Half Inning"]'
    )!
    for (let press = 0; press < 2; press++) {
      expect(confirm.isConnected).equals(true)
      await act(async () => {
        confirm.click()
      })
    }
    expect(document.body.textContent).includes('Bottom 1st')
    expect(document.body.textContent).not.includes('Top 2nd')
  })
  it('saves the rosters once for a second press while their sheet is leaving', async function () {
    await mount(undefined, undefined, createModalPresence(1000))
    await menu('Set Team Rosters')
    await click('Lineup')
    await click('Remove Player 9')
    const save = document.querySelector<HTMLElement>(
      '[aria-label="Save Rosters"]'
    )!
    const rosters = (): number =>
      openedGame!.actions.filter(
        action => action.type === 'lineup' && action.kind === 'roster'
      ).length
    const before = rosters()
    for (let press = 0; press < 2; press++) {
      expect(save.isConnected).equals(true)
      await act(async () => {
        save.click()
      })
    }
    expect(rosters()).equals(before + 1)
  })
  /** The next batter's place in the rosters sheet's header. */
  const chooserPlace = (): HTMLElement =>
    document.querySelector<HTMLElement>('[data-testid="Roster next batter"]')!
  it('leaves no gap over the rosters with no next batter to choose', async function () {
    await mount()
    await menu('Set Team Rosters')
    await click('Lineup')
    const place = chooserPlace()
    expect(place.childElementCount).equals(0)
    expect(getComputedStyle(place).marginTop).oneOf(['', '0px'])
  })
  /** A game whose next batter is on first base. */
  const dueOnBase = (session: ScoringSessionState): void => {
    session.liveData.boxscore.teams.away.battingOrder = [1]
    session.liveData.linescore.offense.first = playerRef(session, 1)
    session.liveData.linescore.offense.batter = null
    session.liveData.plays.currentPlay = null
    session.awaitingBatter = {
      teamId: session.gameData.teams.away.id,
      dueIndex: 0,
      duePlayerId: 1
    }
  }
  it('repairs an occupied next batter explicitly through the roster sheet', async function () {
    await mount(dueOnBase)
    expect(document.body.textContent).includes('Next batter is on base')
    await menu('Set Team Rosters')
    await click('Lineup')
    // The chooser brings its own gap, which opens and closes with it.
    const place = chooserPlace()
    expect(getComputedStyle(place).marginTop).oneOf(['', '0px'])
    expect(
      [...place.querySelectorAll<HTMLElement>('*')].filter(
        node => getComputedStyle(node).paddingTop === '4px'
      ).length
    ).at.least(1)
    await click('Add Player 2 to Lineup')
    await click('Next batter Player 2')
    await click('Save Rosters')
    expect(
      document.querySelector('[aria-label*="Batter Player 2"]')
    ).not.equals(null)
    await click('Undo Set team roster')
    expect(document.body.textContent).includes('Next batter is on base')
  })
  it('offers no batter who is on base as an override', async function () {
    await mount(dueOnBase)
    await menu('Overrides')
    await click('Batter')
    const occupied = [
      ...document.querySelectorAll<HTMLElement>('[aria-label]')
    ].find(
      node =>
        node.getAttribute('aria-label')?.startsWith('1. Player 1') === true
    )!
    expect(occupied.getAttribute('aria-disabled')).equals('true')
    await click('Cancel')
    expect(
      document
        .querySelector('[aria-label="Apply Override"]')
        ?.getAttribute('aria-disabled')
    ).equals('true')
    await click('Cancel')
  })
  it('cancels roster pointer gestures and commits only a released drop', async function () {
    steadyClock()
    await mount()
    await menu('Set Team Rosters')
    await click('Lineup')
    await click('Remove Player 2')
    const source = document.querySelector<HTMLElement>(
      '[data-roster-target="roster"] [data-roster-player="2"]'
    )!
    const target = document.querySelector<HTMLElement>(
      '[data-roster-target="lineup-0"]'
    )!
    await drag(
      '[data-roster-target="roster"] [data-roster-player="2"]',
      'lineup-0',
      true
    )
    expect(target.textContent).includes('1. #1 Player 1')
    await drag(
      '[data-roster-target="roster"] [data-roster-player="2"]',
      'lineup-0'
    )
    expect(
      document.querySelector('[data-roster-target="lineup-0"]')!.textContent
    ).includes('1. #2 Player 2')
    expect(source.isConnected).equals(false)
    expect(
      document.querySelector(
        '[data-roster-target="roster"] [data-roster-player="2"]'
      )
    ).equals(null)
    await leaveRosters()
  })
  it('enters fielder selection from a tapped outcome and restores ready with Undo', async function () {
    await mount()
    await click('Swing in Play')
    await click('Single')
    expect(document.body.textContent).includes(
      'Tap or drag a player to where the ball was fielded.'
    )
    await click('Undo Single')
    expect(document.body.textContent).includes(
      '0 balls 0 strikes 0 outs · Pitches 0'
    )
  })
  it('mounts and cleans up the native gesture host', async function () {
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(
        <NativeGroup>
          <NativeDrag>
            <Text>Roster</Text>
          </NativeDrag>
        </NativeGroup>
      )
    })
    expect(host.textContent).equals('Roster')
  })
})

describe('ending the game from the menu', function () {
  afterEach(unmountSheet)
  it('confirms, stores the end, refuses further pitches, and undoes it', async function () {
    await mount()
    await menu('End Game')
    expect(document.body.textContent).includes(
      'End the game at Owls 0, Hawks 0?'
    )
    await click('Confirm End Game')
    expect(document.querySelector('[aria-label="Game over"]')).not.equals(null)
    await click('Ball')
    expect(document.body.textContent).includes('0 balls')
    await click('Undo End game')
    await untilGone('Game over')
    await click('Ball')
    expect(document.body.textContent).includes('1 balls')
  })

  it('keeps the pitches in a begun appearance and returns to the same count on Undo', async function () {
    await mount()
    await click('Ball')
    await menu('End Game')
    expect(document.body.textContent).includes(
      'The open at-bat is saved with its pitches.'
    )
    await click('Cancel')
    expect(openedGame.state.final).equals(false)
    await menu('End Game')
    await click('Confirm End Game')
    expect(openedGame.state.final).equals(true)
    expect(
      openedGame.state.liveData.plays.allPlays.at(-1)?.result.eventType
    ).equals('ts_at_bat_ended')
    await click('Undo End game')
    expect(openedGame.state.liveData.linescore.balls).equals(1)
  })

  it('leaves a batted ball before trajectory acceptance out of the book, then restores the drawn play', async function () {
    await mount()
    await click('Swing in Play')
    await click('Single')
    const before = [...openedGame.actions]
    await menu('End Game')
    expect(document.body.textContent).includes(
      'The pitch in play is left out of the book.'
    )
    await click('Confirm End Game')
    expect(openedGame.state.liveData.plays.allPlays).has.length(0)
    await click('Undo End game')
    expect(openedGame.actions).deep.equals(before)
    expect(document.body.textContent).includes(
      'Tap or drag a player to where the ball was fielded.'
    )
  })

  it('keeps an unanswered putout and its result when ending the game', async function () {
    await mount(game =>
      Object.assign(
        game,
        applyAction(game, {
          type: 'result',
          eventType: 'field_out',
          outBy: 'throw'
        }).state
      )
    )
    await menu('End Game')
    expect(document.body.textContent).includes(
      'The play is saved as Ground Out. What is still undecided is left undecided.'
    )
    await click('Confirm End Game')
    expect(
      openedGame.state.liveData.plays.allPlays.at(-1)?.result.eventType
    ).equals('field_out')
    expect(openedGame.state.liveData.linescore.outs).equals(0)
  })

  it('shows the same score it files after a confirmed home crossing on a partial relay', async function () {
    await mount(game => {
      for (const action of [
        { type: 'gameFlow', kind: 'placeRunner', base: '1B', runner: 6 },
        { type: 'gameFlow', kind: 'placeRunner', base: '3B', runner: 8 },
        { type: 'ballInPlay', contact: 'swing', fielder: 15 },
        { type: 'result', eventType: 'fielders_choice' },
        {
          type: 'fieldingPlay',
          fielders: [15],
          locations: [{ x: 0, z: -35 }],
          choiceCall: { runner: 8, to: 4, location: { x: 0, z: 0 } }
        }
      ] satisfies ScoringAction[]) {
        const applied = applyAction(game, action)
        expect(applied.problems).deep.equals([])
        Object.assign(game, applied.state)
      }
    })
    await menu('End Game')
    expect(document.body.textContent).includes(
      'End the game at Owls 1, Hawks 0?'
    )
    await click('Confirm End Game')
    expect(
      openedGame.state.liveData.plays.allPlays.at(-1)!.result.awayScore
    ).equals(1)
  })

  it('refuses confirmation when the game becomes read-only while the sheet is open', async function () {
    await mount()
    await menu('End Game')
    Object.defineProperty(openedGame, 'readOnly', { get: () => true })
    await click('Confirm End Game')
    expect(openedGame.state.final).equals(false)
    await act(async () => {
      for (const listener of gameListeners) listener()
    })
    expect(
      document
        .querySelector('[aria-label="Confirm End Game"]')
        ?.getAttribute('aria-disabled')
    ).equals('true')
  })

  it('requires exiting the roster and the tiebreaker’s sheet, and resumes the same tiebreaker choice on Cancel', async function () {
    // The menu is drawn while it fades out, and offers nothing by then.
    const offersEndGame = (): boolean =>
      [...document.querySelectorAll('[aria-label="End Game"]')].some(
        node => node.closest('[aria-hidden="true"]') == null
      )
    await mount()
    await menu('Set Team Rosters')
    expect(offersEndGame()).equals(false)
    await leaveRosters()
    await click('More')
    await click('Place a Runner (Tiebreaker)')
    // The question itself offers no End Game.
    expect(offersEndGame()).equals(false)
    await click('Place runner on base')
    await menu('End Game')
    await click('Cancel')
    expect(
      document.querySelector('[aria-label="Cancel runner placement"]')
    ).not.equals(null)
    await menu('End Game')
    await click('Confirm End Game')
    expect(openedGame.state.final).equals(true)
  })
})

describe('the animation switch in settings', function () {
  afterEach(unmountSheet)
  it('turns play animations off and back on', async function () {
    await mount()
    await menu('Settings')
    // A switch, which says whether it is on as a checkbox does.
    const checked = (): boolean | undefined =>
      document.querySelector<HTMLInputElement>(
        '[aria-label="Toggle play animations"]'
      )?.checked
    expect(checked()).equals(true)
    await click('Toggle play animations')
    expect(checked()).equals(false)
    expect((await scoringPreferences.read('12')).animations).equals(false)
    await click('Toggle play animations')
    expect(checked()).equals(true)
    await click('Done')
  })
})

describe('a sheet hidden while it stays open', function () {
  afterEach(unmountSheet)
  it('draws nothing while hidden, and its content again when shown', async function () {
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    const draw = async (hidden: boolean): Promise<void> => {
      await act(async () => {
        root!.render(
          <ThemeProvider>
            <ScoringSheet
              title="Swap Home and Away"
              hidden={hidden}
              onClose={() => undefined}
            >
              <Text>What the swap does</Text>
            </ScoringSheet>
          </ThemeProvider>
        )
      })
    }
    await draw(false)
    expect(document.body.textContent).includes('What the swap does')
    expect(document.querySelector('[aria-label="Cancel"]')).not.equals(null)
    await draw(true)
    expect(document.body.textContent).not.includes('What the swap does')
    expect(document.body.textContent).not.includes('Swap Home and Away')
    expect(document.querySelector('[aria-label="Cancel"]')).equals(null)
    await draw(false)
    expect(document.body.textContent).includes('What the swap does')
  })
})

describe('the room of a scroll bar in a sheet that grows', function () {
  let restore: () => void = () => undefined
  afterEach(async function () {
    await unmountSheet()
    restore()
    restore = () => undefined
  })
  for (const [name, barRoom, gutter, phone] of [
    ['is kept from the start where asked for', true, 'stable', false],
    ['is not kept otherwise', false, 'auto', false],
    ['is not kept on a phone', true, 'auto', true]
  ] as const)
    it(`${name}, and its bar shows`, async function () {
      if (phone) restore = onPlatform('ios')
      const host = document.createElement('div')
      document.body.appendChild(host)
      root = createRoot(host)
      await act(async () => {
        root!.render(
          <ThemeProvider>
            <ScoringSheet
              title="Settings"
              barRoom={barRoom}
              onClose={() => undefined}
            >
              <Text>A form</Text>
            </ScoringSheet>
          </ThemeProvider>
        )
      })
      const look = getComputedStyle(
        document.querySelector('[data-testid="Scoring sheet content"]')!
      )
      expect(look.getPropertyValue('scrollbar-gutter')).equals(gutter)
      expect(look.getPropertyValue('scrollbar-width')).not.equals('none')
      expect(look.getPropertyValue('overflow-y')).equals('auto')
    })
})

describe('the scoring screen’s sheets on their way out', function () {
  onSteadyClock()
  let restore: () => void = () => undefined
  afterEach(async () => {
    await unmountSheet()
    restore()
  })
  const wait = async (ms: number): Promise<void> => {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, ms))
    })
  }
  const panels = (): HTMLElement[] => [
    ...document.querySelectorAll<HTMLElement>('[data-testid="Scoring sheet"]')
  ]
  /** The modal around a panel, whose own style slides it. */
  const dead = (panel: HTMLElement): boolean => {
    for (
      let at: HTMLElement | null = panel;
      at != null && at !== document.body;
      at = at.parentElement
    )
      if (getComputedStyle(at).pointerEvents === 'none') return true
    return false
  }

  for (const [item, close] of [
    ['Settings', 'Done'],
    ['Overrides', 'Cancel'],
    ['Set Team Rosters', 'Back'],
    ['End Half Inning', 'Cancel'],
    ['End Game', 'Cancel'],
    ['Exit Current Game', 'Cancel']
  ])
    it(`draws ${item}, taking no taps, until it has slid down, and then opens the next`, async function () {
      restore = preferMotion(false)
      await mount(undefined, undefined, createModalPresence(50))
      // Something the exit would lose, or it asks nothing.
      if (item === 'Exit Current Game') await click('Ball')
      await menu(item)
      await wait(50)
      expect(panels()).has.length(1)
      const [panel] = panels()
      expect(dead(panel)).equals(false)
      await click(close)
      await wait(20)
      expect(panel.isConnected, 'still drawn').equals(true)
      expect(dead(panel), 'and dead').equals(true)
      await wait(400)
      expect(panel.isConnected).equals(false)
      await menu('Settings')
      await wait(50)
      expect(panels()).has.length(1)
      expect(dead(panels()[0])).equals(false)
    })

  it('takes the field’s notice away as the roster sheet opens, and brings it back once that has gone', async function () {
    restore = preferMotion(false)
    await mount(undefined, undefined, createModalPresence(50))
    Object.defineProperty(openedGame, 'problem', {
      get: () => 'the game was closed'
    })
    await act(async () => {
      for (const listener of gameListeners) listener()
    })
    await wait(300)
    const bars = (overSheet: boolean): HTMLElement[] =>
      [
        ...document.querySelectorAll<HTMLElement>(
          '[data-testid="scoringNotice"]'
        )
      ].filter(
        node => (node.closest('[aria-modal="true"]') != null) === overSheet
      )
    expect(bars(false)).has.length(1)
    await menu('Set Team Rosters')
    await wait(500)
    expect(bars(false), 'the field’s').has.length(0)
    expect(bars(true), 'the sheet’s').has.length(1)
    await click('Back')
    await wait(20)
    expect(bars(false), 'while the sheet slides').has.length(0)
    await wait(600)
    expect(bars(true)).has.length(0)
    expect(bars(false)).has.length(1)
  })

  it('opens the sheet asked for while another leaves once that has gone, at its full height', async function () {
    restore = preferMotion(false)
    await mount(undefined, undefined, createModalPresence(50))
    await menu('Settings')
    await wait(50)
    await click('Done')
    await menu('Set Team Rosters')
    expect(document.querySelector('[aria-label="Save Rosters"]')).equals(null)
    await wait(500)
    expect(document.querySelector('[aria-label="Save Rosters"]')).not.equals(
      null
    )
    expect(panels()).has.length(1)
    expect(panels()[0].style.transform).equals('translateY(0px)')
  })
})

describe('leaving the scorekeeper’s roster sheet with changes not saved', function () {
  onSteadyClock()
  let restore: () => void = () => undefined
  afterEach(async () => {
    await unmountSheet()
    restore()
  })
  /** In steps, since React draws what a step changed only as it ends. */
  const wait = async (ms: number): Promise<void> => {
    for (let left = ms; left > 0; left -= 50)
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, Math.min(left, 50)))
      })
  }
  /** Longer than the question, and then the sheet, take to go. */
  const GONE_MS = 1000
  const shown = (label: string): boolean =>
    [...document.querySelectorAll<HTMLElement>(`[aria-label="${label}"]`)].some(
      node =>
        getComputedStyle(node).pointerEvents !== 'none' &&
        node.closest('[aria-hidden="true"]') == null
    )
  const drawn = (label: string): boolean =>
    document.querySelector(`[aria-label="${label}"]`) != null
  const batters = (): number =>
    openedGame.state.liveData.boxscore.teams.away.battingOrder.length

  interface Screen {
    draw: (active: boolean) => Promise<void>
    leave: () => Promise<boolean>
    guards: () => number
    exits: () => number
    /** The away batters stored at each hand-off. */
    handedOff: number[]
  }
  /** The screen over a game kept on the server, its roster sheet open. */
  async function opened(
    prepare: (session: ScoringSession) => void = () => undefined
  ): Promise<Screen> {
    restore = preferMotion(false)
    HTMLCanvasElement.prototype.getContext = (() => null) as typeof getContext
    const client = testCachingClient()
    client.game = async () => gameFixture
    client.roster = async () => []
    const handedOff: number[] = []
    const source: ScoringSource = {
      persistent: true,
      open: async () => {
        openedGame = ScoringSession.start(
          memoryStore(),
          'g1',
          scoringSession(gameFixture)
        )
        const handOff = openedGame.handedOff.bind(openedGame)
        openedGame.handedOff = async () => {
          handedOff.push(batters())
          await handOff()
        }
        prepare(openedGame)
        return openedGame
      }
    }
    let leave: () => Promise<boolean> = async () => true
    let guards = 0
    let exits = 0
    const onBeforeLeave = (check: () => Promise<boolean>): (() => void) => {
      leave = check
      guards++
      return () => undefined
    }
    const presence = createModalPresence(50)
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    const draw = async (active: boolean): Promise<void> => {
      await act(async () => {
        root!.render(
          <ThemeProvider>
            <ModalPresenceProvider presence={presence}>
              <ScoringScreen
                client={client}
                gameId="g1"
                source={source}
                active={active}
                onExit={() => {
                  exits++
                }}
                onBeforeLeave={onBeforeLeave}
              />
            </ModalPresenceProvider>
          </ThemeProvider>
        )
      })
    }
    await draw(true)
    await wait(50)
    if (drawn('OK')) await click('OK')
    await menu('Set Team Rosters')
    await wait(500)
    return {
      draw,
      leave: async () => await leave(),
      guards: () => guards,
      exits: () => exits,
      handedOff
    }
  }
  /** Takes the last away batter out of the order. */
  async function edit(): Promise<void> {
    await click('Away Team')
    await click('Lineup')
    await wait(300)
    await act(async () => {
      ;[...document.querySelectorAll<HTMLElement>('[aria-label^="Remove "]')]
        .at(-1)!
        .click()
    })
    await wait(300)
    expect(shown('Cancel'), 'edited').equals(true)
  }
  /** Escape, once the modal in front has finished coming. */
  async function escape(): Promise<void> {
    await act(async () => {
      endModalAnimations()
    })
    await act(async () => {
      document.dispatchEvent(
        new window.KeyboardEvent('keyup', { key: 'Escape', bubbles: true })
      )
    })
    await wait(50)
  }
  /** Asks to leave, without waiting for the answer. */
  async function askToLeave(screen: Screen): Promise<{ answer?: boolean }> {
    const asked: { answer?: boolean } = {}
    await act(async () => {
      screen
        .leave()
        .then(answer => {
          asked.answer = answer
        })
        .catch(() => undefined)
    })
    await wait(50)
    return asked
  }

  it('closes on Escape with nothing changed, and leaves without asking', async function () {
    const screen = await opened()
    expect(await askToLeave(screen)).deep.equals({ answer: true })
    expect(drawn('Discard')).equals(false)
    await escape()
    expect(drawn('Discard')).equals(false)
    await wait(GONE_MS)
    expect(drawn('Save Rosters')).equals(false)
  })

  it('asks on Escape over a change: Keep editing keeps it, Discard drops it, the question going before the sheet', async function () {
    await opened()
    await edit()
    await escape()
    expect(shown('Discard')).equals(true)
    await escape()
    await wait(GONE_MS)
    expect(drawn('Discard'), 'kept by Escape').equals(false)
    expect(shown('Cancel')).equals(true)
    await escape()
    await click('Keep editing')
    await wait(GONE_MS)
    expect(shown('Cancel')).equals(true)
    await escape()
    await click('Discard')
    await wait(20)
    expect(shown('Discard'), 'going').equals(false)
    expect(shown('Save Rosters') || drawn('Save Rosters')).equals(true)
    await wait(GONE_MS)
    expect(drawn('Save Rosters')).equals(false)
    expect(batters()).equals(9)
    // Opened again, nothing of it is left.
    await menu('Set Team Rosters')
    await wait(500)
    await escape()
    expect(drawn('Discard')).equals(false)
  })

  it('saves from the question, and the sheet then goes', async function () {
    await opened()
    await edit()
    await escape()
    await click('Save')
    await wait(GONE_MS)
    expect(drawn('Save Rosters')).equals(false)
    expect(batters()).equals(8)
  })

  it('hands off what is scored before it asks and again after Save, and leaves once the sheet has gone', async function () {
    const screen = await opened()
    await edit()
    const guards = screen.guards()
    const asked = await askToLeave(screen)
    expect(shown('Discard')).equals(true)
    expect(screen.handedOff).deep.equals([9])
    await click('Save')
    await wait(220)
    // Saved, and the draft clean, with the sheet still sliding.
    expect(batters()).equals(8)
    expect(asked).deep.equals({})
    expect(screen.guards(), 'the same guard').equals(guards)
    await wait(GONE_MS)
    expect(drawn('Save Rosters')).equals(false)
    expect(asked).deep.equals({ answer: true })
    expect(screen.handedOff).deep.equals([9, 8])
  })

  it('leaves with nothing saved on Discard, and stays on Keep editing', async function () {
    const screen = await opened()
    await edit()
    const kept = await askToLeave(screen)
    await click('Keep editing')
    await wait(GONE_MS)
    expect(kept).deep.equals({ answer: false })
    expect(shown('Cancel')).equals(true)
    const left = await askToLeave(screen)
    await click('Discard')
    await wait(GONE_MS)
    expect(left).deep.equals({ answer: true })
    expect(batters()).equals(9)
    expect(drawn('Save Rosters')).equals(false)
  })

  it('answers a leave with the question Escape already asked', async function () {
    const screen = await opened()
    await edit()
    await escape()
    const asked = await askToLeave(screen)
    expect(asked).deep.equals({})
    await click('Discard')
    await wait(GONE_MS)
    expect(asked).deep.equals({ answer: true })
  })

  it('follows browser Back once it is saved, though the draft turns clean under the question', async function () {
    const routes: string[] = []
    function Observer(): null {
      useBrowserBack(route => {
        routes.push(route.name)
      })
      return null
    }
    showRoute({ name: 'scoreOptions', gameId: 'g1' }, true)
    showRoute({ name: 'scoreGame', gameId: 'g1' })
    await opened()
    await edit()
    const observer = createRoot(document.createElement('div'))
    await act(async () => {
      observer.render(<Observer />)
    })
    try {
      await act(async () => {
        const heard = new Promise(resolve => {
          window.addEventListener('popstate', resolve, { once: true })
        })
        window.history.back()
        await heard
      })
      await wait(50)
      expect(shown('Discard')).equals(true)
      expect(routes).deep.equals([])
      await click('Save')
      await wait(GONE_MS)
      expect(batters()).equals(8)
      // The page walks its history on a clock of its own.
      await act(async () => {
        for (let turn = 0; turn < 5000 && routes.length === 0; turn++)
          await new Promise(resolve => setImmediate(resolve))
      })
      expect(routes).deep.equals(['scoreOptions'])
    } finally {
      await act(async () => {
        observer.unmount()
      })
    }
  })

  it('shows the sheet over a player’s Settings to ask, and on Keep editing sends the question away, then the sheet', async function () {
    const screen = await opened()
    await edit()
    await screen.draw(false)
    await wait(GONE_MS)
    expect(shown('Save Rosters')).equals(false)
    const asked = await askToLeave(screen)
    expect(shown('Save Rosters'), 'the sheet first').equals(true)
    expect(drawn('Discard')).equals(false)
    await act(async () => {
      endModalAnimations()
    })
    await wait(20)
    expect(shown('Discard'), 'then the question').equals(true)
    await click('Keep editing')
    await wait(20)
    expect(asked).deep.equals({})
    expect(drawn('Save Rosters')).equals(true)
    await wait(GONE_MS)
    expect(asked).deep.equals({ answer: false })
    expect(shown('Save Rosters')).equals(false)
    // Back from Settings, the draft is there.
    await screen.draw(true)
    await wait(500)
    expect(shown('Cancel')).equals(true)
    // And from there again, saved.
    await screen.draw(false)
    await wait(GONE_MS)
    const left = await askToLeave(screen)
    // No `onShow` comes: the question does not wait for ever.
    await wait(300)
    await click('Save')
    await wait(GONE_MS)
    expect(left).deep.equals({ answer: true })
    expect(batters()).equals(8)
  })

  for (const when of [
    'is open',
    'has its Save out',
    'has gone and the sheet is closing'
  ])
    it(`does not leave when the screen is replaced while the question ${when}`, async function () {
      const screen = await opened()
      await edit()
      const asked = await askToLeave(screen)
      if (when !== 'is open')
        await click(when.includes('Save') ? 'Save' : 'Discard')
      if (when.includes('closing')) await wait(210)
      expect(asked).deep.equals({})
      await unmountSheet()
      await wait(GONE_MS)
      expect(asked).deep.equals({ answer: false })
    })

  /** The read behind the opening sheet, held until it finds the game read-only. */
  function heldRead(): {
    prepare: (session: ScoringSession) => void
    land: (readOnly: boolean) => Promise<void>
  } {
    let land: () => void = () => undefined
    let readOnly = false
    return {
      prepare: session => {
        const own = session.reload.bind(session)
        session.reload = async canAdopt => {
          await new Promise<void>(resolve => {
            land = resolve
          })
          session.reload = own
          return false
        }
        Object.defineProperty(session, 'readOnly', { get: () => readOnly })
      },
      land: async refused => {
        readOnly = refused
        await act(async () => {
          land()
        })
        readOnly = false
        await wait(20)
      }
    }
  }

  it('hides the question and stays when a read closes the sheet under it, and asks again the next time', async function () {
    const read = heldRead()
    const screen = await opened(read.prepare)
    await edit()
    const asked = await askToLeave(screen)
    expect(shown('Discard')).equals(true)
    await read.land(true)
    expect(shown('Discard')).equals(false)
    expect(asked).deep.equals({ answer: false })
    await wait(GONE_MS)
    expect(drawn('Save Rosters')).equals(false)
    // Nothing is left to ask about.
    expect(await askToLeave(screen)).deep.equals({ answer: true })
    await menu('Set Team Rosters')
    await wait(500)
    await edit()
    const again = await askToLeave(screen)
    await click('Discard')
    await wait(GONE_MS)
    expect(again).deep.equals({ answer: true })
    await menu('Exit Current Game')
    await wait(GONE_MS)
    expect(screen.exits()).equals(1)
  })

  /** The game as the open roster sheet was given it. */
  function gameOnScreen(): ScoringSession['state'] {
    interface Fiber {
      return: Fiber | null
      memoizedProps: { state?: { session?: ScoringSession['state'] } } | null
    }
    const footer = document.querySelector('[data-testid="Roster footer"]')!
    const key = Object.keys(footer).find(name =>
      name.startsWith('__reactFiber')
    )!
    let at: Fiber | null = (footer as unknown as Record<string, Fiber>)[key]
    while (at != null && at.memoizedProps?.state?.session == null)
      at = at.return
    return at!.memoizedProps!.state!.session!
  }

  /**
   * Has the rules refuse the order the editor accepted: the batter due is
   * found on base, as a play still landing could leave him. The function
   * returned takes him off it.
   */
  function refuseOrder(): () => void {
    const { gameData, liveData } = gameOnScreen()
    const { offense } = liveData.linescore
    const due = liveData.boxscore.teams.away.battingOrder[0]
    const { first } = offense
    offense.first = { id: due, fullName: gameData.players[due].fullName }
    return () => {
      offense.first = first
    }
  }
  const REFUSED = 'who is not already on base'
  const question = (): string =>
    document.querySelector('[data-testid="Unsaved changes"]')?.textContent ?? ''

  it('stays on a refused Save, the footer saying why, and asks again', async function () {
    const screen = await opened()
    await edit()
    const asked = await askToLeave(screen)
    const accept = refuseOrder()
    await click('Save')
    await wait(GONE_MS)
    expect(asked).deep.equals({ answer: false })
    expect(drawn('Discard')).equals(false)
    expect(shown('Cancel'), 'still edited').equals(true)
    expect(batters()).equals(9)
    expect(
      document.querySelector('[data-testid="Roster footer"]')!.textContent
    ).includes(REFUSED)
    accept()
    const again = await askToLeave(screen)
    expect(shown('Discard')).equals(true)
    expect(question(), 'why it was refused').includes(REFUSED)
    await click('Save')
    await wait(GONE_MS)
    expect(again).deep.equals({ answer: true })
    expect(batters()).equals(8)
  })

  it('asks again, saying why, when a Save asked over a player’s Settings is refused', async function () {
    const screen = await opened()
    await edit()
    await screen.draw(false)
    await wait(GONE_MS)
    const asked = await askToLeave(screen)
    await wait(300)
    expect(question()).includes('Discard').and.not.includes(REFUSED)
    const accept = refuseOrder()
    await click('Save')
    await wait(GONE_MS)
    expect(asked, 'not answered').deep.equals({})
    expect(shown('Discard'), 'asked again').equals(true)
    expect(drawn('Save Rosters'), 'over the sheet').equals(true)
    expect(question()).includes(REFUSED)
    expect(batters()).equals(9)
    accept()
    await screen.draw(false)
    await wait(300)
    // Still why the last one was refused, and Save may be tried again.
    expect(question()).includes(REFUSED)
    expect(
      document
        .querySelector('[aria-label="Save"]')!
        .getAttribute('aria-disabled')
    ).not.equals('true')
    await click('Save')
    await wait(GONE_MS)
    expect(asked).deep.equals({ answer: true })
    expect(batters()).equals(8)
    expect(drawn('Save Rosters')).equals(false)
  })

  it('leaves the next sheet free to open when a read closes one hidden under a player’s Settings', async function () {
    const read = heldRead()
    const screen = await opened(read.prepare)
    await edit()
    await screen.draw(false)
    await wait(GONE_MS)
    await read.land(true)
    await screen.draw(true)
    await wait(GONE_MS)
    expect(drawn('Save Rosters')).equals(false)
    await menu('Settings')
    await wait(500)
    expect(shown('Done')).equals(true)
  })
})

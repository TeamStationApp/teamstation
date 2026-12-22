import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Text } from 'react-native'

import { TeamStationClient } from '../../common/api'
import type { ScoringAction } from '../../common/scoring/actions'
import { applyAction, ScoringSession } from '../../common/scoring/session'
import { userIdOfGumbo } from '../../common/userId'
import { candidate } from '../../test/fakeCandidateClient'
import { measureBoxes } from '../../test/measureBoxes'
import { mintedRosterEntry } from '../../test/mintedRosterEntry'
import { scoringSession } from '../../test/scoringSession'
import { testCachingClient } from '../../test/testCachingClient'
import { getTheme, ThemeProvider } from '../theme/ThemeContext'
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
  onStoreWrite?: () => void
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
describe('scoring slide-up sheets', function () {
  // Unmount portals before the root DOM hook clears their host elements.
  afterEach(unmountSheet)
  it('opens a position’s sheet from a field tap on a position’s label, SF included, and never a runner’s', function () {
    // The guard the field's tap passes (`ScoringScreen`): a drawn SF needs
    // the field template softball brings, so only the guard is tested here.
    expect(isPosition('SF')).equals(true)
    expect(isPosition('EF')).equals(true)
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
    this.timeout(10000)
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
        await act(async () => {
          await new Promise(resolve => setTimeout(resolve, 20))
        })
        // Somebody added already is not listed again when the sheet reopens.
        expect(
          document.querySelector('[aria-label="Choose Mookie B"]') != null,
          name
        ).equals(name === 'Mookie B')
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
      await click('Cancel')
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
      await click('Cancel')
    }
  })

  it('writes the defense draft only after Save Rosters', async function () {
    this.timeout(10000)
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
    await menu('Set Team Rosters')
    await click('Defense')
    expect(
      document.querySelector('[data-roster-target="defense-P"]')!.textContent
    ).includes('Player 2')
    expect(
      document.querySelector('[data-roster-target="defense-C"]')!.textContent
    ).includes('Player 1')
    await click('Cancel')
  })
  it('uses a compact roster shell and drafts field assignment, replacement, clear and cancellation', async function () {
    this.timeout(10000)
    await mount()
    await menu('Set Team Rosters')
    expect(document.querySelector('[role="heading"]')?.textContent).not.equals(
      'Set Team Rosters'
    )
    expect(document.querySelectorAll('[aria-label="Cancel"]')).length(1)
    expect(
      document.querySelector('[aria-label="Create Placeholder Player"]')
    ).equals(null)
    const footer = document.querySelector('[data-testid="Roster footer"]')!
    // One row: Cancel on the left, Save Rosters on the right.
    expect(footer.textContent).matches(/^Cancel.*Save Rosters$/)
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
    await click('Home Team')
    await click('Away Team')
    expect(
      document.querySelector('[data-roster-target="defense-P"]')!.textContent
    ).includes('Player 2')
    await click('Cancel')
    await menu('Set Team Rosters')
    await click('Defense')
    expect(
      document.querySelector('[data-roster-target="defense-P"]')!.textContent
    ).includes('Player 1')
    await click('Cancel')
  })
  /** The player id at a position, or null when it is empty. */
  const fielder = (position: string): string | null =>
    document
      .querySelector(`[data-roster-target="defense-${position}"]`)!
      .getAttribute('data-roster-player')
  const card = (position: string): string =>
    `[data-roster-target="defense-${position}"]`
  it('moves a fielder dragged to an empty position, swaps him with an occupied one, and clears on a tap (U32)', async function () {
    this.timeout(10000)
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
    // Dropped on his own spot nothing changes.
    await drag(card('1B'), 'defense-1B')
    expect(fielder('1B')).equals(catcher)
    // A roster card dropped on an occupied spot replaces him.
    await drag(
      `[data-roster-target="roster"] [data-roster-player="${first}"]`,
      'defense-C'
    )
    expect(fielder('C')).equals(first)
    await click('Cancel')
  })
  it('clears every position, the pitcher too, from the red Clear at the field’s top right (U34)', async function () {
    this.timeout(10000)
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
    await click('Cancel')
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
    expect(document.querySelector('[aria-label="First Name"]')).equals(null)
    expect(
      document.querySelector('[data-roster-target="roster"]')!.textContent
    ).includes('OWLS A')
    await click('Cancel')
    await menu('Set Team Rosters')
    expect(
      document.querySelector('[data-roster-target="roster"]')!.textContent
    ).not.includes('OWLS A')
    await click('Cancel')
  })

  it('lists the roster by jersey number, numbers first and no number last, in both modes', async function () {
    await mount()
    await menu('Set Team Rosters')
    try {
      // Added out of order: the player with no number first.
      for (const [first, last, jersey] of [
        ['Amy', 'Blank', ''],
        ['Zed', 'Ten', '10']
      ]) {
        await click('Create Player')
        await input('First Name', first)
        await input('Last Name', last)
        if (jersey !== '') await input('Jersey Number', jersey)
        await click('Create Player')
      }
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
      const lineup = roster()
      inOrder(lineup)
      expect(lineup.findIndex(row => row.includes('Zed'))).equals(
        lineup.findIndex(row => row.startsWith('#10 '))
      )
      await click('Defense')
      inOrder(roster())
      expect(roster().every(row => lineup.includes(row))).equals(true)
      await click('Lineup')
      // Adding to the lineup puts him last there; the lineup is not sorted.
      await click('Add Zed T to Lineup')
      const last = Array.from(
        document.querySelectorAll(
          '[data-roster-target^="lineup-"][data-roster-player]'
        )
      ).at(-1)!
      expect(last.textContent).includes('Zed')
    } finally {
      await click('Cancel')
    }
  })

  it('edits both lineups and defense, adds created players and commits once with undo', async function () {
    await mount()
    await menu('Set Team Rosters')
    await click('Remove Player 2')
    await click('Add Player 2 to Lineup')
    const vibration = Object.getOwnPropertyDescriptor(navigator, 'vibrate')
    let keyboardCues = 0
    Object.defineProperty(navigator, 'vibrate', {
      configurable: true,
      value: () => {
        keyboardCues++
        return false
      }
    })
    try {
      await keys('Reorder Player 2', [' ', 'ArrowUp', 'Escape'])
      expect(document.querySelector('[aria-label="Save Rosters"]')).not.equals(
        null
      )
      expect(
        document.querySelector('[data-roster-target="lineup-8"]')!.textContent
      ).includes('Player 2')
      await keys('Reorder Player 2', [' ', 'ArrowUp', 'Enter'])
      await keys('Reorder Player 2', [' ', 'ArrowDown', 'Enter'])
      expect(keyboardCues).equals(0)
    } finally {
      if (vibration == null) delete (navigator as Partial<Navigator>).vibrate
      else Object.defineProperty(navigator, 'vibrate', vibration)
    }
    await click('Create Player')
    await input('First Name', 'Alex')
    await input('Last Name', 'Rodriguez')
    await click('Create Player')
    await click('Add Alex R to Lineup')
    await click('Defense')
    await click('Clear P')
    expect(
      document
        .querySelector('[aria-label="Save Rosters"]')
        ?.getAttribute('aria-disabled')
    ).not.equals('true')
    await drag(
      '[data-roster-target="roster"] [data-roster-player="1"]',
      'defense-P'
    )
    await click('Home Team')
    expect(document.body.textContent).includes('Hawks')
    await click('Lineup')
    await click('Remove Player 9')
    await click('Away Team')
    await click('Save Rosters')
    expect(
      document.querySelector('[aria-label="Undo Set team roster"]')
    ).not.equals(null)
    await click('Undo Set team roster')
    await menu('Set Team Rosters')
    expect(document.body.textContent).not.includes('Alex R')
    await click('Cancel')
    expect(document.querySelector('[aria-label="Nothing to undo"]')).not.equals(
      null
    )
  })
  it('inserts at row boundaries before the first pitch, adjusts existing indices, and styles numbered roster rows (U29)', async function () {
    this.timeout(5000)
    await mount()
    await menu('Set Team Rosters')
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
    await click('Cancel')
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
    await click('Cancel')
  })
  it('locks the lineup at the first pitch: no Clear or X, a bat on the slot due, replace and swap in place (U27, U28)', async function () {
    this.timeout(8000)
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
    expect(document.querySelector('[aria-label^="Remove Player"]')).equals(null)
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
    expect(lineupOrder()).deep.equals([1, 2, 3, 4, 5, 6, 7, 8])
    // The bench player dropped on the second slot replaces him there.
    await drag(
      '[data-roster-target="roster"] [data-roster-player="9"]',
      'lineup-1'
    )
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
    await click('Cancel')
  })
  it('draws empty spots, fills them, removes them, and leaves one mid-game', async function () {
    this.timeout(8000)
    const softball = (session: ScoringSessionState): void => {
      const held = session.gameData.rules
      session.gameData.rules = {
        ...held,
        rules: { ...held.rules, shortLineup: 'automaticOut' }
      }
    }
    const slot = (index: number): string =>
      document.querySelector(`[data-roster-target="lineup-${index}"]`)
        ?.textContent ?? ''
    await mount(session => {
      softball(session)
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
    this.timeout(8000)
    await mount(session => {
      const held = session.gameData.rules
      session.gameData.rules = {
        ...held,
        rules: { ...held.rules, shortLineup: 'automaticOut' }
      }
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
    this.timeout(8000)
    await mount(session => {
      const held = session.gameData.rules
      session.gameData.rules = {
        ...held,
        rules: { ...held.rules, shortLineup: 'automaticOut' }
      }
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
  it('repairs an occupied next batter explicitly through the roster sheet', async function () {
    await mount(session => {
      session.liveData.boxscore.teams.away.battingOrder = [1]
      session.liveData.linescore.offense.first = playerRef(session, 1)
      session.liveData.linescore.offense.batter = null
      session.liveData.plays.currentPlay = null
      session.awaitingBatter = {
        teamId: session.gameData.teams.away.id,
        dueIndex: 0,
        duePlayerId: 1
      }
    })
    expect(document.body.textContent).includes('Next batter is on base')
    await menu('Set Team Rosters')
    await click('Add Player 2 to Lineup')
    await click('Next batter Player 2')
    await click('Save Rosters')
    expect(
      document.querySelector('[aria-label*="Batter Player 2"]')
    ).not.equals(null)
    await click('Undo Set team roster')
    expect(document.body.textContent).includes('Next batter is on base')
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
    await mount()
    await menu('Set Team Rosters')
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
    await click('Cancel')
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
    expect(document.querySelector('[aria-label="Game over"]')).equals(null)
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

  it('requires exiting the roster and resumes the same tiebreaker choice on Cancel', async function () {
    await mount()
    await menu('Set Team Rosters')
    expect(document.querySelector('[aria-label="End Game"]')).equals(null)
    await click('Cancel')
    await click('More')
    await click('Place a Runner (Tiebreaker)')
    await click('End Game')
    expect(
      document.querySelector('[aria-label="Place runner on base"]')
    ).equals(null)
    await click('Cancel')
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

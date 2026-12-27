import { expect } from 'chai'
import { afterEach, before, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { Platform } from 'react-native'

import { type RosterEntry, TeamStationClient } from '../../common/api'
import { HttpError } from '../../common/errors'
import type { GameSocket, GameSocketEvent } from '../../common/gameSocket'
import type { ScoringAction } from '../../common/scoring/actions'
import type { StoredGame } from '../../common/scoring/session'
import { mount, press, settle, text, unmount } from '../../test/gameFormDom'
import { editsBetween, LIVE_READ, liveGames } from '../../test/playsLive'
import {
  finalGame,
  importedThenScoredGame,
  inProgressCut,
  inProgressGame,
  REPLAY_TEAMS,
  replayActions,
  replaySetup,
  scored
} from '../../test/replayGameFixture'
import { tsBallpark } from '../theme/tsBallpark'
import { PlaysTab, samePlain, SHUT_MS, summaryText } from './PlaysTab'
import { REREAD_FIRST_MS } from './usePlays'

const game = {
  id: 'gam_plays',
  status: 'final',
  nonMemberView: false,
  awayTeamId: REPLAY_TEAMS.away.id,
  homeTeamId: REPLAY_TEAMS.home.id,
  awayTeamName: REPLAY_TEAMS.away.name,
  homeTeamName: REPLAY_TEAMS.home.name
}

/** The fields of a roster line the tab reads; the rest it never looks at. */
function rosterEntry(gumboId: number, avatarUrl: string | null): RosterEntry {
  return {
    userId: `usr_${gumboId}`,
    gumboId,
    shortName: `Player ${gumboId}`,
    avatarUrl
  } as unknown as RosterEntry
}

function clientFor(
  stored: () => Promise<StoredGame>,
  rosters: Record<string, () => Promise<RosterEntry[]>> = {}
): { client: TeamStationClient; reads: string[] } {
  const client = new TeamStationClient({ baseUrl: '/api/v1' })
  const reads: string[] = []
  client.gameEvents = async gameId => {
    reads.push(gameId)
    return await stored()
  }
  client.roster = async teamId => await (rosters[teamId] ?? (async () => []))()
  return { client, reads }
}

function line(atBatIndex: number): HTMLElement {
  const found = document.querySelector<HTMLElement>(
    `[data-testid="plays-line-${atBatIndex}"]`
  )
  if (found == null) throw new Error(`no line ${atBatIndex}`)
  return found
}

function lineButton(atBatIndex: number): HTMLElement | null {
  return line(atBatIndex).querySelector<HTMLElement>('[role="button"]')
}

async function tap(atBatIndex: number): Promise<void> {
  const button = lineButton(atBatIndex)
  expect(button, `line ${atBatIndex}`).not.equals(null)
  await act(async () => {
    button!.click()
  })
}

function pitchesOf(atBatIndex: number): HTMLElement[] {
  return [
    ...line(atBatIndex).querySelectorAll<HTMLElement>(
      '[data-testid="plays-pitch"]'
    )
  ]
}

/** The stored plays, read loosely as the tests poke into them. */
type Loose = Record<string, any>
function playsOf(game: StoredGame): Loose[] {
  return game.plays
}

/** A colour as the page computes it, to compare with what was drawn. */
function colorFor(value: string): string {
  const probe = document.createElement('span')
  probe.style.color = value
  document.body.appendChild(probe)
  const computed = getComputedStyle(probe).color
  probe.remove()
  return computed
}

function colorOf(node: HTMLElement): string {
  return getComputedStyle(node).color
}

function testIds(prefix: string): string[] {
  return [...document.querySelectorAll('[data-testid]')]
    .map(node => node.getAttribute('data-testid')!)
    .filter(id => id.startsWith(prefix))
}

describe('samePlain', () => {
  it('compares plain data by value', () => {
    expect(
      samePlain(
        { a: [1, { b: 'x' }], c: null },
        { a: [1, { b: 'x' }], c: null }
      )
    ).equals(true)
    expect(samePlain({ a: [1, { b: 'x' }] }, { a: [1, { b: 'y' }] })).equals(
      false
    )
    expect(samePlain({ a: 1 }, { a: 1, b: undefined })).equals(false)
    expect(samePlain([1, 2], { 0: 1, 1: 2 })).equals(false)
    expect(samePlain(null, {})).equals(false)
  })
})

describe('the Plays tab stream', function () {
  this.timeout(20000)
  let final: StoredGame
  let mixed: StoredGame
  let live: StoredGame
  before(async () => {
    final = await finalGame()
    mixed = await importedThenScoredGame()
    live = await inProgressGame()
  })
  afterEach(unmount)

  it('renders the halves in order, each line oldest first, and a summary closing each half', async () => {
    const { client, reads } = clientFor(async () => final)
    await mount(
      <PlaysTab
        client={client}
        game={game}
        signedIn
        onSignIn={() => undefined}
      />
    )
    expect(reads).deep.equals(['gam_plays'])
    const halves = testIds('plays-half-')
    expect(halves[0]).equals('plays-half-top-1')
    expect(halves[1]).equals('plays-half-bottom-1')
    expect(text()).includes('Top 1st')
    expect(text()).includes(REPLAY_TEAMS.away.name)
    // Every half of a final game has ended, so every one has a summary.
    expect(testIds('plays-summary-')).length(halves.length)
    expect(text()).includes('Runs: ')
    expect(text()).includes('Left on base: ')
    const indexes = testIds('plays-line-').map(id => Number(id.slice(11)))
    expect(indexes).deep.equals([...indexes].sort((a, b) => a - b))
    // A line: its result pill, the outs in red only where an out was made,
    // the fielders; a scoring play its score.
    expect(testIds('plays-outcome').length).greaterThan(0)
    expect(text()).includes('Juan Soto walks.')
    expect(text()).not.includes('Juan Soto walks. 0 outs')
    // The outs are a line of their own, after the play.
    const outs = document.querySelectorAll('[data-testid="plays-outs"]')
    expect(outs[0].textContent).equals('1 out')
    expect(outs[0].previousElementSibling?.textContent).match(/strikes out\.$/)
    expect(text()).includes('(P)')
    expect(text()).not.includes('Pitcher: ')
    const scoring = document.querySelectorAll('[data-testid="plays-scoring"]')
    expect(scoring.length).greaterThan(0)
    expect(scoring[0].textContent).match(
      new RegExp(
        `${REPLAY_TEAMS.away.name} \\d+, ${REPLAY_TEAMS.home.name} \\d+`
      )
    )
    // No marker: the score says it, the side that scored set apart.
    expect(scoring[0].getAttribute('aria-label')).match(/^Scoring play: /)
    expect(scoring[0].children.length).equals(2)
  })

  it('draws a lineup change as a line of its own, the lead in bold, and the side that scored in green', async () => {
    const { client } = clientFor(async () => final)
    await mount(
      <PlaysTab
        client={client}
        game={game}
        signedIn
        onSignIn={() => undefined}
      />
    )
    // A stored change: its icon tile, its grey label, then its sentence.
    const changes = testIds('plays-change-')
    expect(changes.length).greaterThan(0)
    const change = document.querySelector<HTMLElement>(
      `[data-testid="${changes[0]}"]`
    )!
    expect(change.querySelector('[data-testid="emblem"]')).not.equals(null)
    expect(change.querySelector('[data-testid="plays-pitch"]')).equals(null)
    const label = [...change.querySelectorAll<HTMLElement>('div, span')].find(
      node =>
        node.childElementCount === 0 &&
        node.textContent !== '' &&
        node.closest('[data-testid="emblem"]') == null
    )!
    expect(colorOf(label)).equals(colorFor(tsBallpark.secondaryTextColor))
    expect(
      changes.some(id =>
        document
          .querySelector(`[data-testid="${id}"]`)!
          .textContent!.includes('Stanton')
      )
    ).equals(true)
    // The lead: the batter's sentence in bold, the runners after it regular.
    const leads = [...document.querySelectorAll<HTMLElement>('span')].filter(
      span =>
        getComputedStyle(span).fontWeight === '700' &&
        span.parentElement != null &&
        span.parentElement.textContent!.startsWith(span.textContent!) &&
        span.parentElement.textContent!.length > span.textContent!.length &&
        span.parentElement.closest('[data-testid^="plays-line-"]') != null
    )
    expect(leads.length).greaterThan(0)
    expect(leads[0].textContent).match(/\.$/)
    expect(getComputedStyle(leads[0].parentElement!).fontWeight).not.equals(
      '700'
    )
    // The side that scored is green: the away side in a top half, the home
    // side in a bottom half.
    const green = colorFor(tsBallpark.playsScoredColor)
    for (const [half, side] of [
      ['top', 0],
      ['bottom', 1]
    ] as const) {
      const scoring = [
        ...document.querySelectorAll<HTMLElement>(
          `[data-testid^="plays-half-${half}-"] [data-testid="plays-scoring"]`
        )
      ]
      expect(scoring.length, half).greaterThan(0)
      const sides = [...scoring[0].children] as HTMLElement[]
      expect(colorOf(sides[side]), half).equals(green)
      expect(colorOf(sides[1 - side]), half).not.equals(green)
    }
  })

  it('draws a lineup change made during an at-bat above it, as a line of its own', async () => {
    const { client } = clientFor(async () => live)
    await mount(
      <PlaysTab
        client={client}
        game={{ ...game, status: 'inProgress' }}
        signedIn
        onSignIn={() => undefined}
      />
    )
    const ids = [...document.querySelectorAll('[data-testid]')]
      .map(node => node.getAttribute('data-testid')!)
      .filter(
        id => id.startsWith('plays-change-') || id.startsWith('plays-line-')
      )
    const last = ids[ids.length - 1]
    expect(last.startsWith('plays-line-'), last).equals(true)
    // The move to center is lifted above the at-bat it came in.
    expect(ids[ids.length - 2].startsWith('plays-change-')).equals(true)
    const change = document.querySelector<HTMLElement>(
      `[data-testid="${ids[ids.length - 2]}"]`
    )!
    expect(change.textContent).includes('Stanton')
    expect(change.querySelector('[data-testid="emblem"]')).not.equals(null)
    expect(line(Number(last.slice(11))).textContent).not.includes('Stanton')
  })

  it('draws the stream afresh after a sign out and back in, with nothing opening into place', async () => {
    const { client } = clientFor(async () => live)
    let sign: (signedIn: boolean) => void = () => undefined
    function Host(): React.ReactElement {
      const [signedIn, setSignedIn] = React.useState(true)
      sign = setSignedIn
      return (
        <PlaysTab
          client={client}
          game={{ ...game, status: 'inProgress' }}
          signedIn={signedIn}
          onSignIn={() => undefined}
        />
      )
    }
    const hidden = (): HTMLElement[] =>
      [
        ...document.querySelectorAll<HTMLElement>(
          '[data-testid="plays-stream"] *'
        )
      ].filter(
        node =>
          node.style.opacity === '0' ||
          // jsdom lays nothing out, so a pitch list never measures its
          // height; any other box at none is one opening into place.
          (node.style.height === '0px' &&
            node.querySelector('[data-testid^="plays-rows-"]') == null)
      )
    await mount(<Host />)
    expect(testIds('plays-line-').length).greaterThan(0)
    expect(hidden()).length(0)
    await act(async () => {
      sign(false)
    })
    await settle()
    expect(testIds('plays-line-')).length(0)
    await act(async () => {
      sign(true)
    })
    await settle()
    expect(testIds('plays-line-').length).greaterThan(0)
    expect(hidden()).length(0)
  })

  it('opens a line into its pitches and closes it again', async () => {
    const { client } = clientFor(async () => final)
    await mount(
      <PlaysTab
        client={client}
        game={game}
        signedIn
        onSignIn={() => undefined}
      />
    )
    const first = playsOf(final).find(play => play.playEvents.length > 1)!
    const index = first.about.atBatIndex
    expect(pitchesOf(index)).length(0)
    expect(lineButton(index)!.getAttribute('aria-expanded')).equals('false')
    await tap(index)
    const pitches = pitchesOf(index)
    expect(pitches.length).greaterThan(0)
    expect(pitches[0].textContent).match(/^1/)
    expect(pitches[0].textContent).match(/\d-\d/)
    expect(pitches.at(-1)!.textContent).not.match(/\d-\d/)
    expect(lineButton(index)!.getAttribute('aria-expanded')).equals('true')
    await tap(index)
    expect(lineButton(index)!.getAttribute('aria-expanded')).equals('false')
    // The pitches stay drawn while they shut, then go.
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, SHUT_MS + 150))
    })
    expect(pitchesOf(index)).length(0)
  })

  it('shows speed, pitch type and the exit velocity of the in-play pitch', async () => {
    const clocked = structuredClone(final)
    const play = playsOf(clocked).find(one =>
      (one.playEvents as Loose[]).some(
        (event: Loose) => event.details?.isInPlay === true
      )
    )!
    for (const event of play.playEvents as Array<Record<string, any>>) {
      if (event.isPitch !== true) continue
      event.pitchData = { ...(event.pitchData ?? {}), startSpeed: 71.6 }
      event.details = {
        ...event.details,
        type: { code: 'FF', description: 'Four-Seam Fastball' }
      }
      if (event.details.isInPlay === true)
        event.hitData = { ...(event.hitData ?? {}), launchSpeed: 92.2 }
    }
    const { client } = clientFor(async () => clocked)
    await mount(
      <PlaysTab
        client={client}
        game={game}
        signedIn
        onSignIn={() => undefined}
      />
    )
    await tap(play.about.atBatIndex)
    const rows = pitchesOf(play.about.atBatIndex)
    expect(rows[0].textContent).includes('72 mph')
    expect(rows[0].textContent).includes('Four-Seam Fastball')
    expect(rows.at(-1)!.textContent).includes('Exit velocity 92 mph')
    expect(rows[0].textContent).not.includes('Exit velocity')
  })

  it('does not open a line with no pitches', async () => {
    const { client } = clientFor(async () => mixed)
    await mount(
      <PlaysTab
        client={client}
        game={game}
        signedIn
        onSignIn={() => undefined}
      />
    )
    const imported = playsOf(mixed).find(
      play => play.about.inning === 1 && (play.playEvents ?? []).length === 0
    )!
    expect(imported, 'an imported play').not.equals(undefined)
    expect(lineButton(imported.about.atBatIndex)).equals(null)
    expect(
      line(imported.about.atBatIndex).querySelector(
        '[data-testid="plays-outcome"]'
      )
    ).not.equals(null)
    const scored = playsOf(mixed).find(
      play => play.about.inning === 3 && (play.playEvents ?? []).length > 0
    )!
    await tap(scored.about.atBatIndex)
    expect(pitchesOf(scored.about.atBatIndex).length).greaterThan(0)
  })

  it('shows the at-bat in progress as the last line, and no summary for the half still being played', async () => {
    const { client } = clientFor(async () => live)
    await mount(
      <PlaysTab
        client={client}
        game={{ ...game, status: 'inProgress' }}
        signedIn
        onSignIn={() => undefined}
      />
    )
    const ids = testIds('plays-line-')
    expect(ids.at(-1)).equals(
      `plays-line-${live.currentPlay!.about.atBatIndex}`
    )
    expect(text()).match(/Max Muncy batting, \d-\d, /)
    const halves = testIds('plays-half-')
    expect(testIds('plays-summary-')).length(halves.length - 1)
    expect(testIds('plays-summary-')).not.includes(
      `plays-summary-${halves.at(-1)!.slice(11)}`
    )
  })

  it('draws batters from the rosters, and initials where there is no picture or the roster is refused', async () => {
    const batter = playsOf(final)[0].matchup.batter.id
    const { client } = clientFor(async () => final, {
      [REPLAY_TEAMS.away.id]: async () => [
        rosterEntry(batter, 'https://pictures.example.test/soto.jpg'),
        rosterEntry(9102, null)
      ],
      [REPLAY_TEAMS.home.id]: async () => {
        throw new HttpError('forbidden', 'Members only')
      }
    })
    await mount(
      <PlaysTab
        client={client}
        game={game}
        signedIn
        onSignIn={() => undefined}
      />
    )
    await settle(50)
    expect(line(playsOf(final)[0].about.atBatIndex).innerHTML).includes(
      'https://pictures.example.test/soto.jpg'
    )
    const judge = playsOf(final).find(play => play.matchup.batter.id === 9102)!
    expect(line(judge.about.atBatIndex).textContent).includes('AJ')
    const home = playsOf(final).find(
      play => play.about.halfInning === 'bottom'
    )!
    expect(line(home.about.atBatIndex).innerHTML).not.includes('https://')
    expect(line(home.about.atBatIndex).textContent).match(/^[A-Z]{2}/)
  })

  it('shows a spinner while the plays are read, and Try again after a failed read', async () => {
    let fail = true
    let release: (() => void) | undefined
    const { client, reads } = clientFor(async () => {
      if (fail) throw new Error('offline')
      await new Promise<void>(resolve => {
        release = resolve
      })
      return final
    })
    await mount(
      <PlaysTab
        client={client}
        game={game}
        signedIn
        onSignIn={() => undefined}
      />
    )
    expect(text()).includes('Plays could not be loaded.')
    fail = false
    await press('Try again')
    expect(reads).length(2)
    expect(document.querySelector('[data-testid="plays-loading"]')).not.equals(
      null
    )
    await act(async () => {
      release!()
    })
    await settle(0)
    expect(document.querySelector('[data-testid="plays-stream"]')).not.equals(
      null
    )
  })

  it('asks a non-member and a guest to become members, and reads nothing', async () => {
    const { client, reads } = clientFor(async () => final)
    let rosterReads = 0
    client.roster = async () => {
      rosterReads++
      return []
    }
    await mount(
      <PlaysTab
        client={client}
        game={{ ...game, nonMemberView: true }}
        signedIn
        onSignIn={() => undefined}
      />
    )
    expect(text()).includes(
      "You need to be a member of one of these teams to see this game's Plays."
    )
    expect(text()).includes('Request membership')
    await unmount()
    let signIns = 0
    await mount(
      <PlaysTab
        client={client}
        game={{ ...game, nonMemberView: true }}
        signedIn={false}
        onSignIn={() => {
          signIns++
        }}
      />
    )
    expect(text()).includes(
      'Log in or create an account first to request membership.'
    )
    await press('Log in / Sign up')
    expect(signIns).equals(1)
    await unmount()
    await mount(
      <PlaysTab
        client={client}
        game={game}
        signedIn={null}
        onSignIn={() => undefined}
      />
    )
    expect(document.querySelector('[aria-label="Loading session"]')).not.equals(
      null
    )
    expect(reads).deep.equals([])
    expect(rosterReads).equals(0)
  })

  it('says each figure of a half it knows, and leaves the rest out', function () {
    expect(summaryText({ runs: 1, hits: 2, errors: 0, leftOnBase: 1 })).equals(
      'Runs: 1, Hits: 2, Errors: 0, Left on base: 1'
    )
    expect(summaryText({ runs: 0, leftOnBase: 2 })).equals(
      'Runs: 0, Left on base: 2'
    )
    expect(summaryText({})).equals('')
  })
})

/** A game socket the test speaks for: what it sends, every listener hears. */
function fakeSocket(): {
  socket: Pick<GameSocket, 'subscribe'>
  send: (event: GameSocketEvent) => Promise<void>
  listening: () => number
} {
  const listeners = new Set<(event: GameSocketEvent) => void>()
  return {
    socket: {
      subscribe: (_gameId, listener) => {
        listeners.add(listener)
        return () => {
          listeners.delete(listener)
        }
      }
    },
    send: async event => {
      await act(async () => {
        for (const listener of listeners) listener(event)
      })
      await settle(20)
    },
    listening: () => listeners.size
  }
}

/**
 * What is fading in: Reanimated on the web draws a piece with `entering`
 * hidden, then names its animation; jsdom never starts it, so it stays so.
 */
function fading(): HTMLElement[] {
  return [
    ...document.querySelectorAll<HTMLElement>('[data-testid="plays-stream"] *')
  ].filter(
    node =>
      node.style.visibility === 'hidden' || node.style.animationName !== ''
  )
}

/** The box `Smooth` eases a line's height in: the line's first child. */
function smoothBox(atBatIndex: number): HTMLElement {
  return line(atBatIndex).firstElementChild as HTMLElement
}

/** Tells the content of a `Smooth` box how tall it laid out, as a page would. */
async function layOutIn(box: HTMLElement, height: number): Promise<void> {
  const measured = box.firstElementChild as
    (HTMLElement & { __reactLayoutHandler?: (event: unknown) => void }) | null
  const handler = measured?.__reactLayoutHandler
  expect(typeof handler, 'the content measures').equals('function')
  await act(async () => {
    handler!({ nativeEvent: { layout: { x: 0, y: 0, width: 320, height } } })
  })
  await settle(400)
}

async function layOut(atBatIndex: number, height: number): Promise<void> {
  await layOutIn(smoothBox(atBatIndex), height)
}

/** The one element drawn with `testId`. */
function drawnAs(testId: string): HTMLElement {
  const found = document.querySelector<HTMLElement>(`[data-testid="${testId}"]`)
  if (found == null) throw new Error(`no ${testId}`)
  return found
}

/** The height a box is held at, and what it does with what does not fit. */
function held(box: HTMLElement): { height: string; overflow: string } {
  return { height: box.style.height, overflow: box.style.overflowY }
}

/** Gerrit Cole back in to pitch for Luis Gil, once Muncy has singled. */
function pitchingChange(): ScoringAction {
  const { players } = replaySetup().sides.away
  return {
    type: 'lineup',
    kind: 'substitute',
    side: 'away',
    player: players[8],
    replaces: players[10],
    position: 'P'
  }
}

/**
 * The actions up to Muncy's single, a called strike among them, as
 * `liveGames` stores his at-bat, and the actions left after it.
 */
function aroundStored(): { stored: ScoringAction[]; left: ScoringAction[] } {
  const actions = replayActions()
  const cut = inProgressCut(actions)
  const after = actions.findIndex((action, i) => i > cut && closes(action)) + 1
  return {
    stored: [
      ...actions.slice(0, cut + 1),
      { type: 'pitch', call: 'C' },
      ...actions.slice(cut + 1, after)
    ],
    left: actions.slice(after)
  }
}

function closes(action: ScoringAction): boolean {
  return action.type === 'gameFlow' && action.kind === 'closePlay'
}

/** Muncy's at-bat stored, then the pitching change. */
async function pitcherChanged(): Promise<StoredGame> {
  const played = await scored([...aroundStored().stored, pitchingChange()])
  return { ...played, ...LIVE_READ, playsDigest: 'd3' }
}

/**
 * The game played on until the half it is in ends: the bottom of the 2nd is
 * over and the top of the 3rd is up. `during` is scored as well, once
 * Muncy's at-bat is stored.
 */
async function halfEnded(during: ScoringAction[] = []): Promise<StoredGame> {
  const { stored, left } = aroundStored()
  for (const [i, action] of left.entries()) {
    if (!closes(action)) continue
    const played = await scored([...stored, ...during, ...left.slice(0, i + 1)])
    const about = played.currentPlay?.about
    if (about?.inning === 2 && about.halfInning === 'bottom') continue
    return { ...played, ...LIVE_READ, playsDigest: 'd4' }
  }
  throw new Error('the bottom of the 2nd never ends')
}

function change(data: ReturnType<typeof editsBetween>): GameSocketEvent {
  return {
    type: 'change',
    gameId: 'gam_plays',
    kind: 'playEdits',
    at: new Date().toISOString(),
    data
  }
}

describe('the Plays tab stream, live', function () {
  this.timeout(30000)
  let games: Awaited<ReturnType<typeof liveGames>>
  before(async () => {
    games = await liveGames()
  })
  afterEach(unmount)

  const liveGame = { ...game, status: 'inProgress' }
  const shown = (): number => games.start.currentPlay!.about.atBatIndex
  const next = (): number => games.stored.currentPlay!.about.atBatIndex

  it('takes each scored change from the socket, the line changing in place and a new one added, without reading again', async () => {
    const { client, reads } = clientFor(async () => games.start)
    const { socket, send } = fakeSocket()
    await mount(
      <PlaysTab
        client={client}
        game={liveGame}
        signedIn
        onSignIn={() => undefined}
        socket={socket}
      />
    )
    expect(reads).deep.equals(['gam_plays'])
    const before = line(shown())
    // The at-bat in progress is open, with its one pitch, and is not a button.
    expect(pitchesOf(shown())).length(1)
    expect(lineButton(shown())).equals(null)
    await send(change(editsBetween(games.start, games.pitched)))
    expect(line(shown())).equals(before)
    expect(pitchesOf(shown())).length(2)
    await send(change(editsBetween(games.pitched, games.stored)))
    expect(reads).deep.equals(['gam_plays'])
    // Its pitches, the last now stored with it, shut as any line's do, then go.
    expect(pitchesOf(shown())).length(3)
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, SHUT_MS + 150))
    })
    // Stored, it is an ordinary line, shut, and the next batter is up, open.
    expect(line(shown())).equals(before)
    expect(lineButton(shown())).not.equals(null)
    expect(pitchesOf(shown())).length(0)
    expect(lineButton(next())).equals(null)
    expect(text()).includes('batting, ')
    const lines = testIds('plays-line-')
    expect(lines.at(-1)).equals(`plays-line-${next()}`)
    // Opened by the viewer, it opens like any other.
    await tap(shown())
    expect(pitchesOf(shown()).length).greaterThan(1)
  })

  it('draws a game in progress with nothing fading in, then fades in only what comes after', async () => {
    // The test page prefers reduced motion, so an open line's pitches do not
    // grow: one added fades in.
    const { client: storedClient } = clientFor(async () => games.stored)
    await mount(
      <PlaysTab
        client={storedClient}
        game={liveGame}
        signedIn
        onSignIn={() => undefined}
      />
    )
    // The half being played, drawn with the stream: Muncy's single, its pill
    // and all, is simply there, as is the next batter.
    expect(
      line(shown()).querySelector('[data-testid="plays-outcome"]')
    ).not.equals(null)
    expect(fading()).length(0)
    await unmount()

    const { client } = clientFor(async () => games.start)
    const { socket, send } = fakeSocket()
    await mount(
      <PlaysTab
        client={client}
        game={liveGame}
        signedIn
        onSignIn={() => undefined}
        socket={socket}
      />
    )
    // The at-bat in progress opens with its pitch, which is simply there.
    expect(pitchesOf(shown())).length(1)
    expect(fading()).length(0)
    // A pitch added to it fades in; the one it had does not.
    await send(change(editsBetween(games.start, games.pitched)))
    const added = pitchesOf(shown())[1]
    expect(fading()).deep.equals([added])
    // Stored, its result pill comes after its line was drawn: it fades in.
    await send(change(editsBetween(games.pitched, games.stored)))
    const pill = line(shown()).querySelector<HTMLElement>(
      '[data-testid="plays-outcome"]'
    )
    expect(pill).not.equals(null)
    expect(fading()).includes(pill)
  })

  it('lets a line go to its own height once its half has ended', async () => {
    const ended = await halfEnded()
    const { client } = clientFor(async () => games.start)
    const { socket, send } = fakeSocket()
    await mount(
      <PlaysTab
        client={client}
        game={liveGame}
        signedIn
        onSignIn={() => undefined}
        socket={socket}
      />
    )
    // Muncy's at-bat, drawn with the stream, and the next batter's, which
    // arrives live.
    await send(change(editsBetween(games.start, games.stored)))
    // What arrives opens from nothing, and a browser hides what does not fit.
    expect(held(smoothBox(next()))).deep.equals({
      height: '0px',
      overflow: 'hidden'
    })
    for (const atBat of [shown(), next()]) {
      await layOut(atBat, 56)
      // In the half being played, each holds the height it eases.
      expect(smoothBox(atBat).style.height, `${atBat}`).equals('56px')
      expect(smoothBox(atBat).style.overflowY, `${atBat}`).equals('hidden')
    }
    await send(change(editsBetween(games.stored, ended)))
    await settle(400)
    expect(testIds('plays-summary-')).includes('plays-summary-bottom-2')
    for (const atBat of [shown(), next()]) {
      // Over, the half's lines hold no height of their own and clip nothing.
      expect(smoothBox(atBat).style.height, `${atBat}`).equals('auto')
      expect(smoothBox(atBat).style.overflowY, `${atBat}`).not.equals('hidden')
    }
  })

  for (const os of ['ios', 'android'] as const)
    describe(`on ${os}`, () => {
      const was = Object.getOwnPropertyDescriptor(Platform, 'OS')!
      beforeEach(() => {
        Object.defineProperty(Platform, 'OS', { ...was, value: os })
      })
      // Taken down while it is still the platform it was drawn on.
      afterEach(async () => {
        await unmount()
        Object.defineProperty(Platform, 'OS', was)
      })

      // Only a box that scrolls lays its content out at its own height there,
      // so one that hid what does not fit would never open.
      const AT_NONE = { height: '0px', overflow: 'scroll' }
      const LET_GO = { height: 'auto', overflow: 'visible' }

      async function openLive(): Promise<
        ReturnType<typeof fakeSocket>['send']
      > {
        const { client } = clientFor(async () => games.start)
        const { socket, send } = fakeSocket()
        await mount(
          <PlaysTab
            client={client}
            game={liveGame}
            signedIn
            onSignIn={() => undefined}
            socket={socket}
          />
        )
        return send
      }

      it('opens a line, a change, a half and its figures to their own height as they arrive', async () => {
        const changed = await pitcherChanged()
        const ended = await halfEnded([pitchingChange()])
        const send = await openLive()
        await send(change(editsBetween(games.start, games.stored)))
        expect(held(smoothBox(next()))).deep.equals(AT_NONE)
        await layOut(next(), 56)
        expect(held(smoothBox(next()))).deep.equals({
          height: '56px',
          overflow: 'scroll'
        })
        await send(change(editsBetween(games.stored, changed)))
        const pitcher = (): HTMLElement =>
          drawnAs(`plays-change-${next()}.0`).firstElementChild as HTMLElement
        expect(pitcher().textContent).includes('Gerrit Cole')
        expect(held(pitcher())).deep.equals(AT_NONE)
        await layOutIn(pitcher(), 40)
        expect(held(pitcher())).deep.equals({
          height: '40px',
          overflow: 'scroll'
        })
        await send(change(editsBetween(changed, ended)))
        const heading = drawnAs('plays-half-top-3')
          .firstElementChild as HTMLElement
        const figures = drawnAs('plays-summary-bottom-2').parentElement!
          .parentElement!
        for (const box of [heading, figures]) {
          expect(held(box), box.textContent ?? '').deep.equals(AT_NONE)
          await layOutIn(box, 32)
          expect(held(box), box.textContent ?? '').deep.equals(LET_GO)
        }
      })

      it('gives a line that gets longer in place its new height', async () => {
        const send = await openLive()
        await layOut(shown(), 56)
        expect(held(smoothBox(shown()))).deep.equals({
          height: '56px',
          overflow: 'scroll'
        })
        await send(change(editsBetween(games.start, games.stored)))
        await layOut(shown(), 96)
        expect(held(smoothBox(shown()))).deep.equals({
          height: '96px',
          overflow: 'scroll'
        })
      })

      it('holds the change of a final half no one batted in at its own height', async () => {
        const final = await finalGame()
        final.plays.push({
          about: {
            atBatIndex: final.plays.at(-1)!.about.atBatIndex + 1,
            inning: 3,
            halfInning: 'bottom',
            isComplete: true
          },
          result: {
            eventType: 'pitching_substitution',
            description: 'Pitching Change: Gerrit Cole replaces Luis Gil.'
          },
          count: { outs: 0 }
        } as unknown as StoredGame['plays'][number])
        const { client } = clientFor(async () => final)
        await mount(
          <PlaysTab
            client={client}
            game={game}
            signedIn
            onSignIn={() => undefined}
          />
        )
        const box = drawnAs(testIds('plays-change-').at(-1)!)
          .firstElementChild as HTMLElement
        expect(box.textContent).includes('Gerrit Cole')
        expect(held(box)).deep.equals(LET_GO)
        await layOutIn(box, 40)
        expect(held(box)).deep.equals({ height: '40px', overflow: 'scroll' })
      })
    })

  it('reads again on a change it cannot apply, a resync, and after a refusal is lifted', async () => {
    const { client, reads } = clientFor(async () => games.start)
    const { socket, send } = fakeSocket()
    await mount(
      <PlaysTab
        client={client}
        game={liveGame}
        signedIn
        onSignIn={() => undefined}
        socket={socket}
      />
    )
    expect(reads).length(1)
    // Built on another digest than the one read.
    await send(change(editsBetween(games.pitched, games.stored)))
    expect(reads).length(2)
    // Only that the plays changed.
    await send(
      change({ ...editsBetween(games.start, games.pitched), edits: null })
    )
    expect(reads).length(3)
    await send({ type: 'resync', gameId: 'gam_plays' })
    expect(reads).length(4)
    await send({
      type: 'error',
      gameId: 'gam_plays',
      code: 'internal',
      message: 'down'
    })
    await send({ type: 'subscribed', gameId: 'gam_plays' })
    expect(reads).length(5)
    // A plain acknowledgement is nothing new.
    await send({ type: 'subscribed', gameId: 'gam_plays' })
    // Nor is any other kind of change.
    await send({
      type: 'change',
      gameId: 'gam_plays',
      kind: 'roster',
      at: new Date().toISOString(),
      data: { teamId: 'home' }
    })
    expect(reads).length(5)
    expect(pitchesOf(shown())).length(1)
  })

  it('reads again once the first read lands when a change came while it was out', async () => {
    const answers: Array<(stored: StoredGame) => void> = []
    const { client, reads } = clientFor(
      async () =>
        await new Promise<StoredGame>(resolve => {
          answers.push(resolve)
        })
    )
    const { socket, send } = fakeSocket()
    await mount(
      <PlaysTab
        client={client}
        game={liveGame}
        signedIn
        onSignIn={() => undefined}
        socket={socket}
      />
    )
    expect(reads).length(1)
    await send(change(editsBetween(games.start, games.pitched)))
    expect(reads).length(1)
    await act(async () => {
      answers[0](games.start)
    })
    await settle(20)
    expect(reads).length(2)
    await act(async () => {
      answers[1](games.pitched)
    })
    await settle(20)
    expect(pitchesOf(shown())).length(2)
  })

  it('keeps what it shows when a read again fails, tries it again, and hears nothing for a viewer who may not read', async () => {
    let fail = false
    let latest = games.start
    const { client, reads } = clientFor(async () => {
      if (fail) throw new HttpError('internal', 'down')
      return latest
    })
    const { socket, send, listening } = fakeSocket()
    await mount(
      <PlaysTab
        client={client}
        game={liveGame}
        signedIn
        onSignIn={() => undefined}
        socket={socket}
      />
    )
    fail = true
    await send({ type: 'resync', gameId: 'gam_plays' })
    expect(reads).length(2)
    expect(pitchesOf(shown())).length(1)
    expect(document.querySelector('[data-testid="plays-failed"]')).equals(null)
    // Nothing more comes from the socket: the read is tried again on its own,
    // after a wait, and brings the play it missed.
    fail = false
    latest = games.pitched
    await settle(REREAD_FIRST_MS + 200)
    expect(reads).length(3)
    expect(pitchesOf(shown())).length(2)
    await unmount()
    await mount(
      <PlaysTab
        client={client}
        game={{ ...liveGame, nonMemberView: true }}
        signedIn
        onSignIn={() => undefined}
        socket={socket}
      />
    )
    expect(listening()).equals(0)
  })
})

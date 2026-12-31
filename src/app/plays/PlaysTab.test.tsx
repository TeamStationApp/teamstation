import { expect } from 'chai'
import { afterEach, before, describe, it } from 'mocha'
import React, { act } from 'react'
import { Dimensions, Platform } from 'react-native'

import { type RosterEntry, TeamStationClient } from '../../common/api'
import { HttpError } from '../../common/errors'
import type { GameSocket, GameSocketEvent } from '../../common/gameSocket'
import type { ScoringAction } from '../../common/scoring/actions'
import type { StoredGame } from '../../common/scoring/session'
import {
  mount,
  preferMotion,
  press,
  settle,
  text,
  unmount
} from '../../test/gameFormDom'
import { laidOut } from '../../test/laidOut'
import { editsBetween, LIVE_READ, liveGames } from '../../test/playsLive'
import {
  finalGame,
  importedThenScoredGame,
  inProgressCut,
  inProgressGame,
  REPLAY_TEAMS,
  replayActions,
  scored
} from '../../test/replayGameFixture'
import { ContentEase } from '../components/contentEase'
import { MOST_EASED } from '../components/Expanding'
import { Reveal } from '../components/Reveal'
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
  return line(atBatIndex).querySelector<HTMLElement>(
    '[role="button"]:not([aria-disabled="true"])'
  )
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
    const words = outs[0].closest('[data-testid^="plays-line-"]')!.textContent!
    expect(words).match(/strikes out\.1 out/)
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

  it('draws an empty spot’s automatic out with no picture, its words in line with the others', async () => {
    const short = structuredClone(final)
    const [play] = playsOf(short)
    play.result.eventType = 'ts_automatic_out'
    play.matchup = {}
    const { client } = clientFor(async () => short)
    await mount(
      <PlaysTab
        client={client}
        game={game}
        signedIn
        onSignIn={() => undefined}
      />
    )
    expect(line(0).textContent).includes('Empty spot — automatic out.')
    // Where the others have their batter's picture, it keeps the room free.
    const room = line(0).querySelector('[data-testid="plays-no-batter"]')
    expect(room).not.equals(null)
    expect(room!.childElementCount).equals(0)
    expect(line(1).querySelector('[data-testid="plays-no-batter"]')).equals(
      null
    )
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
          (node.style.opacity === '0' &&
            // An open line's chevron, whose room is shut.
            node.dataset.testid !== 'slide-slot') ||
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
 * Words that changed (`CrossFade`) ease their own opacity.
 */
function fading(): HTMLElement[] {
  return [
    ...document.querySelectorAll<HTMLElement>('[data-testid="plays-stream"] *')
  ].filter(
    ({ ariaHidden, style }) =>
      style.visibility === 'hidden' ||
      style.animationName !== '' ||
      (ariaHidden !== 'true' &&
        style.opacity !== '' &&
        Number(style.opacity) < 1)
  )
}

/** The box `Smooth` eases a line's height in: the line's first child. */
function smoothBox(atBatIndex: number): HTMLElement {
  return line(atBatIndex).firstElementChild as HTMLElement
}

/** Tells a line's content how tall it laid out, as a browser would. */
async function layOut(atBatIndex: number, height: number): Promise<void> {
  await layOutIn(smoothBox(atBatIndex), height, `line ${atBatIndex}`)
}

/** Tells what stands in a `Smooth` box how tall it laid out. */
async function layOutIn(
  box: HTMLElement,
  height: number,
  name: string
): Promise<void> {
  const measured = box.firstElementChild as
    (HTMLElement & { __reactLayoutHandler?: (event: unknown) => void }) | null
  const handler = measured?.__reactLayoutHandler
  expect(typeof handler, `${name} measures`).equals('function')
  await act(async () => {
    handler!({ nativeEvent: { layout: { x: 0, y: 0, width: 320, height } } })
  })
  await settle(400)
}

/**
 * `stored` played on until the half it is in ends: the bottom of the 2nd
 * is over and the top of the 3rd is up.
 */
async function halfEnded(stored: StoredGame): Promise<StoredGame> {
  const actions = replayActions()
  const cut = inProgressCut(actions)
  const strike: ScoringAction = { type: 'pitch', call: 'C' }
  for (let close = cut + 1; close < actions.length; close++) {
    const action = actions[close]
    if (action.type !== 'gameFlow' || action.kind !== 'closePlay') continue
    const played = await scored([
      ...actions.slice(0, cut + 1),
      strike,
      ...actions.slice(cut + 1, close + 1)
    ])
    const about = played.currentPlay?.about
    if (about?.inning === 2 && about.halfInning === 'bottom') continue
    return { ...played, ...LIVE_READ, playsDigest: 'd3' }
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
    // The words that give its count change with it, in their place.
    const added = pitchesOf(shown())[1]
    const coming = fading()
    expect(coming).length(2)
    expect(coming[0].textContent).match(/ batting, \d-\d, /)
    expect(coming[1].contains(added)).equals(true)
    // Stored, its result pill comes after its line was drawn: it fades in.
    await send(change(editsBetween(games.pitched, games.stored)))
    const pill = line(shown()).querySelector<HTMLElement>(
      '[data-testid="plays-outcome"]'
    )
    expect(pill).not.equals(null)
    expect(fading().some(node => node.contains(pill))).equals(true)
  })

  it('lets a line go to its own height once its half has ended', async () => {
    const ended = await halfEnded(games.stored)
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
    it(`opens a play, a half-inning and a half’s closing figures that come on ${os} from a box that measures them at their own height`, async () => {
      const ended = await halfEnded(games.stored)
      const { client } = clientFor(async () => games.start)
      const { socket, send } = fakeSocket()
      const saved = Object.getOwnPropertyDescriptor(Platform, 'OS')!
      Object.defineProperty(Platform, 'OS', { ...saved, value: os })
      try {
        await mount(
          <PlaysTab
            client={client}
            game={liveGame}
            signedIn
            onSignIn={() => undefined}
            socket={socket}
          />
        )
        const byId = (id: string): HTMLElement => {
          const found = document.querySelector<HTMLElement>(
            `[data-testid="${id}"]`
          )
          if (found == null) throw new Error(`no ${id}`)
          return found
        }
        // Not measured yet, a box is as short as it ever is, and scrolls.
        const opens = async (box: HTMLElement, name: string): Promise<void> => {
          expect(box.style.overflowY, name).equals('scroll')
          expect(parseFloat(box.style.height), name).greaterThan(0)
          expect(parseFloat(box.style.height), name).lessThan(1)
          await layOutIn(box, 56, name)
        }
        await send(change(editsBetween(games.start, games.stored)))
        await opens(smoothBox(next()), 'the play')
        expect(smoothBox(next()).style.height).equals('56px')
        expect(smoothBox(next()).style.overflowY).equals('scroll')

        const halves = testIds('plays-half-')
        await send(change(editsBetween(games.stored, ended)))
        const added = testIds('plays-half-').filter(id => !halves.includes(id))
        expect(added).deep.equals(['plays-half-top-3'])
        const header = byId(added[0]).firstElementChild as HTMLElement
        await opens(header, 'the half-inning')
        const figures = byId('plays-summary-bottom-2')
        const summary = figures.parentElement!.parentElement!
        await opens(summary, 'the closing figures')
        // Neither changes again: each is let go to its own height.
        for (const box of [header, summary]) {
          expect(box.style.height).equals('auto')
          expect(box.style.overflowY).not.equals('scroll')
        }
      } finally {
        Object.defineProperty(Platform, 'OS', saved)
      }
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

describe('the Plays tab stream, reopened and ended', function () {
  this.timeout(30000)
  let final: StoredGame
  let games: Awaited<ReturnType<typeof liveGames>>
  let restore: () => void = () => undefined
  before(async () => {
    final = { ...(await finalGame()), ...LIVE_READ, playsDigest: 'f0' }
    games = await liveGames()
  })
  afterEach(async () => {
    await unmount()
    restore()
    restore = () => undefined
  })

  interface Stream {
    /** Has the server hold these plays, and the socket say so. */
    become: (stored: StoredGame, status?: string) => Promise<void>
    /** What the pinned head was told, in order. */
    told: Array<[number, number]>
    /** Whether there was nothing to show, each time that was said. */
    empties: boolean[]
    gones: boolean[]
  }
  /** The stream of a game whose plays are read again as they change. */
  async function stream(
    first: StoredGame,
    options: { status?: string } = {}
  ): Promise<Stream> {
    const motion = preferMotion(false)
    // jsdom ends no fade, so what goes by one stands out of the page.
    const layout = laidOut()
    restore = () => {
      motion()
      layout()
    }
    // Every view hears the setting before the stream is drawn.
    await mount(<Reveal>{null}</Reveal>)
    await unmount()
    let latest = first
    let show: (status: string) => void = () => undefined
    const { client } = clientFor(async () => latest)
    const { socket, send } = fakeSocket()
    const told: Array<[number, number]> = []
    const ease = (change: number, ms: number): undefined => {
      told.push([change, ms])
    }
    const empties: boolean[] = []
    const onEmpty = (empty: boolean): void => {
      empties.push(empty)
    }
    const gones: boolean[] = []
    const onGone = (gone: boolean): void => {
      gones.push(gone)
    }
    function Host(): React.ReactElement {
      const [status, setStatus] = React.useState(options.status ?? 'final')
      show = setStatus
      return (
        <ContentEase.Provider value={ease}>
          <PlaysTab
            client={client}
            game={{ ...game, status }}
            signedIn
            onSignIn={() => undefined}
            onEmpty={onEmpty}
            onGone={onGone}
            socket={socket}
          />
        </ContentEase.Provider>
      )
    }
    await mount(<Host />)
    return {
      told,
      empties,
      gones,
      become: async (stored, status) => {
        latest = stored
        if (status != null)
          await act(async () => {
            show(status)
          })
        await send({ type: 'resync', gameId: 'gam_plays' })
      }
    }
  }
  const byId = (testID: string): HTMLElement | null =>
    document.querySelector<HTMLElement>(`[data-testid="${testID}"]`)
  /** Whether what is drawn there is on its way out. */
  const going = (node: Element | null): boolean =>
    node?.closest('[aria-hidden="true"]') != null
  /** What a line says, without what is fading out of it. */
  const saying = (node: HTMLElement): string => {
    const copy = node.cloneNode(true) as HTMLElement
    for (const gone of copy.querySelectorAll('[aria-hidden="true"]'))
      gone.remove()
    return copy.textContent ?? ''
  }
  /** The last half taken off: what a reopen leaves in progress. */
  const reopened = (stored: StoredGame): StoredGame => ({
    ...stored,
    playsDigest: 'open',
    plays: stored.plays.map((play, index) =>
      index < stored.plays.length - 1
        ? play
        : { ...play, count: { ...play.count, outs: 2 } }
    )
  })
  const emptied = (stored: StoredGame): StoredGame => ({
    ...stored,
    playsDigest: 'none',
    plays: [],
    currentPlay: null
  })

  it('shrinks the last half’s summary away with a reopen, telling the pinned head, and brings it back', async () => {
    const { become, told } = await stream(final)
    const last = testIds('plays-half-').at(-1)!.slice(11)
    const half = byId(`plays-half-${last}`)
    const summary = `plays-summary-${last}`
    expect(byId(summary)).not.equals(null)
    expect(told).deep.equals([])
    await become(reopened(final), 'inProgress')
    expect(going(byId(summary))).equals(true)
    expect(told).length(1)
    expect(told[0][0]).at.most(0)
    expect(told[0][1]).greaterThan(0)
    await settle(300)
    expect(byId(summary)).equals(null)
    // The half and its lines stand where they stood.
    expect(byId(`plays-half-${last}`)).equals(half)
    await become(final, 'final')
    expect(byId(summary)).not.equals(null)
    expect(going(byId(summary))).equals(false)
  })

  it('stands only the last two halves drawn with it in moving boxes, and takes what goes from an older one at once', async () => {
    const { become, told } = await stream(final)
    const drawn = testIds('plays-half-')
    expect(drawn.length).greaterThan(3)
    const around = (id: string): HTMLElement => byId(id)!.parentElement!
    // An older half stands straight in the stream; a `Reveal` is two views.
    const column = around(drawn[0])
    expect(
      drawn.map(id => around(id).parentElement!.parentElement === column)
    ).deep.equals(drawn.map((_, index) => index >= drawn.length - 2))
    // The same of their lines.
    for (const [index, id] of drawn.entries()) {
      const half = byId(id)!
      const at = half.querySelector('[data-testid^="plays-line-"]')!
      expect(at.parentElement === half, id).equals(index < drawn.length - 2)
    }
    const [first, second] = playsOf(final)
    await become({
      ...final,
      playsDigest: 'less',
      plays: final.plays.filter(play => play !== second)
    })
    expect(
      byId(`plays-line-${second.about.atBatIndex}`),
      'gone at once'
    ).equals(null)
    expect(told).deep.equals([])
    expect(line(first.about.atBatIndex)).not.equals(null)
    await become({ ...final, playsDigest: 'again' })
    expect(line(second.about.atBatIndex)).not.equals(null)
  })

  it('cross-fades the stream once when more lines than can ease say something else, with nothing arriving', async () => {
    const renamed = (count: number): StoredGame => {
      const some = new Set(
        playsOf(final)
          .slice(0, count)
          .map(play => play.about.atBatIndex)
      )
      return {
        ...final,
        playsDigest: `renamed ${count}`,
        plays: final.plays.map(play =>
          !some.has(play.about.atBatIndex)
            ? play
            : ({
                ...play,
                result: {
                  ...play.result,
                  event: 'Lineout',
                  eventType: 'field_out'
                }
              } as unknown as typeof play)
        )
      }
    }
    expect(playsOf(final).length).greaterThan(MOST_EASED + 2)
    const { become } = await stream(final)
    const streams = (): HTMLElement[] =>
      [...byId('plays-halves')!.firstElementChild!.children] as HTMLElement[]
    const [was] = streams()
    await become(renamed(3))
    expect(streams(), 'a few, each in its place').deep.equals([was])
    await settle(300)
    await become(renamed(playsOf(final).length))
    const [now, before] = streams()
    expect(before).equals(was)
    expect(before.getAttribute('aria-hidden')).equals('true')
    expect(now.querySelectorAll('[aria-hidden="true"]')).length(0)
    expect(now.textContent).includes(' lines out.')
    // Its lines are there, rather than arriving: only the whole fades in.
    for (const at of now.querySelectorAll<HTMLElement>(
      '[data-testid^="plays-line-"]'
    ))
      expect([at.style.animationName, at.style.visibility]).deep.equals([
        '',
        ''
      ])
    await settle(300)
    expect(streams()).deep.equals([now])
    // And it goes on as the first did: a summary that goes shrinks away.
    const last = testIds('plays-half-').at(-1)!.slice(11)
    const all = renamed(playsOf(final).length)
    await become({ ...reopened(all), playsDigest: 'on' }, 'inProgress')
    expect(going(byId(`plays-summary-${last}`))).equals(true)
  })

  it('opens the gap under a half that arrives with it, where one drawn with the stream has it', async () => {
    const { become } = await stream({
      ...final,
      playsDigest: 'before',
      currentPlay: null,
      plays: final.plays.filter(
        play => play.about.inning !== 3 || play.about.halfInning !== 'top'
      )
    })
    const drawn = testIds('plays-half-')
    await become(final)
    const come = 'plays-half-top-3'
    expect(testIds('plays-half-')).deep.equals([...drawn, come])
    const gapUnder = (id: string): HTMLElement =>
      byId(id)!.nextElementSibling as HTMLElement
    expect(gapUnder(come).style.height).equals('0px')
    for (const id of drawn)
      expect(gapUnder(id).style.height, id).not.equals('0px')
  })

  it('shrinks the line of an at-bat in progress away with an End Game', async () => {
    const { become } = await stream(games.start, { status: 'inProgress' })
    const at = games.start.currentPlay!.about.atBatIndex
    expect(line(at)).not.equals(null)
    await become(
      { ...games.start, currentPlay: null, playsDigest: 'ended' },
      'final'
    )
    expect(going(line(at))).equals(true)
    await settle(300)
    expect(byId(`plays-line-${at}`)).equals(null)
    await become({ ...games.start, playsDigest: 'again' }, 'inProgress')
    expect(going(line(at))).equals(false)
  })

  it('fades the stream away when the plays are deleted, and then says there is none, then the first line again', async () => {
    const { become, empties, gones, told } = await stream(final)
    const halves = testIds('plays-half-')
    expect(byId('plays-none')).equals(null)
    expect(empties).deep.equals([false])
    await become(emptied(final), 'inProgress')
    // They stand where they were as they fade, all as one.
    for (const id of halves) expect(going(byId(id)), id).equals(true)
    expect(testIds('plays-half-')).deep.equals(halves)
    expect(byId('plays-none')).equals(null)
    expect(empties).deep.equals([false, true])
    expect(gones.at(-1)).equals(false)
    // The last half's summary, as the game reopens. With nothing left to
    // read there is no place for the head to keep.
    expect(told).length(1)
    await settle(300)
    expect(testIds('plays-half-')).deep.equals([])
    expect(byId('plays-none')!.textContent).equals('No plays yet')
    expect(going(byId('plays-none'))).equals(false)
    expect(gones.at(-1)).equals(true)
    await become(games.start)
    expect(gones.at(-1)).equals(false)
    expect(testIds('plays-half-').length).greaterThan(0)
    expect(empties).deep.equals([false, true, false])
    await settle(300)
    const none = byId('plays-none')
    if (none != null) expect(going(none)).equals(true)
  })

  it('stands still on a stream first drawn empty', async () => {
    const { empties } = await stream(emptied(final), { status: 'inProgress' })
    expect(byId('plays-none')).not.equals(null)
    // Not empty while they load: that they are is only then known.
    expect(empties).deep.equals([false, true])
    for (const node of [
      byId('plays-none')!,
      ...byId('plays-none')!.querySelectorAll<HTMLElement>('*')
    ])
      expect([node.style.visibility, node.style.animationName]).deep.equals([
        '',
        ''
      ])
  })

  it('changes the words, result, outs, score and pitches of a line in place, on a line that can change and on one drawn with a half that is over', async () => {
    const reworded = (stored: StoredGame, at: number): StoredGame => ({
      ...stored,
      playsDigest: `words ${at}`,
      plays: stored.plays.map(play =>
        play.about.atBatIndex !== at
          ? play
          : ({
              ...play,
              result: {
                ...play.result,
                event: 'Lineout',
                eventType: 'field_out'
              },
              playEvents: (play.playEvents as unknown[]).slice(0, 1)
            } as unknown as typeof play)
      )
    })
    for (const [why, stored, at, status] of [
      ['over', final, playsOf(final)[0].about.atBatIndex, 'final'],
      [
        'playing',
        games.stored,
        games.start.currentPlay!.about.atBatIndex,
        'inProgress'
      ]
    ] as const) {
      const { become } = await stream(stored, { status })
      const drawn = line(at)
      const before = saying(drawn)
      await tap(at)
      await settle(50)
      const pitches = pitchesOf(at).length
      await become(reworded(stored, at))
      expect(line(at), why).equals(drawn)
      expect(saying(drawn), why).includes(' lines out.')
      expect(saying(drawn), why).not.equals(before)
      // The old words fade over the new.
      expect(drawn.textContent!.length, why).greaterThan(saying(drawn).length)
      await settle(400)
      expect(drawn.textContent, why).equals(saying(drawn))
      expect(pitchesOf(at).length, why).lessThan(Math.max(2, pitches))
      await unmount()
      restore()
    }
  })

  it('stands the pitches of an at-bat put back in progress at their height at once, for its line to ease as one with its words', async () => {
    const batting = games.pitched.currentPlay!
    const at = batting.about.atBatIndex
    // What an End Game stores of the at-bat it cuts off.
    const ended = {
      ...games.pitched,
      currentPlay: null,
      plays: [
        ...games.pitched.plays,
        {
          ...batting,
          about: { ...batting.about, isComplete: true },
          result: {
            ...(batting.result as object),
            eventType: 'ts_at_bat_ended',
            event: 'At Bat Ended',
            description: 'At-bat ended with the half.'
          }
        } as unknown as (typeof games.pitched.plays)[number]
      ]
    }
    const { become } = await stream(ended, { status: 'final' })
    const drawn = line(at)
    const pitches = (): HTMLElement => byId(`plays-rows-${at}`)!
    expect(pitches()).equals(null)
    // Reopened, ended and reopened again: the same line each time.
    for (const digest of ['one', 'two']) {
      await become({ ...games.pitched, playsDigest: digest }, 'inProgress')
      expect(line(at)).equals(drawn)
      expect(saying(drawn)).match(/ batting, \d-\d, /)
      const inner = pitches().parentElement!
      // In the line's flow, and not shut: the line is as tall as both.
      expect(getComputedStyle(inner).position).not.equals('absolute')
      expect(inner.parentElement!.style.height).equals('auto')
      expect(Number(inner.parentElement!.style.opacity)).lessThan(1)
      await settle(400)
      expect(Number(inner.parentElement!.style.opacity)).equals(1)
      await become({ ...ended, playsDigest: `${digest} ended` }, 'final')
      await settle(500)
      expect(pitches()).equals(null)
    }
  })

  it('leaves a line stored while it is watched with no slot and no fade once it stands, and shuts its chevron’s room again on an Undo', async () => {
    const { become } = await stream(games.pitched, { status: 'inProgress' })
    const at = games.pitched.currentPlay!.about.atBatIndex
    const slot = (): HTMLElement | null =>
      line(at).querySelector<HTMLElement>('[data-testid="slide-slot"]')
    expect(slot()!.getAttribute('aria-hidden')).equals('true')
    await become(games.stored)
    expect(slot()!.getAttribute('aria-hidden')).equals(null)
    await settle(500)
    expect(slot()).equals(null)
    expect(line(at).querySelectorAll('[aria-hidden="true"]')).length(0)
    // The Undo: open as it was, then shutting, its chevron still drawn in it.
    await become({ ...games.pitched, playsDigest: 'undone' })
    expect(slot()!.getAttribute('aria-hidden')).equals('true')
    expect(slot()!.firstElementChild!.childElementCount).equals(1)
    expect(parseFloat(slot()!.style.width)).greaterThan(0)
    await settle(500)
    expect(parseFloat(slot()!.style.width)).equals(0)
  })

  it('keeps a live line’s chevron the room the phone draws it in', async () => {
    const motion = preferMotion(false)
    const get = Dimensions.get.bind(Dimensions)
    restore = () => {
      motion()
      Dimensions.get = get
    }
    const size = { ...get('window'), fontScale: 2 }
    Dimensions.get = () => size
    const { client } = clientFor(async () => games.stored)
    await mount(
      <PlaysTab
        client={client}
        game={{ ...game, status: 'inProgress' }}
        signedIn
        onSignIn={() => undefined}
      />
    )
    const { rem, cardContentInsetRem } = tsBallpark
    const widths = [
      ...line(games.stored.currentPlay!.about.atBatIndex).querySelectorAll(
        'div'
      )
    ].map(node => node.style.width)
    expect(widths).includes(`${rem(2 * 1.25 + cardContentInsetRem)}px`)
  })

  it('draws no other half again for a pitch', async () => {
    let draws = 0
    restore = preferMotion(false)
    const { client } = clientFor(async () => games.start)
    const { socket, send } = fakeSocket()
    // Each half's heading asks for its label once a draw of the half.
    await mount(
      <PlaysTab
        client={client}
        game={{ ...game, status: 'inProgress' }}
        signedIn
        onSignIn={() => undefined}
        socket={socket}
      />
    )
    const watched = testIds('plays-half-').slice(0, -1)
    const observer = new window.MutationObserver(records => {
      draws += records.length
    })
    for (const id of watched)
      observer.observe(byId(id)!, {
        attributes: true,
        childList: true,
        characterData: true,
        subtree: true
      })
    await send(change(editsBetween(games.start, games.pitched)))
    await settle(300)
    observer.disconnect()
    expect(watched.length).greaterThan(0)
    expect(draws).equals(0)
  })
})

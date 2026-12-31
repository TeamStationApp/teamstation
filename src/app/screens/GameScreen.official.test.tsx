import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { GestureHandlerRootView } from 'react-native-gesture-handler'

import {
  asGameDetail,
  type GameDetail,
  TeamStationClient
} from '../../common/api'
import { asEventInfo } from '../../common/eventInfo'
import { settle } from '../../test/gameFormDom'
import { HeaderSlotProvider } from '../components/headerSlot'
import { ThemeProvider } from '../theme/ThemeContext'
import { GameScreen } from './GameScreen'

let root: Root | undefined
let headerRoot: Root | undefined
/** What the screen handed the header to show once its hero scrolls away. */
let handed: React.ReactNode[] = []
afterEach(async () => {
  await act(async () => headerRoot?.unmount())
  await act(async () => root?.unmount())
  root = undefined
  headerRoot = undefined
  handed = []
  document.body.replaceChildren()
})

/** The Eagles (away) forfeit to the Owls (home): 7–0 to the Owls. */
const AWAY_FORFEITS = {
  kind: 'forfeit',
  forfeitingTeamId: 'away',
  homeScore: 7,
  awayScore: 0
}

function clientFor(fields: Record<string, unknown>): TeamStationClient {
  const game: GameDetail = asGameDetail({
    id: 'g1',
    nonMemberView: false,
    homeTeamId: 'home',
    awayTeamId: 'away',
    homeTeamName: 'Owls',
    awayTeamName: 'Eagles',
    divisionId: null,
    startAt: '2027-04-10T18:00:00Z',
    endAt: '2027-04-10T20:00:00Z',
    venue: null,
    status: 'final',
    homeScore: null,
    awayScore: null,
    ingestStatus: 'none',
    ingestMessage: null,
    videos: [],
    canScore: false,
    assignedRoles: { away: [], home: [] },
    hasScoringEvents: false,
    ...fields
  })
  const client = new TeamStationClient({ baseUrl: '/api/v1' })
  client.game = async () => ({ ...game })
  client.teams = async () => []
  client.boxScore = async () => ({
    batting: [],
    pitching: [],
    stats: undefined
  })
  client.gameScheduling = async () => ({
    game: {
      homeTeamId: 'home',
      awayTeamId: 'away',
      divisionId: null,
      startAt: game.startAt!,
      venue: null,
      outsideTournament: null,
      status: 'scheduled',
      exhibition: false,
      timezone: 'UTC'
    },
    version: 'a'.repeat(64),
    canPropose: false,
    withdrawTeamIds: [],
    administeredTeamIds: [],
    canSwap: false,
    plays: undefined
  })
  client.eventInfo = async () =>
    asEventInfo({
      id: 'g1',
      eventKind: 'game',
      title: null,
      teamId: 'home',
      teamName: 'Owls',
      startAt: game.startAt,
      endAt: game.endAt ?? null,
      timezone: 'UTC',
      venue: null,
      address: null,
      latitude: null,
      longitude: null,
      status: game.status,
      canManage: false,
      attendees: [],
      replyUserIds: []
    })
  return client
}

async function renderGame(
  fields: Record<string, unknown>
): Promise<HTMLElement> {
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  const client = clientFor(fields)
  await act(async () => {
    root!.render(
      <ThemeProvider>
        <HeaderSlotProvider
          headerHeight={56}
          onHandoff={node => {
            handed.push(node)
          }}
        >
          <GestureHandlerRootView>
            <GameScreen signedIn client={client} gameId="g1" />
          </GestureHandlerRootView>
        </HeaderSlotProvider>
      </ThemeProvider>
    )
  })
  await settle(50)
  const hero = document.querySelector<HTMLElement>('[data-testid="event-hero"]')
  expect(hero, 'the hero').not.equals(null)
  return hero!
}

/** The score the header pins once the hero scrolls away, as text. */
async function pinnedHeader(): Promise<string> {
  const host = document.createElement('div')
  document.body.append(host)
  headerRoot = createRoot(host)
  await act(async () => {
    headerRoot!.render(
      <ThemeProvider>{handed.filter(Boolean).at(-1)}</ThemeProvider>
    )
  })
  return host.textContent ?? ''
}

/** Owls, at home, are the winner: the star is said with their name, and stands by it. */
function expectOwlsWon(hero: HTMLElement): void {
  expect(hero.querySelector('[aria-label="Owls ★"]')).not.equals(null)
  expect(hero.querySelector('[aria-label="Eagles ★"]')).equals(null)
  const stars = [...hero.querySelectorAll('[data-testid="game-hero-star"]')]
  expect(
    stars.map(star => star.textContent?.includes('★') === true)
  ).deep.equals([false, true])
}

describe("a forfeited game's header", () => {
  it('reads the forfeit alone in capitals, without the played score, over the official score, the home side the winner', async () => {
    const hero = await renderGame({
      awayScore: 4,
      homeScore: 9,
      officialResult: AWAY_FORFEITS
    })
    const words = hero.textContent ?? ''
    const status = 'FORFEIT 7–0'
    expect(words).includes(status)
    expect(words).not.includes('Final')
    // Below the status, the sides: the official 7 and 0, not the played 4 and 9.
    const sides = words.slice(words.indexOf(status) + status.length)
    expectOwlsWon(hero)
    expect(sides).matches(/Eagles[^0-9]*0/)
    expect(sides).matches(/Owls[^0-9]*7/)
    expect(sides).not.includes('4')
    expect(sides).not.includes('9')
    // The pinned header, once the hero scrolls away, keeps the official score.
    const pinned = await pinnedHeader()
    expect(pinned).matches(/Eagles[^0-9]*0/)
    expect(pinned).matches(/Owls[^0-9]*7/)
    expect(pinned).not.includes('4')
    expect(pinned).not.includes('9')
  })

  it('reads the forfeit alone when the game was never played', async () => {
    const hero = await renderGame({ officialResult: AWAY_FORFEITS })
    const words = hero.textContent ?? ''
    expect(words).includes('FORFEIT 7–0')
    expect(words).not.includes('Final')
    expectOwlsWon(hero)
    const pinned = await pinnedHeader()
    expect(pinned).matches(/Eagles[^0-9]*0/)
    expect(pinned).matches(/Owls[^0-9]*7/)
    expect(pinned).not.includes('–')
  })

  it('reads FINAL over the played score when there is no official result', async () => {
    const hero = await renderGame({ awayScore: 4, homeScore: 9 })
    const words = hero.textContent ?? ''
    expect(words).includes('FINAL')
    expect(words).not.includes('FORFEIT')
    expect(words).not.includes('Forfeit')
    expect(words).matches(/Eagles[^0-9]*4/)
    expect(words).matches(/Owls[^0-9]*9/)
    expectOwlsWon(hero)
    const pinned = await pinnedHeader()
    expect(pinned).matches(/Eagles[^0-9]*4/)
    expect(pinned).matches(/Owls[^0-9]*9/)
  })
})

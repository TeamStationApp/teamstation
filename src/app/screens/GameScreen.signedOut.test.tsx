import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { GestureHandlerRootView } from 'react-native-gesture-handler'

import {
  asGameDetail,
  asVideoSummary,
  type GameDetail,
  type HighlightsResponse,
  TeamStationClient,
  type VideoSummary
} from '../../common/api'
import {
  find,
  mount,
  preferMotion,
  press,
  redraw,
  settle,
  text,
  unmount
} from '../../test/gameFormDom'
import { lstrings } from '../locales/strings'
import { GameScreen } from './GameScreen'

/**
 * The highlights section of a game's Watch tab: its login card, its indicator,
 * its lines and its list, and how each gives way to the next. The list is
 * asked for by whoever is signed in, and by nobody else.
 */
const videoOf = (id: string, title: string): VideoSummary =>
  asVideoSummary({
    id,
    title,
    numCameras: 1,
    kind: 'primary',
    status: 'ready',
    storage: 'local',
    startAt: '2026-05-02T18:30:00Z',
    durationSec: 300,
    width: 1920,
    height: 1080,
    codecs: null,
    posterUrl: `https://example.test/${id}.jpg`
  })

const gameWith = (videos: VideoSummary[]): GameDetail => ({
  ...asGameDetail({
    id: 'g1',
    nonMemberView: false,
    homeTeamId: 'home',
    awayTeamId: 'away',
    homeTeamName: 'Owls',
    awayTeamName: 'Eagles',
    divisionId: null,
    startAt: '2026-05-02T18:00:00Z',
    endAt: '2026-05-02T20:00:00Z',
    venue: null,
    status: 'final',
    homeScore: 5,
    awayScore: 3,
    ingestStatus: 'none',
    ingestMessage: null,
    videos: []
  }),
  videos
})

const listOf = (...titles: string[]): HighlightsResponse => ({
  withheld: null,
  droppedCount: 0,
  highlights: titles.map((title, index) => ({
    eventId: `evt_${title}`,
    atBatIndex: index,
    title,
    startOffsetSec: 10 * index + 5,
    playOffsetSec: 10 * index + 8,
    eventType: 'single',
    isScoringPlay: false,
    stillUrl: 'https://example.test/still.jpg',
    description: `${title} in a sentence`
  }))
})
const withheld = (reason: string): HighlightsResponse => ({
  withheld: reason,
  droppedCount: 0,
  highlights: []
})

/** One ask for a list, answered when the test says. */
interface Ask {
  videoId: string
  answer: (found: HighlightsResponse) => Promise<void>
  fail: () => Promise<void>
}

describe('the highlights of a game, signed in and out', function () {
  this.timeout(20000)

  let restoreMotion: () => void
  let asks: Ask[]
  let signIns: number
  let client: TeamStationClient
  let game: GameDetail

  beforeEach(() => {
    restoreMotion = preferMotion(false)
    asks = []
    signIns = 0
    game = gameWith([videoOf('v1', 'Home plate'), videoOf('v2', 'Outfield')])
    client = new TeamStationClient({ baseUrl: '/api/v1' })
    client.game = async () => ({ ...game })
    client.teams = async () => []
    client.divisionTeams = async () => []
    client.boxScore = async () => ({
      batting: [],
      pitching: [],
      stats: undefined
    })
    client.eventInfo = async () => {
      throw new Error('not an event manager')
    }
    client.gameScheduling = async () => {
      throw new Error('not a scheduler')
    }
    client.playback = async () => await new Promise(() => undefined)
    client.wallTimeline = async () => await new Promise(() => undefined)
    client.highlights = async videoId =>
      await new Promise((resolve, reject) => {
        asks.push({
          videoId,
          answer: async found => {
            await act(async () => {
              resolve(found)
            })
          },
          fail: async () => {
            await act(async () => {
              reject(new Error('no signal'))
            })
          }
        })
      })
  })
  afterEach(async () => {
    await unmount()
    restoreMotion()
  })

  const screen = (signedIn: boolean | null): React.ReactElement => (
    <GestureHandlerRootView>
      <GameScreen
        client={client}
        gameId="g1"
        signedIn={signedIn}
        initialTab="watch"
        onSignIn={() => {
          signIns++
        }}
      />
    </GestureHandlerRootView>
  )
  const byId = (id: string): HTMLElement | null =>
    document.querySelector<HTMLElement>(`[data-testid="${id}"]`)
  /** What the section draws: more than one while one gives way to another. */
  const layers = (): string[] =>
    [
      ...document.querySelectorAll<HTMLElement>(
        '[data-testid^="highlights-shown-"]'
      )
    ].map(node => node.dataset.testid!.slice('highlights-shown-'.length))
  /** Taps a camera of the strip under the picture. */
  const camera = async (name: string): Promise<void> => {
    const tab = [
      ...document.querySelectorAll<HTMLElement>('[role="tab"]')
    ].find(node => node.getAttribute('aria-label') === name)
    expect(tab, name).not.equals(undefined)
    await act(async () => {
      tab!.click()
    })
  }
  const LINES = [
    lstrings.highlights_none,
    lstrings.highlights_none_named,
    lstrings.game_score_mismatch,
    lstrings.highlights_scored_after
  ]
  const noLine = (): void => {
    for (const line of LINES) expect(text()).not.includes(line)
  }

  it('shows a login card signed out, and never asks for the list', async () => {
    await mount(screen(false))
    expect(layers()).deep.equals(['login'])
    const card = byId('highlights-login')!
    expect(card.textContent).equals(
      lstrings.highlights_login + lstrings.highlights_login_button
    )
    expect(text()).includes(lstrings.game_highlights)
    noLine()
    expect(asks).lengthOf(0)
    // The poster stays, and the card's own button logs in.
    expect(find('Play game video')).not.equals(undefined)
    await act(async () => {
      card.querySelector<HTMLElement>('[role="button"]')!.click()
    })
    expect(signIns).equals(1)
  })

  it('shows no section for a game with no video', async () => {
    game = gameWith([])
    await mount(screen(false))
    expect(layers()).deep.equals([])
    expect(byId('highlights-login')).equals(null)
  })

  it('asks nothing while the session loads, once on login, and waits for the answer', async () => {
    await mount(screen(null))
    expect(layers()).deep.equals(['loading'])
    expect(asks).lengthOf(0)
    await redraw(screen(true))
    await settle()
    expect(asks.map(ask => ask.videoId)).deep.equals(['v1'])
    expect(layers()).deep.equals(['loading'])
    noLine()
    await asks[0].answer(listOf('Single: Rod C', 'Double: Tony O'))
    // The indicator fades as the list comes in over it.
    expect(layers()).deep.equals(['loading', 'list:v1'])
    noLine()
    await settle(600)
    expect(layers()).deep.equals(['list:v1'])
    expect(find('Play highlight: Single: Rod C')).not.equals(undefined)
    expect(asks).lengthOf(1)
  })

  it('crosses from the login card to the list, and back with no name left', async () => {
    await mount(screen(false))
    await redraw(screen(true))
    expect(layers()).deep.equals(['login', 'loading'])
    await settle(600)
    await asks[0].answer(listOf('Single: Rod C'))
    await settle(600)
    await press('Play highlight: Single: Rod C')
    expect(text()).includes('Single: Rod C in a sentence')

    await redraw(screen(false))
    expect(text()).not.includes('Single: Rod C in a sentence')
    await settle(600)
    expect(layers()).deep.equals(['login'])
    expect(text()).not.includes('Rod C')
    // Logged in again, the list is asked for again, and none is held over.
    await redraw(screen(true))
    await settle(600)
    expect(asks).lengthOf(2)
    expect(layers()).deep.equals(['loading'])
  })

  it('says why there is no list, for a withheld answer and for a failed one', async () => {
    await mount(screen(true))
    await asks[0].answer(withheld('scoreMismatch'))
    await settle(600)
    expect(layers()).deep.equals(['message:game_score_mismatch'])
    expect(text()).includes(lstrings.game_score_mismatch)
    await camera('Outfield')
    await settle()
    await asks[1].fail()
    await settle(600)
    expect(layers()).deep.equals(['message:highlights_none'])
    expect(text()).includes(lstrings.highlights_none)
    expect(text()).not.includes(lstrings.game_score_mismatch)
  })

  it('keeps one camera’s list until the other’s is in, then crosses to it and eases to its height', async () => {
    const section = (): HTMLElement => byId('highlights-shown')!
    /** jsdom lays nothing out: says how tall the section's content is. */
    const tall = async (height: number): Promise<void> => {
      await act(async () => {
        const inner = section().firstElementChild as HTMLElement & {
          __reactLayoutHandler?: (event: unknown) => void
        }
        inner.__reactLayoutHandler?.({
          nativeEvent: { layout: { x: 0, y: 0, width: 300, height } }
        })
      })
    }
    await mount(screen(true))
    await asks[0].answer(listOf('Single: Rod C', 'Double: Tony O', 'Walk: X'))
    await tall(400)
    await settle(700)
    await camera('Outfield')
    await settle()
    expect(asks.map(ask => ask.videoId)).deep.equals(['v1', 'v2'])
    expect(layers()).deep.equals(['list:v1'])
    expect(find('Play highlight: Double: Tony O')).not.equals(undefined)

    await asks[1].answer(listOf('Single: Rod C'))
    expect(layers()).deep.equals(['list:v1', 'list:v2'])
    await tall(150)
    await settle(20)
    expect(parseFloat(section().style.height)).within(150.01, 399.99)
    await settle(700)
    expect(section().style.height).equals('150px')
    expect(layers()).deep.equals(['list:v2'])
    expect(find('Play highlight: Double: Tony O')).equals(undefined)
  })

  it('crosses from one line to another, and stays put for the same video’s next answer', async () => {
    await mount(screen(true))
    await asks[0].answer(withheld('scoredAfterRecording'))
    await settle(600)
    await camera('Outfield')
    await settle()
    expect(layers()).deep.equals(['message:highlights_scored_after'])
    await asks[1].answer({ withheld: null, droppedCount: 2, highlights: [] })
    expect(layers()).deep.equals([
      'message:highlights_scored_after',
      'message:highlights_none_named'
    ])
    await settle(600)
    expect(layers()).deep.equals(['message:highlights_none_named'])

    await camera('Home plate')
    await settle()
    await asks[2].answer(listOf('Single: Rod C'))
    await settle(600)
    // Another client, as after a token's renewal, asks again.
    const renewed = Object.assign(
      new TeamStationClient({ baseUrl: '/api/v1' }),
      client
    )
    client = renewed
    await redraw(screen(true))
    await settle()
    await asks.at(-1)!.answer(listOf('Single: Rod C', 'Double: Tony O'))
    expect(layers()).deep.equals(['list:v1'])
    expect(find('Play highlight: Double: Tony O')).not.equals(undefined)
  })
})

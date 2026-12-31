import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { GestureHandlerRootView } from 'react-native-gesture-handler'

import {
  asGameDetail,
  asHighlightsResponse,
  asVideoSummary,
  type GameDetail,
  TeamStationClient
} from '../../common/api'
import type { GameRecap } from '../../common/gameRecap'
import type { GameSocket, GameSocketEvent } from '../../common/gameSocket'
import { preferMotion } from '../../test/gameFormDom'
import { NoticesProvider, ScreenNotices } from '../../test/screenNotices'
import { steadily } from '../../test/steadyClock'
import { lstrings } from '../locales/strings'
import { ThemeProvider } from '../theme/ThemeContext'
import { GameScreen } from './GameScreen'

/**
 * The Recap section of a game's page: which section a page opens on and
 * stays on, as its game goes final, changes and is reopened. What the section
 * shows is `GameRecapSection.test.tsx`; its reads are `useGameRecap.test.tsx`.
 */

const RECAP: GameRecap = {
  status: 'ready',
  document: {
    headline: 'Owls hold on',
    dateLine: 'Saturday, April 10',
    paragraphs: [[{ text: 'The Owls won 5-3.', kind: 'totals', plays: [] }]]
  },
  clips: {}
}

const LIVE_VIDEO = asVideoSummary({
  id: 'v1',
  gameId: 'g1',
  title: 'Home plate',
  numCameras: 1,
  kind: 'primary',
  status: 'live',
  storage: 'local',
  startAt: '2027-04-10T18:00:00Z',
  durationSec: 300,
  width: 1920,
  height: 1080,
  codecs: null,
  posterUrl: null
})

const FINAL: Partial<GameDetail> = {
  status: 'final',
  homeScore: 5,
  awayScore: 3,
  hasScoringEvents: true,
  hasRecap: true
}
/** The same game before its last out. */
const PLAYING: Partial<GameDetail> = {
  status: 'inProgress',
  homeScore: 5,
  awayScore: 3,
  hasScoringEvents: true,
  hasRecap: false
}

let root: Root | undefined
let restore: () => void = () => undefined
const listeners = new Set<(event: GameSocketEvent) => void>()
const socket: Pick<GameSocket, 'subscribe'> = {
  subscribe: (_gameId, listener) => {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }
}

interface Page {
  /** The recap reads made, by game. */
  reads: string[]
  /** The addresses the page reported. */
  tabs: string[]
  /** The game is now this, and the server says it changed. */
  becomes: (fields: Partial<GameDetail>) => Promise<void>
  render: (props?: Partial<ScreenProps>) => Promise<void>
}
type ScreenProps = React.ComponentProps<typeof GameScreen>

function pageOf(
  fields: Partial<GameDetail>,
  options: {
    recap?: GameRecap
    /** What the device kept of the game from before. */
    kept?: Partial<GameDetail>
    /** Holds the server's answer until this resolves. */
    held?: Promise<void>
  } = {}
): Page {
  let now = fields
  const gameNow = (of = now): GameDetail => ({
    ...asGameDetail({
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
      status: 'scheduled',
      homeScore: null,
      awayScore: null,
      ingestStatus: 'none',
      ingestMessage: null,
      videos: [],
      canScore: false,
      assignedRoles: { away: [], home: [] }
    }),
    ...of
  })
  const reads: string[] = []
  const tabs: string[] = []
  const client = new TeamStationClient({ baseUrl: '/api/v1' })
  client.game = async () => {
    await options.held
    return gameNow()
  }
  client.cached = (async () =>
    options.kept == null ? undefined : gameNow(options.kept)) as never
  client.gameRecap = async gameId => {
    reads.push(gameId)
    return options.recap ?? RECAP
  }
  client.teams = async () => []
  client.divisionTeams = async () => []
  client.roster = async () => []
  client.highlights = async () =>
    asHighlightsResponse({ withheld: null, droppedCount: 0, highlights: [] })
  client.boxScore = async () => ({
    batting: [],
    pitching: [],
    stats: undefined
  })
  client.gameEvents = async () => await new Promise(() => undefined)
  client.playback = async () => await new Promise(() => undefined)
  client.wallTimeline = async () => await new Promise(() => undefined)
  const notices = new ScreenNotices()
  const render = async (props: Partial<ScreenProps> = {}): Promise<void> => {
    if (root == null) {
      const host = document.createElement('div')
      document.body.append(host)
      root = createRoot(host)
    }
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <NoticesProvider notices={notices}>
            <GestureHandlerRootView>
              <GameScreen
                signedIn
                client={client}
                gameId="g1"
                socket={socket}
                onTab={tab => {
                  tabs.push(tab)
                }}
                {...props}
              />
            </GestureHandlerRootView>
          </NoticesProvider>
        </ThemeProvider>
      )
    })
    await settle()
  }
  return {
    reads,
    tabs,
    render,
    becomes: async next => {
      now = next
      const resync: GameSocketEvent = { type: 'resync', gameId: 'g1' }
      await act(async () => {
        for (const listener of [...listeners]) listener(resync)
      })
      await settle()
    }
  }
}

async function settle(milliseconds = 60): Promise<void> {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, milliseconds))
  })
}

/** The pills that stand, not one on its way out. */
const pills = (): string[] => [
  ...new Set(
    [...document.querySelectorAll('[role="tab"]')]
      .filter(tab => tab.closest('[aria-hidden="true"]') == null)
      .map(tab => tab.textContent ?? '')
  )
]
const selected = (): string | null =>
  [...document.querySelectorAll('[role="tab"][aria-selected="true"]')].find(
    tab => tab.closest('[aria-hidden="true"]') == null
  )?.textContent ?? null
async function choose(label: string): Promise<void> {
  await act(async () => {
    ;[...document.querySelectorAll<HTMLElement>('[role="tab"]')]
      .find(
        tab =>
          tab.getAttribute('aria-label') === label &&
          tab.closest('[aria-hidden="true"]') == null
      )!
      .click()
  })
  await settle()
}
const page = (key: string): HTMLElement | null =>
  document.querySelector<HTMLElement>(`[data-page="${key}"]`)
/** Which way a page lies from its place, while it slides. */
const offset = (key: string): number => {
  const at = /translateX\((-?[\d.]+)px\)/.exec(page(key)?.style.transform ?? '')
  return at == null ? 0 : Number(at[1])
}

/** jsdom lays nothing out: how wide a page is, for one that slides. */
function sizeWindow(width: number, height: number): void {
  for (const [name, value] of [
    ['clientWidth', width],
    ['clientHeight', height]
  ] as const)
    Object.defineProperty(document.documentElement, name, {
      configurable: true,
      value
    })
  window.dispatchEvent(new window.Event('resize'))
}

describe('the Recap pill', function () {
  this.timeout(20000)
  beforeEach(() => {
    sizeWindow(402, 874)
    restore = preferMotion(true)
    listeners.clear()
  })
  afterEach(async () => {
    await act(async () => root?.unmount())
    root = undefined
    document.body.replaceChildren()
    restore()
    sizeWindow(0, 0)
  })

  it('is first, and what the page of a final game opens on', async () => {
    const { render, reads, tabs } = pageOf(FINAL)
    await render()
    expect(pills()).deep.equals([
      'Recap',
      'Box score',
      'Videos',
      'Plays',
      'Info'
    ])
    expect(selected()).equals('Recap')
    expect(document.body.textContent).includes('Owls hold on')
    expect(reads).deep.equals(['g1'])
    expect(tabs).deep.equals([])
    // Read anew each time it is opened.
    await choose('Info')
    expect(document.body.textContent).not.includes('Owls hold on')
    await choose('Recap')
    expect(reads).deep.equals(['g1', 'g1'])
    expect(tabs).deep.equals(['info', 'recap'])
  })

  for (const [name, fields, label] of [
    ['a final game with no recap', { ...FINAL, hasRecap: false }, 'Box score'],
    ['a game being played', PLAYING, 'Box score'],
    [
      'a cancelled game',
      { status: 'cancelled', startAt: '2099-04-10T18:00:00Z' },
      'Info'
    ],
    [
      'an event that is not a game',
      { ...FINAL, eventKind: 'event', title: 'Team dinner' },
      'Info'
    ]
  ] as Array<[string, Partial<GameDetail>, string]>)
    it(`is not there on ${name}, asked for or not`, async () => {
      const { render, reads } = pageOf(fields)
      await render()
      expect(pills()).not.includes('Recap')
      expect(selected()).equals(label)
      await act(async () => root?.unmount())
      root = undefined
      document.body.replaceChildren()
      const asked = pageOf(fields)
      await asked.render({ initialTab: 'recap' })
      expect(pills()).not.includes('Recap')
      expect(selected()).equals(label)
      expect(document.querySelector('[data-testid="game-recap"]')).equals(null)
      expect([...reads, ...asked.reads]).deep.equals([])
      expect(asked.tabs).deep.equals([label === 'Info' ? 'info' : 'boxScore'])
    })

  it('opens from its address, and gives way to another section’s', async () => {
    const { render, reads, tabs } = pageOf(FINAL)
    await render({ initialTab: 'recap' })
    expect(selected()).equals('Recap')
    expect(reads).deep.equals(['g1'])
    await act(async () => root?.unmount())
    root = undefined
    const other = pageOf(FINAL)
    await other.render({ initialTab: 'info' })
    expect(selected()).equals('Info')
    expect(other.reads).deep.equals([])
    expect(tabs).deep.equals([])
  })

  it('comes to a viewer whose game goes final, and moves neither one left on Videos nor one who tapped', async () => {
    const videos = [LIVE_VIDEO]
    const left = pageOf({ ...PLAYING, videos })
    await left.render()
    expect(selected()).equals('Videos')
    await left.becomes({ ...FINAL, videos })
    expect(pills()[0]).equals('Recap')
    expect(selected()).equals('Videos')
    expect(left.reads).deep.equals([])
    await act(async () => root?.unmount())
    root = undefined
    document.body.replaceChildren()
    const tapped = pageOf(PLAYING)
    await tapped.render()
    await choose('Info')
    await tapped.becomes(FINAL)
    expect(pills()[0]).equals('Recap')
    expect(selected()).equals('Info')
    await choose('Recap')
    expect(document.body.textContent).includes('Owls hold on')
  })

  it('keeps a viewer on Recap through a later change of the game', async () => {
    const { render, becomes } = pageOf(FINAL)
    await render()
    await becomes({ ...FINAL, homeScore: 6 })
    expect(selected()).equals('Recap')
    await becomes({ ...FINAL, homeScore: 6, videos: [LIVE_VIDEO] })
    expect(selected()).equals('Recap')
  })

  it('opens the page by the server’s answer, not by a copy the device kept', async () => {
    let answer: () => void = () => undefined
    const { render } = pageOf(FINAL, {
      kept: PLAYING,
      held: new Promise<void>(resolve => {
        answer = resolve
      })
    })
    await render()
    expect(selected()).equals('Box score')
    await act(async () => {
      answer()
    })
    await settle()
    expect(selected()).equals('Recap')
  })

  it('is a wall to a non-member and a guest, whose page asks for no recap', async () => {
    const outsider = pageOf({ ...FINAL, nonMemberView: true })
    await outsider.render()
    expect(selected()).equals('Recap')
    expect(document.body.textContent).includes(lstrings.recap_members_only)
    expect(outsider.reads).deep.equals([])
    // Let in, the recap is read where they stand.
    await outsider.becomes(FINAL)
    expect(outsider.reads).deep.equals(['g1'])
    expect(document.body.textContent).includes('Owls hold on')
    await act(async () => root?.unmount())
    root = undefined
    document.body.replaceChildren()
    const guest = pageOf({ ...FINAL, nonMemberView: true })
    await guest.render({ signedIn: false })
    expect(document.body.textContent).includes(lstrings.recap_members_only)
    expect(guest.reads).deep.equals([])
  })

  it('turns to the next section when the server has no recap after all, and puts right an address that named Recap', async () => {
    for (const asked of [false, true]) {
      const { render, tabs } = pageOf(FINAL, {
        recap: { status: 'absent', document: null, clips: {} }
      })
      await render(asked ? { initialTab: 'recap' } : {})
      expect(selected()).equals('Box score')
      expect(tabs).deep.equals(asked ? ['boxScore'] : [])
      await act(async () => root?.unmount())
      root = undefined
      document.body.replaceChildren()
    }
  })

  it(
    'goes when the game is reopened: the article slides out as the next section slides in, with no empty frame',
    steadily(async () => {
      restore()
      restore = preferMotion(false)
      for (const [fields, next, key, asked] of [
        [PLAYING, 'Box score', 'boxScore', false],
        [PLAYING, 'Box score', 'boxScore', true],
        [{ ...PLAYING, videos: [LIVE_VIDEO] }, 'Videos', 'watch', true]
      ] satisfies Array<
        [Parameters<typeof pageOf>[0], string, string, boolean]
      >) {
        const { render, becomes, tabs } = pageOf({
          ...FINAL,
          videos: fields === PLAYING ? [] : [LIVE_VIDEO]
        })
        await render(asked ? { initialTab: 'recap' } : {})
        await settle(400)
        expect(selected()).equals('Recap')
        expect(document.body.textContent).includes('Owls hold on')
        await becomes(fields)
        expect(selected()).equals(next)
        // An address that names Recap is put right; one that names nothing stands.
        expect(tabs).deep.equals(asked ? [key] : [])
        // Both on the page, the article to the left of what takes over.
        const leaving = key === 'watch' ? 'sections' : 'recap'
        expect(document.body.textContent).includes('Owls hold on')
        expect(page(leaving)!.getAttribute('aria-hidden')).equals('true')
        expect(page(key)).not.equals(null)
        if (key !== 'watch') {
          expect(offset('recap')).lessThan(0)
          expect(offset(key)).greaterThan(0)
        }
        // The hero of the page that comes changes as one that stays does.
        const status = [
          ...document.querySelectorAll('[data-testid="game-hero-status"]')
        ].at(-1)!
        expect(status.textContent).match(/final/i)
        expect(status.textContent).match(/in progress/i)
        await settle(700)
        expect(
          document.querySelector('[data-testid="game-hero-status"]')!
            .textContent
        ).not.match(/final/i)
        expect(document.body.textContent).not.includes('Owls hold on')
        expect(pills()).not.includes('Recap')
        await act(async () => root?.unmount())
        root = undefined
        document.body.replaceChildren()
        listeners.clear()
      }
    })
  )

  it('slides Plays out too, when an undo takes the game’s only pitch', async () => {
    restore()
    restore = preferMotion(false)
    const upcoming = { startAt: '2099-04-10T18:00:00Z', homeScore: null }
    const { render, becomes, tabs } = pageOf({ ...PLAYING, ...upcoming })
    await render({ initialTab: 'plays' })
    await settle(400)
    await becomes({ ...PLAYING, ...upcoming, hasScoringEvents: false })
    expect(selected()).equals('Info')
    expect(tabs).deep.equals(['info'])
    expect(page('plays')!.getAttribute('aria-hidden')).equals('true')
    expect(page('info')).not.equals(null)
    await settle(700)
    expect(page('plays')).equals(null)
  })

  describe('a sentence that has a video', () => {
    const WITH_CLIP: GameRecap = {
      status: 'ready',
      document: {
        headline: 'Owls hold on',
        dateLine: 'Saturday, April 10',
        paragraphs: [[{ text: 'Alder Q. doubled.', kind: 'play', plays: [4] }]]
      },
      clips: { 4: { videoId: 'v1', start: 30, end: 42 } }
    }
    const videos = [{ ...LIVE_VIDEO, status: 'ready' as const }]
    const at = (testId: string): HTMLElement | null =>
      document.querySelector<HTMLElement>(`[data-testid="${testId}"]`)
    const tapSentence = async (): Promise<void> => {
      await act(async () => {
        document.querySelector<HTMLElement>('[role="link"]')!.click()
      })
      await settle()
    }

    it('opens its player under the pills, and closes it when the video goes', async () => {
      const { render, becomes } = pageOf(
        { ...FINAL, videos },
        { recap: WITH_CLIP }
      )
      await render()
      expect(at('clip-player-slot')).not.equals(null)
      expect(at('recap-player')).equals(null)
      await tapSentence()
      const player = at('recap-player')!
      expect(at('pill-band')!.contains(player)).equals(true)
      expect(at('recap-columns')).equals(null)
      const surface = player.querySelector<HTMLElement>('video')!
      expect(surface).not.equals(null)
      // Of a 402 by 874 window: the column's width, 16:9.
      expect(at('game-recap')!.contains(player)).equals(false)
      await becomes({ ...FINAL, videos: [] })
      expect(at('recap-player')).equals(null)
      expect(selected()).equals('Recap')
      expect(document.body.textContent).includes('Owls hold on')
    })

    it('closes it as another section is opened, and shows none on coming back', async () => {
      const { render } = pageOf({ ...FINAL, videos }, { recap: WITH_CLIP })
      await render()
      await tapSentence()
      expect(at('recap-player')).not.equals(null)
      await choose('Info')
      await settle(300)
      expect(at('recap-player')).equals(null)
      await choose('Recap')
      expect(at('recap-player')).equals(null)
    })

    it('stands beside the article in a window held sideways, and goes under the pills once it is upright', async () => {
      sizeWindow(874, 402)
      const { render } = pageOf({ ...FINAL, videos }, { recap: WITH_CLIP })
      await render()
      expect(at('clip-player-slot')).equals(null)
      expect(at('recap-columns')!.contains(at('recap-article'))).equals(true)
      await tapSentence()
      expect(at('recap-peg')!.contains(at('recap-player'))).equals(true)
      const width = Number.parseFloat(at('recap-peg')!.style.width)
      expect(width * (9 / 16)).at.least(150)
      await act(async () => {
        sizeWindow(402, 874)
      })
      await settle()
      expect(at('recap-columns')).equals(null)
      expect(at('pill-band')!.contains(at('recap-player'))).equals(true)
    })
  })

  it('drops an answer for the game the page has left', async () => {
    const { render } = pageOf(FINAL)
    await render()
    expect(selected()).equals('Recap')
    await render({ gameId: 'g2' })
    expect(selected()).equals('Recap')
  })
})

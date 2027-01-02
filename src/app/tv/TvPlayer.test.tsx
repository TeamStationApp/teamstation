import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act, Profiler } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import {
  AccessibilityInfo,
  Animated,
  BackHandler,
  LayoutAnimation,
  Platform
} from 'react-native'
// @ts-expect-error -- react-native-web's own files have no types.
import AnimatedImplementation from 'react-native-web/dist/vendor/react-native/Animated/AnimatedImplementation'

import {
  asVideoGame,
  type BoardStep,
  type LineScoreStep,
  type TeamStationClient
} from '../../common/api'
import type { GameStatistics } from '../../common/gameStatistics'
import {
  defaultSponsorSettings,
  type LogoPlacement,
  type ScoreboardOverlay
} from '../../common/nodeSettings'
import {
  type ReplayBoxScore,
  teamPitchingLine
} from '../../common/replay/replayBoxScore'
import { exitWipes, SCOREBOARD_BOARD_SIZE } from '../../common/scoreboard'
import type { GameSponsors } from '../../common/sponsors/types'
import type { WallTimeline } from '../../common/wallTimeline'
import {
  fakeClock,
  type FakeSocket,
  fakeSockets
} from '../../test/fakeScoreboardSocket'
import { nativeStatistics } from '../../test/gameStatisticsFixture'
import { rememberMotion, restoreMotion } from '../../test/motionPreference'
import {
  boardStep,
  layOutBoards,
  SHOWN_OVERLAY
} from '../../test/overlayFixtures'
import { replayContext, scored } from '../../test/replayGameFixture'
import { windowSize } from '../../test/tessTestKit'
import {
  emitTvDirection,
  emitTvPan,
  panRequests
} from '../../test/tvRemoteRuntime'
import {
  BOARD_POLL_MS,
  LOOK_BACK_MS,
  NOTICE_DEBOUNCE_MS
} from '../player/scoreboardOverlay/useBoardTimeline'
import { logoRect } from '../player/sponsors/overlayRects'
import { ALIVE } from '../scoreboard/scoreboardSocket'
import { textWidth } from '../screens/statColumns'
import { timelineFor } from './playbackTimeline'
import { TvPlayer } from './TvPlayer'

const game = asVideoGame({
  id: 'game',
  homeTeamId: 'home',
  awayTeamId: 'away',
  homeTeamName: 'Hosts',
  awayTeamName: 'Visitors',
  homeTeamExternal: false,
  awayTeamExternal: false,
  divisionId: null,
  startAt: null,
  venue: null,
  status: 'final',
  homeScore: null,
  awayScore: null,
  ingestStatus: 'ok',
  videoCount: 4,
  latestVideoId: 'video',
  latestVideoAt: '2026-10-01T00:00:00Z'
})
let root: Root | undefined
/** Another player of the same game, where a test compares two. */
let secondRoot: Root | undefined
let viewport: Awaited<ReturnType<typeof windowSize>> | undefined
let remoteBack: (() => boolean | null | undefined) | undefined
const originalBack = BackHandler.addEventListener.bind(BackHandler)
let lineOnly = false
let wide = false
let count = 4
let fail = false
let pending = false
let live = false
let mixed = false
let closed = false
/** The game's sponsorship, and how often it was read. */
const NO_SPONSORS: GameSponsors = {
  leagueId: null,
  logo: null,
  reels: [],
  overlay: {
    logo: defaultSponsorSettings.logo,
    reel: defaultSponsorSettings.reel
  }
}
let sponsorsAnswer: GameSponsors | null = NO_SPONSORS
let sponsorReads = 0
let homeRunTitle = 'Home run'
/** A highlight later than the two every game here has. */
let laterClip = false
/** The cameras' first picture, on the server's clock. */
const BASE = Date.parse('2026-10-01T00:00:00Z')
const DEFAULT_TEAMS = { away: 'Visitors', home: 'Hosts' }
/** What the board's and the line score's own reads answer from. */
let boardSteps: BoardStep[] = []
let lineSteps: LineScoreStep[] = []
let lineTeams = DEFAULT_TEAMS
let overlay: ScoreboardOverlay = SHOWN_OVERLAY
let inProgress = false
/** What the box score's panel says at every moment, to tell reads apart. */
let statisticsNote: string | null = null
/** A camera's wall timeline, where a test sets another than from `BASE`. */
let wallTimelines = new Map<string, WallTimeline>()
/** When the sponsors are read after a notice, at `random`'s 0.5. */
const SPONSORS_AFTER_MS = NOTICE_DEBOUNCE_MS + 1500
type Read = 'board' | 'line' | 'statistics' | 'highlights' | 'sponsors' | 'wall'
/** Every read made, in order, with the test clock's time. */
let reads: Array<{ read: Read; at: number }> = []
let boardAsks: Array<{ gameId: string; fromMs: number | undefined }> = []
/** Runs after a read is made and before it is answered: holds or fails it. */
let before: Partial<Record<Read | 'game', () => Promise<void>>> = {}
/** The socket and the clock every render is given. */
let sockets = fakeSockets()
let clock = fakeClock()
let clockNow = 0
/** The overlay placement's own 5 s poll. */
let pollPlacement: (() => void) | undefined
/** What `Math.random` answers, which sets the player's ticks. */
let random = 0.5
/** How many commits had something of the player's in them. */
let commits = 0
const originalRandom = Math.random
const originalInterval = globalThis.setInterval

/** The server's answer is of the moment it is asked, however late it lands. */
async function answer<T>(read: Read, value: T): Promise<T> {
  reads.push({ read, at: clockNow })
  await before[read]?.()
  return value
}
const client = {
  baseUrl: 'https://example.test/api/v1',
  token: 'viewer-session',
  gameSponsors: async () => {
    sponsorReads++
    const value = await answer('sponsors', sponsorsAnswer)
    if (value == null) throw new Error('No sponsorship')
    return value
  },
  scoreboardTimeline: async (gameId: string, window: { fromMs?: number }) => {
    boardAsks.push({ gameId, fromMs: window.fromMs })
    const from = window.fromMs ?? -Infinity
    const inEffect = boardSteps.filter(step => step.at <= from).at(-1)
    return await answer('board', {
      version: 'fixture',
      steps: boardSteps.filter(step => step === inEffect || step.at > from)
    })
  },
  lineScore: async () =>
    await answer('line', {
      version: 'fixture',
      teams: lineTeams,
      steps: lineSteps
    }),
  game: async (id = 'game') => {
    await before.game?.()
    if (fail) throw new Error('Game unavailable')
    return {
      ...game,
      id,
      status: inProgress ? 'inProgress' : 'final',
      awayTeamId: replayContext().teams.away.id,
      homeTeamId: replayContext().teams.home.id,
      videos: [
        ...Array.from({ length: count }, (_, i) => ({
          id: id === 'game' ? String(i) : `${id}-${i}`,
          title: `Angle ${i}`,
          numCameras: 1,
          status: live ? 'live' : 'ready'
        })),
        { id: 'mosaic', title: 'Mosaic', numCameras: 4, status: 'ready' },
        {
          id: 'processing',
          title: 'Processing',
          numCameras: 1,
          status: 'processing'
        }
      ]
    }
  },
  scoreboardOverlay: async () => overlay,
  wallTimeline: async (id: string) =>
    await answer(
      'wall',
      wallTimelines.get(id) ?? timelineFor('2026-10-01T00:00:00Z')
    ),
  gameStatistics: async () => {
    const data = nativeStatistics(
      await client.game('game'),
      await client.gameEvents('game')
    )
    if (lineOnly) {
      data.initial = null
      data.boxes = [
        {
          at: 0,
          position: null,
          box: null,
          message: 'Player statistics are incomplete in the recorded plays.'
        }
      ]
    }
    if (statisticsNote !== null)
      data.boxes = [
        { at: 0, position: null, box: null, message: statisticsNote }
      ]
    return await answer('statistics', data)
  },
  gameEvents: async () =>
    wide
      ? await scored(
          Array.from({ length: 48 }, () => ({
            type: 'gameFlow' as const,
            kind: 'endHalf' as const
          }))
        )
      : { plays: [], currentPlay: null },
  tvHighlights: async () =>
    await answer('highlights', [
      {
        eventId: 'clip',
        title: homeRunTitle,
        startOffsetSec: 5,
        playOffsetSec: 6,
        endOffsetSec: 8,
        stillUrl: 'https://example.test/still.jpg'
      },
      {
        eventId: 'second',
        title: 'Strikeout',
        startOffsetSec: 10,
        playOffsetSec: 11,
        endOffsetSec: 13,
        stillUrl: null
      },
      ...(laterClip
        ? [
            {
              eventId: 'later',
              title: 'Double',
              startOffsetSec: 95,
              playOffsetSec: 96,
              endOffsetSec: 98,
              stillUrl: `https://example.test/later.jpg?token=${clockNow}`
            }
          ]
        : [])
    ]),
  playback: async (id: string) => {
    if (mixed && id === '0') throw new Error('Camera unavailable')
    return {
      url:
        pending || (mixed && id === '1')
          ? null
          : `https://example.test/${id}.mp4`
    }
  }
} as unknown as TeamStationClient
const pause = async (): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, 20))
}
const mediaPrototype = window.HTMLMediaElement.prototype
// Preserve the original methods for restoration, never invoke them unbound.
// eslint-disable-next-line @typescript-eslint/unbound-method
const originalPlay = mediaPrototype.play
// eslint-disable-next-line @typescript-eslint/unbound-method
const originalPause = mediaPrototype.pause
function player(
  request: React.ComponentProps<typeof TvPlayer>['request'],
  viewer: TeamStationClient
): React.ReactElement {
  return (
    <Profiler
      id="player"
      onRender={() => {
        commits++
      }}
    >
      <TvPlayer
        client={viewer}
        request={request}
        WebSocketImpl={sockets.Impl}
        schedule={clock.schedule}
        onClose={() => {
          closed = true
        }}
      />
    </Profiler>
  )
}
async function render(
  request: React.ComponentProps<typeof TvPlayer>['request'] = { game }
): Promise<void> {
  const value = random
  Math.random = () => value
  globalThis.setInterval = ((callback: () => void, delay: number) => {
    if (delay === 5000) pollPlacement = callback
    return originalInterval(callback, delay)
  }) as typeof setInterval
  mediaPrototype.play = async function () {
    Object.defineProperty(this, 'paused', { value: false, configurable: true })
  }
  mediaPrototype.pause = function () {
    Object.defineProperty(this, 'paused', { value: true, configurable: true })
  }
  BackHandler.addEventListener = (_event, handler) => {
    remoteBack = () =>
      handler({ type: 'hardwareBackPress', timeStamp: Date.now() })
    return {
      remove() {
        remoteBack = undefined
      }
    }
  }
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(player(request, client))
    await pause()
  })
}
async function press(label: string): Promise<void> {
  if (['Close panel', 'Back to cameras', 'Back to games'].includes(label)) {
    await act(async () => {
      remoteBack?.()
      await pause()
    })
    return
  }
  const direction = {
    Highlights: 'swipeRight',
    Cameras: 'swipeLeft',
    'Box score': 'swipeDown',
    'Team and player statistics': 'down',
    Pause: 'playPause',
    Play: 'playPause',
    '−10 seconds': 'left',
    '+10 seconds': 'right'
  }[label]
  if (direction !== undefined) {
    if (label === 'Team and player statistics') {
      await act(async () => {
        emitTvDirection('down')
        await pause()
      })
      return
    }
    const index =
      label === 'Highlights'
        ? Math.min(count - 1, 1)
        : label === 'Box score'
          ? count - 1
          : 0
    if (direction.startsWith('swipe')) {
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 2100))
      })
    }
    await act(async () => {
      document
        .querySelector<HTMLElement>(`[data-testid="tv-angle-${index}"]`)
        ?.blur()
      document
        .querySelector<HTMLElement>(`[data-testid="tv-angle-${index}"]`)
        ?.focus()
      await pause()
    })
    await act(async () => {
      if (direction.startsWith('swipe'))
        await new Promise(resolve => setTimeout(resolve, 120))
      emitTvDirection(direction)
      await pause()
    })
    return
  }
  const target = document.querySelector<HTMLElement>(`[aria-label="${label}"]`)
  expect(target, label).not.equals(null)
  await act(async () => {
    target!.click()
    await pause()
  })
}
/** Moves the player's clock on, a second at a time, with every answer landing. */
async function advance(ms: number, stepMs = 1000): Promise<void> {
  for (let left = ms; left > 0; left -= stepMs) {
    const step = Math.min(stepMs, left)
    await act(async () => {
      clockNow += step
      clock.advance(step)
      await flush()
    })
  }
}
async function flush(): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, 0))
}
/** The sockets the player holds, in the order it opened them. */
const openSockets = (): FakeSocket[] =>
  sockets.sockets.filter(socket => socket.readyState < 2)
/** The server accepts every socket the player is opening. */
async function connect(): Promise<void> {
  await act(async () => {
    for (const socket of openSockets())
      if (socket.readyState === 0) socket.open()
    await flush()
  })
}
/** How often each thing was read since the last call. */
function drain(): Partial<Record<Read, number>> {
  const counts: Partial<Record<Read, number>> = {}
  for (const { read } of reads) counts[read] = (counts[read] ?? 0) + 1
  reads = []
  boardAsks = []
  return counts
}
afterEach(async () => {
  await act(async () => {
    root?.unmount()
    secondRoot?.unmount()
  })
  secondRoot = undefined
  mediaPrototype.play = originalPlay
  mediaPrototype.pause = originalPause
  Math.random = originalRandom
  globalThis.setInterval = originalInterval
  document.body.innerHTML = ''
  BackHandler.addEventListener = originalBack
  root = undefined
  await viewport?.restore()
  viewport = undefined
  count = 4
  lineOnly = false
  wide = false
  mixed = false
  fail = false
  pending = false
  live = false
  closed = false
  sponsorsAnswer = NO_SPONSORS
  sponsorReads = 0
  homeRunTitle = 'Home run'
  laterClip = false
  boardSteps = []
  lineSteps = []
  lineTeams = DEFAULT_TEAMS
  overlay = SHOWN_OVERLAY
  inProgress = false
  statisticsNote = null
  wallTimelines = new Map()
  reads = []
  boardAsks = []
  before = {}
  sockets = fakeSockets()
  clock = fakeClock()
  clockNow = 0
  pollPlacement = undefined
  random = 0.5
})
describe('TV game playback entry', () => {
  it('uses the same short camera names as the regular game player', async () => {
    const original = client.game.bind(client)
    client.game = async (...args) => {
      const game = await original(...args)
      return {
        ...game,
        videos: game.videos.map((video, i) => ({
          ...video,
          title: `Visitors vs Hosts — ${['Home', 'First base', 'Third base', 'Outfield'][i] ?? 'Other'}`
        }))
      }
    }
    try {
      await render()
      expect(
        document.querySelector('[aria-label="Toggle First base"]')
      ).not.equals(null)
      expect(
        document.querySelector('[aria-label="Toggle Third base"]')
      ).not.equals(null)
      expect(
        document.querySelector('[aria-label="Toggle First base"]')!.textContent
      ).not.contains('Visitors vs Hosts')
    } finally {
      client.game = original
    }
  })

  it('drains recording completion even when touch begin/end are batched together', async () => {
    viewport = await windowSize(1920, 1080)
    count = 1
    await render()
    const video = document.querySelector('video')!
    await act(async () => {
      Object.defineProperty(video, 'duration', {
        value: 100,
        configurable: true
      })
      video.dispatchEvent(new window.Event('durationchange', { bubbles: true }))
      await pause()
    })
    await press('Close panel')
    await act(async () => {
      emitTvDirection('right')
      await pause()
    })
    await act(async () => {
      emitTvPan('Began', 0)
      emitTvPan('Changed', -100)
      video.dispatchEvent(new window.Event('ended', { bubbles: true }))
      emitTvPan('Cancelled', -100)
    })
    expect(
      document.querySelector('[data-testid="tv-highlights-panel"]')
    ).not.equals(null)
    expect(document.querySelector('[data-testid="tv-scrubber"]')).equals(null)
  })
  for (const finish of [
    'Ended',
    'Cancelled',
    'clickLeft',
    'holdLeft'
  ] as const) {
    it(`defers natural recording completion during a drag and handles ${finish}`, async () => {
      viewport = await windowSize(1920, 1080)
      count = 1
      await render()
      const video = document.querySelector('video')!
      await act(async () => {
        Object.defineProperty(video, 'duration', {
          value: 100,
          configurable: true
        })
        video.dispatchEvent(
          new window.Event('durationchange', { bubbles: true })
        )
        await pause()
      })
      await press('Close panel')
      await act(async () => {
        emitTvDirection('right')
        emitTvPan('Began', 0)
        emitTvPan('Changed', -100)
        await pause()
      })
      expect(
        document.querySelector('[data-testid="tv-scrubber"]'),
        'scrub before end'
      ).not.equals(null)
      await act(async () => {
        video.dispatchEvent(new window.Event('ended', { bubbles: true }))
        await pause()
      })
      expect(document.querySelector('[data-testid="tv-scrubber"]')).not.equals(
        null
      )
      expect(
        document.querySelector('[data-testid="tv-highlights-panel"]')
      ).equals(null)
      await act(async () => {
        if (finish === 'clickLeft') emitTvDirection('left')
        else if (finish === 'holdLeft') emitTvDirection('longLeft', 0)
        else emitTvPan(finish, -100)
        await pause()
      })
      if (finish !== 'Cancelled') {
        if (finish === 'Ended') expect(video.currentTime).lessThan(10)
        else expect(video.currentTime).equals(90)
        expect(
          document.querySelector('[data-testid="tv-highlights-panel"]')
        ).equals(null)
        expect(document.querySelector('video')!.paused).equals(false)
      } else {
        expect(
          document.querySelector('[data-testid="tv-highlights-panel"]')
        ).not.equals(null)
        expect(document.querySelector('[data-testid="tv-scrubber"]')).equals(
          null
        )
      }
    })
  }
  it('applies slow overlapping refreshes in order, with one highlights read out and at most one waiting', async () => {
    live = true
    overlay = { ...SHOWN_OVERLAY, show: false }
    const originalHighlights = client.tvHighlights.bind(client)
    try {
      await render()
      await press('Highlights')
      const pendingRefreshes: Array<
        (value: Awaited<ReturnType<typeof client.tvHighlights>>) => void
      > = []
      client.tvHighlights = async () =>
        await new Promise(resolve => {
          pendingRefreshes.push(resolve)
        })
      const clips = await originalHighlights('0')
      const land = async (index: number, title: string): Promise<void> => {
        await act(async () => {
          pendingRefreshes[index]([{ ...clips[0], title }])
          await pause()
        })
      }
      // The first tick asks; the two after it leave one read waiting.
      await advance(5000)
      expect(pendingRefreshes).length(1)
      await advance(2 * BOARD_POLL_MS)
      expect(pendingRefreshes).length(1)
      await land(0, 'First slow refresh')
      expect(document.body.textContent).contains('First slow refresh')
      expect(pendingRefreshes).length(2)
      await land(1, 'Second slow refresh')
      expect(document.body.textContent).contains('Second slow refresh')
      expect(document.body.textContent).not.contains('First slow refresh')
      expect(pendingRefreshes).length(2)
    } finally {
      client.tvHighlights = originalHighlights
    }
  })
  it('owns native pan only during scrubbing and seeks every persistent player', async () => {
    viewport = await windowSize(1920, 1080)
    await render()
    const videos = [...document.querySelectorAll('video')]
    await act(async () => {
      for (const video of videos) {
        Object.defineProperty(video, 'duration', {
          value: 100,
          configurable: true
        })
        video.dispatchEvent(
          new window.Event('durationchange', { bubbles: true })
        )
      }
      await pause()
    })
    await press('Close panel')
    panRequests.length = 0
    await act(async () => {
      emitTvDirection('right')
      await pause()
    })
    expect(videos.map(v => v.currentTime)).deep.equals([10, 10, 10, 10])
    expect(document.querySelector('[data-testid="tv-scrubber"]')).not.equals(
      null
    )
    expect(
      document.querySelector('[data-testid="tv-highlights-panel"]')
    ).equals(null)
    expect(
      document.querySelector('[data-testid="tv-total-time"]')!.textContent
    ).equals('1:40')
    expect(panRequests).deep.equals([true])
    await act(async () => {
      emitTvDirection('swipeRight')
      await pause()
    })
    expect(videos.map(v => v.currentTime)).deep.equals([10, 10, 10, 10])
    await act(async () => {
      emitTvPan('Began', 0)
      emitTvPan('Changed', 100)
    })
    // The dot and label move before any timer/native seek can complete.
    const dot = document.querySelector<HTMLElement>(
      '[data-testid="tv-scrub-dot"]'
    )!
    expect(parseFloat(dot.style.left)).greaterThan(10)
    expect(
      document.querySelector('[data-testid="tv-current-time"]')!.textContent
    ).not.equals('0:10')
    expect(videos.map(v => v.currentTime)).deep.equals([10, 10, 10, 10])
    await act(async () => {
      videos[0].dispatchEvent(new window.Event('timeupdate', { bubbles: true }))
    })
    expect(parseFloat(dot.style.left)).greaterThan(10)
    await act(async () => {
      emitTvPan('Ended', 100)
      await pause()
    })
    expect(videos.every(v => v.currentTime > 10)).equals(true)
    await press('Highlights')
    expect(panRequests).deep.equals([true, false])
    expect(document.querySelector('[data-testid="tv-scrubber"]')).equals(null)
    await press('Close panel')
    await act(async () => {
      emitTvDirection('longUp', 0)
      await pause()
    })
    expect(videos.map(v => v.playbackRate)).deep.equals([
      0.25, 0.25, 0.25, 0.25
    ])
    await act(async () => {
      emitTvDirection('longUp', 1)
      await pause()
    })
    expect(videos.map(v => v.playbackRate)).deep.equals([1, 1, 1, 1])
  })
  it('temporarily plays paused cameras slowly during Up and pauses them again on release', async () => {
    await render()
    await press('Close panel')
    const videos = [...document.querySelectorAll('video')]
    const paused = new Map<HTMLVideoElement, boolean>()
    for (const video of videos) {
      video.play = async () => {
        paused.set(video, false)
      }
      video.pause = () => {
        paused.set(video, true)
      }
    }
    await act(async () => {
      for (const video of videos) {
        Object.defineProperty(video, 'duration', {
          value: 100,
          configurable: true
        })
        video.dispatchEvent(
          new window.Event('durationchange', { bubbles: true })
        )
      }
      await pause()
    })
    await press('Close panel')
    await act(async () => {
      emitTvDirection('playPause')
      await pause()
    })
    expect(videos.every(v => paused.get(v) === true)).equals(true)
    await act(async () => {
      emitTvDirection('longUp', 0)
      await pause()
    })
    expect(videos.every(v => paused.get(v) === false)).equals(true)
    expect(videos.map(v => v.playbackRate)).deep.equals([
      0.25, 0.25, 0.25, 0.25
    ])
    await act(async () => {
      emitTvDirection('longUp', 1)
      await pause()
    })
    expect(videos.every(v => paused.get(v) === true)).equals(true)
    // Hold the last native rate while paused to avoid the native forced-play setter.
    expect(videos.map(v => v.playbackRate)).deep.equals([
      0.25, 0.25, 0.25, 0.25
    ])
    await act(async () => {
      emitTvDirection('playPause')
      await pause()
    })
    expect(videos.every(v => paused.get(v) === false)).equals(true)
    expect(videos.map(v => v.playbackRate)).deep.equals([1, 1, 1, 1])
  })
  it('has no transport buttons and keeps Up navigation on the video', async () => {
    await render()
    await press('Close panel')
    for (const label of [
      'Back to games',
      'Cameras',
      'Highlights',
      'Box score',
      'Pause',
      '−10 seconds',
      '+10 seconds'
    ]) {
      expect(document.querySelector(`[aria-label="${label}"]`)).equals(null)
    }
    await act(async () => {
      document.querySelector<HTMLElement>('[data-testid="tv-angle-0"]')!.focus()
      emitTvDirection('up')
      emitTvDirection('swipeUp')
      await pause()
    })
    await press('+10 seconds')
    expect(document.querySelector('[data-testid="tv-scrubber"]')).not.equals(
      null
    )
  })
  it('opens each panel on the first swipe beyond its edge after focus arrives', async () => {
    await render()
    const focus = async (index: number): Promise<void> => {
      await act(async () => {
        document
          .querySelector<HTMLElement>(`[data-testid="tv-angle-${index}"]`)!
          .focus()
        await new Promise(resolve => setTimeout(resolve, 120))
      })
    }
    const key = async (direction: string): Promise<void> => {
      await act(async () => {
        emitTvDirection(direction)
        await pause()
      })
    }
    await focus(0)
    await key('swipeRight')
    expect(
      document.querySelector('[data-testid="tv-highlights-panel"]')
    ).equals(null)
    await focus(1)
    await key('swipeRight')
    expect(
      document.querySelector('[data-testid="tv-highlights-panel"]')
    ).not.equals(null)
    await key('swipeLeft')
    await focus(0)
    await key('swipeLeft')
    expect(
      document.querySelector('[data-testid="tv-cameras-panel"]')
    ).not.equals(null)
    await key('swipeRight')
    await focus(2)
    await key('swipeDown')
    expect(document.querySelector('[data-testid="tv-box-panel"]')).not.equals(
      null
    )
    await key('swipeUp')
    expect(document.querySelector('[data-testid="tv-box-panel"]')).equals(null)
  })
  it('shows batting totals, a blank row, pitching totals and one bottom stats key', async () => {
    wide = true
    const statistics = client.gameStatistics.bind(client)
    try {
      client.gameStatistics = async () => {
        const data = await statistics('game')
        for (const [index, side] of (['away', 'home'] as const).entries()) {
          data.initial![side].batting = [
            {
              id: 101,
              name: 'Babe Ruth',
              ab: 2,
              r: 1,
              h: 1,
              rbi: 0,
              bb: 1,
              k: 1,
              sub: false,
              current: false
            },
            {
              id: 102,
              name: 'Hank Aaron',
              ab: 3 + index,
              r: 2,
              h: 2,
              rbi: 3,
              bb: 2,
              k: 0,
              sub: true,
              current: false
            }
          ]
        }
        // The home team pitches to itself.
        data.initial!.home.pitching = [teamPitchingLine({ r: 2, er: 1 })]
        data.boxes = [
          { at: 0, position: null, box: data.initial, message: null }
        ]
        return data
      }
      await render()
      await act(async () => {
        const video = document.querySelector('video')!
        video.currentTime = 1
        video.dispatchEvent(new window.Event('timeupdate', { bubbles: true }))
        await pause()
      })
      await press('Close panel')
      await press('Box score')
      await press('Team and player statistics')
      const panel = document.querySelector('[data-testid="tv-stats-scroll"]')!
      expect(panel.textContent).includes('SOHBP#PLBFPS')
      expect(panel.textContent).includes('Totals')
      for (const [index, side] of (['away', 'home'] as const).entries()) {
        const team = panel.querySelector(`[data-testid="tv-stats-${side}"]`)!
        const spacer = team.querySelector(
          '[data-testid="tv-batting-pitching-spacer"]'
        )!
        const total = spacer.previousElementSibling!
        expect(
          Array.from(total.children, cell => cell.textContent)
        ).deep.equals(['Totals', String(5 + index), '3', '3', '3', '3', '1'])
        expect(spacer.textContent).equals('')
        expect(getComputedStyle(spacer).height).equals('44px')
        expect(spacer.nextElementSibling!.textContent).matches(/^Pitching/)
        expect(team.textContent!.match(/Totals/g)).has.length(2)
        // IP H R ER BB SO HBP #P LBFP S: the team has its runs alone.
        if (side === 'home')
          expect(team.textContent).matches(/Team——21——————Totals——21——————$/)
      }
      expect(
        panel.querySelector('[data-testid="box-stats-key"]')!.textContent
      ).includes(
        '#P - Number of pitchesLBFP - Pitch count at the first pitch to the last batter facedS - Strikes'
      )
      expect(
        panel.querySelectorAll('[data-testid="box-stats-key"]')
      ).has.length(1)
      expect(
        panel.querySelector('[data-testid="box-stats-key"]')!.textContent
      ).includes('AB - At bats')
      expect(
        panel.querySelector('[data-testid="box-stats-key"]')!.textContent
      ).includes('ER - Earned runs')
      for (const absent of ['HR - ', 'AVG - ', 'BF - '])
        expect(
          panel.querySelector('[data-testid="box-stats-key"]')!.textContent
        ).not.includes(absent)
      expect(
        getComputedStyle(
          panel.querySelector('[data-testid="box-stats-key"]')!
            .firstElementChild!.firstElementChild!.firstElementChild!
        ).fontSize
      ).equals('28px')
    } finally {
      client.gameStatistics = statistics
    }
  })
  it('scrolls expanded stats at half speed on drag, directional clicks and release', async () => {
    await render()
    await press('Close panel')
    await press('Box score')
    await press('Team and player statistics')
    type Measured = HTMLElement & {
      __reactLayoutHandler: (event: unknown) => void
    }
    const scroll = document.querySelector<Measured>(
      '[data-testid="tv-stats-scroll"]'
    )!
    const content = scroll.firstElementChild as Measured
    await act(async () => {
      for (const [node, height] of [
        [scroll, 270],
        [content, 1270]
      ] as const)
        node.__reactLayoutHandler({
          nativeEvent: { layout: { x: 0, y: 0, width: 1920, height } }
        })
      emitTvPan('Began', 0, 0)
      emitTvPan('Changed', 0, 200)
    })
    expect(scroll.scrollTop).equals(100)
    await act(async () => {
      emitTvPan('Cancelled', 0, 200)
      emitTvDirection('down')
    })
    expect(scroll.scrollTop).equals(150)
    const raf = globalThis.requestAnimationFrame
    const now = Date.now
    const frames: FrameRequestCallback[] = []
    try {
      let time = now()
      Date.now = () => time
      globalThis.requestAnimationFrame = callback => frames.push(callback)
      emitTvPan('Ended', 0, 200, 1000)
      expect(frames).length(1)
      time += 20
      frames.shift()!(time)
      expect(scroll.scrollTop).equals(160)
    } finally {
      emitTvPan('Cancelled', 0, 200)
      globalThis.requestAnimationFrame = raf
      Date.now = now
    }
  })
  it('dismisses topmost stats with an upward swipe or continuous upward touch', async () => {
    await render()
    await press('Close panel')
    await press('Box score')
    expect(document.querySelector('[data-testid="tv-box-panel"]')).not.equals(
      null
    )
    await act(async () => {
      emitTvDirection('swipeUp')
      await pause()
    })
    expect(document.querySelector('[data-testid="tv-box-panel"]')).equals(null)
    await press('Box score')
    await act(async () => {
      emitTvPan('Began', 0, 50)
      emitTvPan('Changed', 0, 20)
      emitTvPan('Ended', 0, 20)
      await pause()
    })
    expect(document.querySelector('[data-testid="tv-box-panel"]')).equals(null)
  })
  it('restores the selected camera and boundary tracking after collapsing fullscreen', async () => {
    await render()
    await press('Close panel')
    const angle = document.querySelector<HTMLElement>(
      '[data-testid="tv-angle-1"]'
    )!
    let restored = 0
    Object.assign(angle, {
      requestTVFocus() {
        restored++
        angle.focus()
      }
    })
    await act(async () => {
      angle.focus()
      await pause()
    })
    await press('Camera Angle 1')
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 300))
    })
    restored = 0
    await act(async () => {
      remoteBack?.()
      await pause()
    })
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 300))
    })
    expect(restored).equals(1)
    expect(document.activeElement).equals(angle)
    await act(async () => {
      emitTvDirection('swipeRight')
      await pause()
    })
    expect(
      document.querySelector('[data-testid="tv-highlights-panel"]')
    ).not.equals(null)
  })
  for (const angleCount of [2, 3, 4])
    it(`keeps the imported inning score for ${angleCount} cameras without player detail`, async () => {
      viewport = await windowSize(1920, 1080)
      count = angleCount
      lineOnly = true
      lineTeams = { away: 'Recorded Visitors', home: 'Recorded Hosts' }
      lineSteps = [
        {
          at: 0,
          line: {
            away: { innings: [2], r: 2, h: null, e: null },
            home: { innings: [1], r: 1, h: null, e: null }
          }
        }
      ]
      await render()
      const video = document.querySelector('video')!
      await act(async () => {
        video.currentTime = 1
        video.dispatchEvent(new window.Event('timeupdate', { bubbles: true }))
        await pause()
      })
      const selector = angleCount === 4 ? 'tv-line-score' : 'line-score-box'
      const line = document.querySelector(`[data-testid="${selector}"]`)
      expect(line).not.equals(null)
      expect(line?.textContent).includes('Recorded Visitors')
      expect(line?.textContent).includes('Recorded Hosts')
      expect(document.querySelector('[data-testid="tv-stats-away"]')).equals(
        null
      )
    })

  it('keeps extra innings scrollable and its statistics control reachable within the bottom third', async () => {
    wide = true
    await render()
    const video = document.querySelector('video')!
    await act(async () => {
      Object.defineProperty(video, 'duration', {
        configurable: true,
        value: 60
      })
      video.dispatchEvent(new window.Event('durationchange', { bubbles: true }))
      video.currentTime = 1
      video.dispatchEvent(new window.Event('timeupdate', { bubbles: true }))
      await pause()
    })
    await press('Close panel')
    await press('Box score')
    const panel = document.querySelector<HTMLElement>(
      '[data-testid="tv-box-panel"]'
    )!
    expect(panel.style.height).equals('20%')
    expect(
      document.querySelector('[data-testid="tv-score-column-25"]')
    ).not.equals(null)
    await press('Team and player statistics')
    expect(panel.style.height).equals('25%')
    expect(document.querySelector('[data-testid="tv-stats-away"]')).not.equals(
      null
    )
    await press('Close panel')
    expect(document.querySelector('[data-testid="tv-box-panel"]')).equals(null)
  })

  it('keeps the streams through zoom and toggles, and outlines only a choice of pictures', async () => {
    viewport = await windowSize(1920, 1080)
    await render()
    await press('Close panel')
    const streams = [...document.querySelectorAll('video')]
    const angle = document.querySelector<HTMLElement>(
      '[data-testid="tv-angle-1"]'
    )!
    const focusAngle = async (): Promise<void> => {
      await act(async () => {
        angle.blur()
        angle.focus()
        await pause()
      })
    }
    const border = (): string => getComputedStyle(angle).borderTopWidth
    await focusAngle()
    expect(border()).equals('4px')
    await press('Camera Angle 1')
    expect(border()).equals('0px')
    expect(getComputedStyle(angle.parentElement!).width).equals('1920px')
    await press('Back to cameras')
    expect(getComputedStyle(angle.parentElement!).width).equals('960px')
    await press('Cameras')
    for (const i of [0, 2, 3]) await press(`Toggle Angle ${i}`)
    await press('Close panel')
    await focusAngle()
    expect(getComputedStyle(angle.parentElement!).width).equals('1920px')
    expect(border()).equals('0px')
    await press('Cameras')
    await press('Toggle Angle 0')
    await press('Close panel')
    await focusAngle()
    expect(border()).equals('4px')
    expect([...document.querySelectorAll('video')]).deep.equals(streams)
  })
  it('plays the scoreboard exit velocity at the master frame, including a seek into an expired wipe', async function () {
    const hit = boardStep(BASE + 1000)
    hit.state.exitReading = { mph: 55, startedAt: hit.at, receivedAt: hit.at }
    boardSteps = [boardStep(BASE), hit]
    viewport = await windowSize(1920, 1080)
    await render()
    const videos = [...document.querySelectorAll('video')]
    await act(async () => {
      for (const video of videos) {
        Object.defineProperty(video, 'duration', {
          configurable: true,
          value: 60
        })
        video.dispatchEvent(new window.Event('durationchange'))
      }
      await pause()
    })
    const show = async (seconds: number): Promise<void> => {
      await act(async () => {
        for (const video of videos) {
          video.currentTime = seconds
          video.dispatchEvent(new window.Event('seeked'))
          video.dispatchEvent(new window.Event('timeupdate'))
        }
        await pause()
      })
    }
    const caption = (): HTMLElement | null =>
      document.querySelector('[data-scoreboard="exitSpeed"]')
    await show(0)
    await show(1.25)
    expect(caption()?.textContent).equals('Exit: 55 MPH')
    const mask = (): HTMLElement => caption()!.parentElement!.parentElement!
    expect(parseFloat(getComputedStyle(mask()).width)).equals(96.5)
    await show(8)
    expect(caption()).equals(null)
    await show(6.75)
    expect(parseFloat(getComputedStyle(mask()).left)).equals(96.5)
    await pause()
    expect(parseFloat(getComputedStyle(mask()).left)).equals(96.5)
  })

  it('schedules TV layout transitions', async () => {
    const tvFlag = Object.getOwnPropertyDescriptor(Platform, 'isTV')
    const preference =
      AccessibilityInfo.isReduceMotionEnabled.bind(AccessibilityInfo)
    const configure = LayoutAnimation.configureNext
    const animations: Array<Parameters<typeof configure>[0]> = []
    try {
      Object.defineProperty(Platform, 'isTV', {
        configurable: true,
        value: true
      })
      AccessibilityInfo.isReduceMotionEnabled = async () => false
      LayoutAnimation.configureNext = config => {
        animations.push(config)
      }
      boardSteps = [boardStep(0)]
      viewport = await windowSize(1920, 1080)
      await render()
      await act(async () => {
        for (const video of document.querySelectorAll('video')) {
          Object.defineProperty(video, 'duration', {
            configurable: true,
            value: 60
          })
          video.dispatchEvent(new window.Event('durationchange'))
        }
        document
          .querySelector('video')!
          .dispatchEvent(new window.Event('timeupdate'))
        await pause()
      })
      await press('Close panel')
      const board = (): HTMLElement =>
        document.querySelector<HTMLElement>('[data-testid="tv-scoreboard"]')!
      const fourWidth = getComputedStyle(board()).width
      await press('Camera Angle 1')
      expect(animations).length(1)
      await press('Back to cameras')
      expect(animations).length(2)
      await press('Cameras')
      await press('Toggle Angle 0')
      expect(animations).length(3)
      expect(getComputedStyle(board()).width)
        .equals('960px')
        .and.not.equals(fourWidth)
      await press('Toggle Angle 0')
      expect(getComputedStyle(board()).width).equals(fourWidth)
      expect(animations).deep.equals(
        Array(4).fill(LayoutAnimation.create(240, 'easeInEaseOut', 'scaleXY'))
      )
    } finally {
      if (tvFlag !== undefined) Object.defineProperty(Platform, 'isTV', tvFlag)
      else Reflect.deleteProperty(Platform, 'isTV')
      AccessibilityInfo.isReduceMotionEnabled = preference
      LayoutAnimation.configureNext = configure
    }
  })
  it('opens four authorized single-camera sources and enlarges the same player without remounting', async () => {
    await render()
    const videos = [...document.querySelectorAll('video')]
    expect(videos).length(4)
    await press('Camera Angle 1')
    expect([...document.querySelectorAll('video')]).deep.equals(videos)
    await press('Back to cameras')
    expect(closed).equals(false)
    await press('Back to games')
    expect(closed).equals(true)
  })
  it('moves the static highlight focus cue with the remote, even without a thumbnail', async () => {
    const preference =
      AccessibilityInfo.isReduceMotionEnabled.bind(AccessibilityInfo)
    AccessibilityInfo.isReduceMotionEnabled = async () => true
    try {
      await render()
      await press('Close panel')
      await press('Highlights')
      const clips = [0, 1].map(i =>
        document.querySelector<HTMLElement>(
          `[data-testid="tv-highlight-${i}"]`
        )!
      )
      for (const selected of clips) {
        await act(async () => {
          selected.focus()
          await pause()
        })
        for (const clip of clips) {
          const thumbnail = clip.firstElementChild!
          expect(
            getComputedStyle(thumbnail).transform === 'scale(1.16)'
          ).equals(clip === selected)
          expect(getComputedStyle(thumbnail).overflowX).equals('hidden')
          expect(getComputedStyle(thumbnail).borderTopLeftRadius).equals('12px')
          const text = [...clip.querySelectorAll<HTMLElement>('*')].find(
            node =>
              node.childElementCount === 0 &&
              node.textContent === clip.getAttribute('aria-label')
          )!
          expect(
            getComputedStyle(text).textDecoration.includes('underline') ||
              getComputedStyle(text).textDecorationLine === 'underline'
          ).equals(false)
        }
      }
    } finally {
      AccessibilityInfo.isReduceMotionEnabled = preference
    }
  })
  it('toggles persistent surfaces, transfers audio, seeks highlights and reopens their list while playback continues', async () => {
    await render()
    const videos = [...document.querySelectorAll('video')]
    await act(async () => {
      for (const video of videos) {
        Object.defineProperty(video, 'duration', {
          value: 60,
          configurable: true
        })
        video.dispatchEvent(
          new window.Event('durationchange', { bubbles: true })
        )
      }
      await pause()
    })
    expect(
      document.querySelector('[data-testid="tv-cameras-panel"]')
    ).not.equals(null)
    const cameraGradient = document.querySelector<HTMLElement>(
      '[data-testid="tv-cameras-panel"] [data-testid="tv-panel-gradient"]'
    )!
    expect(
      cameraGradient.querySelector('linearGradient')?.getAttribute('x2')
    ).equals('100%')
    expect(
      cameraGradient.querySelector('stop')?.getAttribute('stop-opacity')
    ).equals('0.75')
    const gradientWidth = cameraGradient.parentElement!.style.width
    const camera = document.querySelector<HTMLElement>(
      '[data-testid="tv-toggle-0"]'
    )!
    expect(camera.style.borderWidth).not.equals('3px')
    expect(getComputedStyle(camera).width).equals('207px')
    expect(camera.querySelector('[data-testid="tv-camera-dim-0"]')).equals(null)
    expect(camera.textContent).equals('Angle 0')
    const stops = camera.querySelectorAll('stop')
    expect(stops[0].getAttribute('stop-opacity')).equals('0')
    expect(stops[1].getAttribute('stop-opacity')).equals('0.75')
    await press('Toggle Angle 0')
    expect(
      camera.querySelector<HTMLElement>('[data-testid="tv-camera-dim-0"]')!
        .style.backgroundColor
    ).equals('rgba(0, 0, 0, 0.6)')
    expect([...document.querySelectorAll('video')]).deep.equals(videos)
    expect(videos[0].muted).equals(true)
    expect(videos[1].muted).equals(false)
    await press('Toggle Angle 0')
    await press('Close panel')
    await press('Highlights')
    const clip = document.querySelector<HTMLElement>(
      '[data-testid="tv-highlight-0"]'
    )!
    const highlightGradient = document.querySelector<HTMLElement>(
      '[data-testid="tv-highlights-panel"] [data-testid="tv-panel-gradient"]'
    )!
    expect(
      highlightGradient.querySelector('linearGradient')?.getAttribute('x1')
    ).equals('100%')
    expect(highlightGradient.parentElement!.style.width).equals(gradientWidth)
    expect(clip.textContent).contains('Home run')
    expect(clip.style.flexDirection).not.equals('row')
    expect(clip.style.borderWidth).equals('')
    await act(async () => {
      clip.focus()
      await pause()
    })
    expect(clip.style.borderWidth).equals('')
    const thumbnail = clip.querySelector<HTMLElement>(
      '[data-testid="tv-highlight-thumbnail-0"]'
    )!
    for (const node of [thumbnail, ...thumbnail.querySelectorAll('*')]) {
      const { borderTopStyle, borderTopWidth } = getComputedStyle(node)
      expect(
        ['', 'none', 'hidden'].includes(borderTopStyle) ||
          borderTopWidth === '0px'
      ).equals(true)
    }
    expect(getComputedStyle(thumbnail).width).equals('300px')
    expect(getComputedStyle(thumbnail).height).equals('170px')
    await press('Home run')
    expect(
      document.querySelector('[data-testid="tv-highlights-panel"]')
    ).equals(null)
    expect(videos.map(v => v.currentTime)).deep.equals([5, 5, 5, 5])
    await act(async () => {
      videos[0].dispatchEvent(new window.Event('timeupdate', { bubbles: true }))
      await pause()
    })
    await act(async () => {
      videos[0].currentTime = 9
      videos[0].dispatchEvent(new window.Event('timeupdate', { bubbles: true }))
      await pause()
    })
    expect(
      document.querySelector('[data-testid="tv-highlights-panel"]')
    ).not.equals(null)
    expect(videos[0].currentTime).equals(9)
    await press('Close panel')
    await press('Box score')
    expect(document.body.textContent).contains(
      'Statistics are not available in the recorded plays.'
    )
    await press('Team and player statistics')
    expect(
      document.body.textContent?.split(
        'Statistics are not available in the recorded plays.'
      ).length
    ).equals(2)
    await press('Close panel')
    await press('Pause')
    await press('Play')
    await press('−10 seconds')
    expect(videos[0].currentTime).equals(0)
    await press('+10 seconds')
    expect(videos[0].currentTime).equals(10)
    await press('Back to games')
    expect(closed).equals(true)
  })
  it('keeps the native live opening position instead of seeking to the first pitch', async () => {
    live = true
    await render()
    const videos = [...document.querySelectorAll('video')]
    await act(async () => {
      for (const video of videos) {
        Object.defineProperty(video, 'duration', {
          configurable: true,
          value: 60
        })
        video.currentTime = 40
        video.dispatchEvent(
          new window.Event('durationchange', { bubbles: true })
        )
      }
      await pause()
    })
    expect(videos.map(video => video.currentTime)).deep.equals([40, 40, 40, 40])
    await act(async () => {
      videos[0].dispatchEvent(new window.Event('timeupdate', { bubbles: true }))
      await pause()
    })
    await press('Close panel')
    await press('−10 seconds')
    // Live streams without a finite recording extent cannot use recorded seeking.
    expect(videos.map(video => video.currentTime)).deep.equals([40, 40, 40, 40])
  })
  it('continues the game and transfers audio when the first recording ends', async () => {
    count = 2
    await render()
    const videos = [...document.querySelectorAll('video')]
    await act(async () => {
      videos.forEach((video, index) => {
        Object.defineProperty(video, 'duration', {
          configurable: true,
          value: index === 0 ? 20 : 60
        })
        video.dispatchEvent(
          new window.Event('durationchange', { bubbles: true })
        )
      })
      await pause()
    })
    await press('Close panel')
    await act(async () => {
      videos[0].dispatchEvent(new window.Event('ended', { bubbles: true }))
      await pause()
    })
    expect(document.querySelector('video')!.paused).equals(false)
    expect(videos[0].muted).equals(true)
    expect(videos[1].muted).equals(false)
    await press('+10 seconds')
    expect(videos[1].currentTime).equals(30)
    await act(async () => {
      videos[1].dispatchEvent(new window.Event('ended', { bubbles: true }))
      await pause()
    })
    await press('Close panel')
    await press('Play')
    expect(videos[1].currentTime).equals(0)
  })
  it('offers retry when every native camera fails before loading', async () => {
    count = 2
    await render()
    const videos = [...document.querySelectorAll('video')]
    for (const video of videos) {
      await act(async () => {
        Object.defineProperty(video, 'error', {
          configurable: true,
          value: { code: 3, message: 'fixture' }
        })
        video.dispatchEvent(new window.Event('error', { bubbles: true }))
        await pause()
      })
    }
    expect(document.body.textContent).contains('cameras could not play')
    await press('Retry video')
    expect(document.querySelectorAll('video')).length(2)
    expect(document.body.textContent).not.contains('Retry video')
  })
  it('opens a failed live camera again while the others play, and clears its notice once it loads', async () => {
    live = true
    await render()
    const before = [...document.querySelectorAll('video')]
    await act(async () => {
      for (const video of before) {
        Object.defineProperty(video, 'duration', {
          configurable: true,
          value: 60
        })
        video.dispatchEvent(
          new window.Event('durationchange', { bubbles: true })
        )
      }
      await pause()
    })
    await act(async () => {
      Object.defineProperty(before[0], 'error', {
        configurable: true,
        value: { code: -12888, message: 'playlist unchanged' }
      })
      before[0].dispatchEvent(new window.Event('error', { bubbles: true }))
      await pause()
    })
    expect(document.body.textContent).contains(
      'Angle 0: video unavailable at this moment'
    )
    expect(document.body.textContent).not.contains('Angle 1: video unavailable')
    expect(document.body.textContent).not.contains('cameras could not play')
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 2100))
    })
    const after = [...document.querySelectorAll('video')]
    expect(after).length(4)
    expect(after[0]).not.equals(before[0])
    expect(after.slice(1)).deep.equals(before.slice(1))
    await act(async () => {
      Object.defineProperty(after[0], 'duration', {
        configurable: true,
        value: 60
      })
      after[0].dispatchEvent(
        new window.Event('durationchange', { bubbles: true })
      )
      await pause()
    })
    expect(document.body.textContent).not.contains('video unavailable')
    expect(document.body.textContent).not.contains('Retry video')
  })

  it('backs a live camera that loads and fails again off further, rather than from the start', async () => {
    live = true
    await render()
    const loadAll = async (videos: HTMLVideoElement[]): Promise<void> => {
      await act(async () => {
        for (const video of videos) {
          Object.defineProperty(video, 'duration', {
            configurable: true,
            value: 60
          })
          video.dispatchEvent(
            new window.Event('durationchange', { bubbles: true })
          )
        }
        await pause()
      })
    }
    const fail = async (video: HTMLVideoElement): Promise<void> => {
      await act(async () => {
        Object.defineProperty(video, 'error', {
          configurable: true,
          value: { code: -12888, message: 'playlist unchanged' }
        })
        video.dispatchEvent(new window.Event('error', { bubbles: true }))
        await pause()
      })
    }
    const wait = async (ms: number): Promise<void> => {
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, ms))
      })
    }
    const first = [...document.querySelectorAll('video')]
    await loadAll(first)
    await fail(first[0])
    await wait(2100)
    const second = document.querySelectorAll('video')[0]
    expect(second).not.equals(first[0])
    // It loads, and fails again at once: the next wait is the second, 4 s.
    await loadAll([second])
    await fail(second)
    await wait(2100)
    expect(document.querySelectorAll('video')[0]).equals(second)
    await wait(2100)
    expect(document.querySelectorAll('video')[0]).not.equals(second)
  })
  it('plays available cameras when another URL fails or is still preparing', async () => {
    mixed = true
    await render()
    const videos = [...document.querySelectorAll('video')]
    expect(videos).length(2)
    expect(videos.map(video => video.getAttribute('src'))).deep.equals([
      'https://example.test/2.mp4',
      'https://example.test/3.mp4'
    ])
    expect(document.body.textContent).not.contains('Retry video')
  })
  it('recovers unavailable and pending sources and handles a single camera', async () => {
    fail = true
    await render()
    expect(document.body.textContent).contains('Game unavailable')
    fail = false
    pending = true
    await press('Retry video')
    expect(document.body.textContent).contains('still preparing')
    pending = false
    count = 0
    await press('Retry video')
    expect(document.body.textContent).contains('No camera angles')
    count = 1
    await press('Retry video')
    expect(document.querySelectorAll('video')).length(1)
    await press('Camera Angle 0')
    expect(document.body.textContent).not.contains('Back to cameras')
    const video = document.querySelector('video')!
    await act(async () => {
      Object.defineProperty(video, 'error', {
        configurable: true,
        value: { code: 3, message: 'fixture' }
      })
      video.dispatchEvent(new window.Event('error', { bubbles: true }))
      await pause()
    })
    expect(document.body.textContent).contains('cameras could not play')
    await press('Retry video')
    expect(document.querySelectorAll('video')).length(1)
    expect(document.body.textContent).not.contains('Retry video')
  })
})

describe('TV statistics as the game moves on', () => {
  const START = Date.parse('2026-10-01T00:00:00Z')
  const statistics = client.gameStatistics.bind(client)
  // A test build's `Animated` ends every animation as it starts: these need
  // the one the app has.
  const animated = Animated as { timing: typeof Animated.timing }
  const { timing } = animated
  beforeEach(() => {
    animated.timing = AnimatedImplementation.timing
  })
  afterEach(async () => {
    animated.timing = timing
    client.gameStatistics = statistics
    await restoreMotion()
  })
  const el = (id: string): HTMLElement =>
    document.querySelector<HTMLElement>(`[data-testid="${id}"]`)!
  const wait = async (milliseconds: number): Promise<void> => {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, milliseconds))
    })
  }
  /** Lets a fade out end, which draws what comes, and that fade in. */
  async function faded(): Promise<void> {
    await wait(250)
    await wait(300)
  }
  /** Plays on to `seconds` into the recording. */
  async function seek(seconds: number): Promise<void> {
    await act(async () => {
      const video = document.querySelector('video')!
      video.currentTime = seconds
      video.dispatchEvent(new window.Event('timeupdate', { bubbles: true }))
      await pause()
    })
  }
  /** Opens the panel, and with it both sides' tables. */
  async function openStatistics(): Promise<void> {
    await press('Close panel')
    await press('Box score')
    await press('Team and player statistics')
    await wait(400)
  }

  const arm = (
    id: number,
    name: string,
    lbfp: number | null
  ): ReplayBoxScore['home']['pitching'][number] => ({
    id,
    name,
    outs: 3,
    ip: '1.0',
    h: 1,
    r: 0,
    er: 0,
    bb: 0,
    k: 2,
    hbp: 0,
    strikes: 9,
    pc: 15,
    lbfp,
    current: false
  })
  /** The game's box with these innings, and these on the home mound. */
  function boxOf(
    data: GameStatistics,
    pitching: ReplayBoxScore['home']['pitching'],
    innings = 1
  ): ReplayBoxScore {
    const box = structuredClone(data.initial!)
    box.home.pitching = pitching
    box.home.innings = Array.from({ length: innings }, () => 0)
    box.away.innings = Array.from({ length: innings }, () => 0)
    return box
  }
  /** Answers one box from the start, and another from five seconds in. */
  function answer(boxes: (data: GameStatistics) => ReplayBoxScore[]): void {
    // A game with plays, which has a box to change.
    wide = true
    client.gameStatistics = async (id: string) => {
      const data = await statistics(id)
      const [first, second] = boxes(data)
      data.initial = first
      data.boxes = [
        {
          at: START + 5000,
          position: null,
          box: second ?? first,
          message: null
        }
      ]
      return data
    }
  }
  const starter = arm(301, 'Vida Blue', 12)
  const reliever = arm(302, 'Rollie Fingers', null)

  /** A pitching row's cells after its name, by the name it starts with. */
  const pitcherRow = (side: string, name: string): HTMLElement =>
    [...el(`tv-stats-${side}`).querySelectorAll<HTMLElement>('div')].find(
      node =>
        node.children.length === 11 &&
        node.firstElementChild?.textContent === name
    )!

  it('draws LBFP after the pitch count, wide enough for its head, which takes one line', async function () {
    this.timeout(20000)
    viewport = await windowSize(1920, 1080)
    answer(data => [boxOf(data, [starter, reliever])])
    await render()
    await seek(1)
    await openStatistics()
    const heads = [...pitcherRow('home', 'Pitching').children] as HTMLElement[]
    expect(heads.slice(-3).map(cell => cell.textContent)).deep.equals([
      '#P',
      'LBFP',
      'S'
    ])
    expect(pitcherRow('home', 'Vida Blue').children[9].textContent).equals('12')
    expect(pitcherRow('home', 'Rollie Fingers').children[9].textContent).equals(
      '—'
    )
    expect(pitcherRow('home', 'Totals').children[9].textContent).equals('—')
    // Half the panel, less the names, shared out as the cells grow.
    const px = (value: string): number => Number.parseFloat(value)
    const panel = getComputedStyle(el('tv-box-panel'))
    const columns = getComputedStyle(el('tv-stats-home').parentElement!)
    const row =
      (1920 -
        px(panel.paddingLeft) -
        px(panel.paddingRight) -
        px(columns.gap)) /
      2
    const [name, ...cells] = heads
    const shares = cells.map(cell => px(getComputedStyle(cell).flexGrow))
    const room =
      ((row - px(getComputedStyle(name).width)) * shares[8]) /
      shares.reduce((sum, share) => sum + share, 0)
    const head = getComputedStyle(cells[8])
    expect(room).least(textWidth('LBFP', px(head.fontSize)))
    // His figure stands under it.
    expect(
      getComputedStyle(pitcherRow('home', 'Vida Blue').children[9]).flexGrow
    ).equals(head.flexGrow)
    for (const cell of cells)
      expect(getComputedStyle(cell).whiteSpace, cell.textContent!).equals(
        'nowrap'
      )
  })

  it('eases a side to its new height as a reliever joins, his row there from the first', async function () {
    this.timeout(20000)
    await rememberMotion(false)
    answer(data => [boxOf(data, [starter]), boxOf(data, [starter, reliever])])
    await render()
    await seek(1)
    await openStatistics()
    const home = el('tv-stats-home')
    const row = pitcherRow('home', 'Vida Blue')
    const layOut = async (height: number): Promise<void> => {
      await act(async () => {
        ;(
          home.firstElementChild as unknown as {
            __reactLayoutHandler: (event: unknown) => void
          }
        ).__reactLayoutHandler({
          nativeEvent: { layout: { x: 0, y: 0, width: 896, height } }
        })
      })
    }
    await layOut(400)
    expect(home.style.height).equals('400px')
    await seek(6)
    // His row is drawn, inside the height the side had.
    expect(pitcherRow('home', 'Rollie Fingers')).not.equals(undefined)
    expect(home.style.height).equals('400px')
    expect(getComputedStyle(home).overflowY).equals('hidden')
    await layOut(452)
    await wait(40)
    const midway = Number.parseFloat(home.style.height)
    expect(midway).greaterThan(400)
    expect(midway).lessThan(452)
    await wait(400)
    expect(home.style.height).equals('452px')
    // Nothing was drawn anew, or faded.
    expect(el('tv-stats-home')).equals(home)
    expect(pitcherRow('home', 'Vida Blue')).equals(row)
  })

  it('fades the old innings out before a seventh’s come, and back as it is stepped back', async function () {
    this.timeout(20000)
    await rememberMotion(false)
    answer(data => [boxOf(data, [starter], 6), boxOf(data, [starter], 7)])
    await render()
    await seek(1)
    await openStatistics()
    const seventh = (): HTMLElement | null =>
      document.querySelector('[data-testid="tv-score-column-7"]')
    const sides = el('tv-stats-home')
    expect(seventh()).equals(null)
    await seek(6)
    // Still the six, going.
    expect(seventh()).equals(null)
    await wait(60)
    expect(Number(el('tv-line-score-fade').style.opacity)).lessThan(1)
    await faded()
    expect(seventh()).not.equals(null)
    expect(Number(el('tv-line-score-fade').style.opacity)).equals(1)
    await seek(1)
    expect(seventh()).not.equals(null)
    await faded()
    expect(seventh()).equals(null)
    expect(Number(el('tv-line-score-fade').style.opacity)).equals(1)
    // The tables below stood through it all.
    expect(el('tv-stats-home')).equals(sides)
  })

  it('fades “Loading statistics…” out before a failed read’s message and Retry, and them out before the figures', async function () {
    this.timeout(20000)
    await rememberMotion(false)
    answer(data => [boxOf(data, [starter])])
    const answered = client.gameStatistics.bind(client)
    let fail: () => void = () => undefined
    client.gameStatistics = async () =>
      await new Promise<never>((_resolve, reject) => {
        fail = () => {
          reject(new Error('Unreachable'))
        }
      })
    await render()
    await seek(1)
    await openStatistics()
    const content = (): string => el('tv-stats-content').textContent ?? ''
    const figures = (): HTMLElement | null =>
      document.querySelector('[data-testid="tv-stats-home"]')
    const retry = (): HTMLElement | null =>
      document.querySelector('[aria-label="Retry statistics"]')
    expect(content()).includes('Loading statistics…')
    await act(async () => {
      fail()
      await pause()
    })
    // Still the words, in the render that brings the message.
    expect(content()).includes('Loading statistics…')
    expect(retry()).equals(null)
    await faded()
    expect(content())
      .includes('Statistics could not load.')
      .and.not.includes('Loading statistics…')
    expect(retry()).not.equals(null)
    expect(Number(el('tv-stats-content').style.opacity)).equals(1)
    // Read again, the message and its button go the same way.
    client.gameStatistics = answered
    await press('Retry statistics')
    expect(retry()).not.equals(null)
    expect(figures()).equals(null)
    await faded()
    expect(retry()).equals(null)
    expect(figures()).not.equals(null)
    expect(Number(el('tv-stats-content').style.opacity)).equals(1)
  })

  it('changes at once what the closed panel holds', async function () {
    this.timeout(20000)
    await rememberMotion(false)
    answer(data => [
      boxOf(data, [starter], 6),
      boxOf(data, [starter, reliever], 7)
    ])
    await render()
    await seek(1)
    await seek(6)
    expect(
      document.querySelector('[data-testid="tv-score-column-7"]')
    ).not.equals(null)
    expect(Number(el('tv-line-score-fade').style.opacity)).equals(1)
  })
})

describe('U19 the sponsor logo on every TV camera', () => {
  const tv: LogoPlacement = {
    side: 0.03,
    top: 0.04,
    maxWidth: 0.2,
    maxHeight: 0.2
  }
  const sponsored: GameSponsors = {
    leagueId: 'lea_al',
    logo: { url: 'https://cdn.example.test/logo.png', width: 480, height: 120 },
    reels: [],
    overlay: {
      logo: { ...defaultSponsorSettings.logo, tv },
      reel: defaultSponsorSettings.reel
    }
  }
  const logos = (): HTMLElement[] => [
    ...document.querySelectorAll<HTMLElement>('[data-testid="sponsor-logo"]')
  ]
  const px = (value: string): number => Number.parseFloat(value)

  it('draws the TV placement in each camera’s upper right, under the board', async () => {
    viewport = await windowSize(1920, 1080)
    sponsorsAnswer = sponsored
    await render()
    await act(async () => {
      await pause()
    })
    const drawn = logos()
    expect(drawn).length(4)
    for (let index = 0; index < 4; index++) {
      const angle = document.querySelector<HTMLElement>(
        `[data-testid="tv-angle-${index}"]`
      )!
      const logo = angle.querySelector<HTMLElement>(
        '[data-testid="sponsor-logo"]'
      )!
      expect(logo, `camera ${index}`).not.equals(null)
      const frame = angle.parentElement!
      const rect = logoRect(
        { x: 0, y: 0, w: px(frame.style.width), h: px(frame.style.height) },
        tv,
        { width: 480, height: 120 }
      )
      expect(px(logo.style.left)).closeTo(rect.x, 0.5)
      expect(px(logo.style.top)).closeTo(rect.y, 0.5)
      expect(px(logo.style.width)).closeTo(rect.w, 0.5)
      expect(getComputedStyle(logo).pointerEvents).equals('none')
    }
    // The board is drawn after the cameras, over them.
    const board = document.querySelector('[data-testid="tv-scoreboard"]')
    if (board != null)
      expect(
        drawn[0].compareDocumentPosition(board) &
          window.Node.DOCUMENT_POSITION_FOLLOWING
      ).not.equals(0)
    expect(sponsorReads).equals(1)
  })

  it('draws a new logo on every camera after a notice on its own socket (U15)', async () => {
    viewport = await windowSize(1920, 1080)
    live = true
    sponsorsAnswer = { ...sponsored, logo: null }
    await render()
    await connect()
    await advance(SPONSORS_AFTER_MS)
    expect(logos()).deep.equals([])
    sponsorsAnswer = sponsored
    drain()
    await act(async () => {
      openSockets()[0].receive({ type: 'changed' })
    })
    await advance(SPONSORS_AFTER_MS)
    expect(drain()).deep.equals({ sponsors: 1 })
    expect(logos()).length(4)
  })

  it('draws none when the game has no sponsorship to read', async () => {
    viewport = await windowSize(1920, 1080)
    sponsorsAnswer = null
    await render()
    expect(sponsorReads).equals(1)
    expect(logos()).deep.equals([])
  })
})

describe('U19 the sponsor reel on the TV', () => {
  const sponsored = (startMs: number, durationMs: number): GameSponsors => ({
    leagueId: 'lea_al',
    logo: null,
    reels: [
      {
        id: 'srp_tv',
        reelId: 'srl_tv',
        url: 'https://cdn.example.test/reel.mp4',
        width: 640,
        height: 360,
        startMs,
        durationMs
      }
    ],
    overlay: {
      logo: defaultSponsorSettings.logo,
      reel: defaultSponsorSettings.reel
    }
  })
  const px = (value: string): number => Number.parseFloat(value)

  it('plays the reel over the top-left camera of four, the board making way, with the heard camera turned down', async () => {
    viewport = await windowSize(1920, 1080)
    // On over every moment the cameras could be at.
    sponsorsAnswer = sponsored(0, 4_000_000_000_000)
    await render()
    // The cameras load and report where they are: the TV has its wall time.
    const cameras = [...document.querySelectorAll('video')]
    await act(async () => {
      for (const video of cameras) {
        Object.defineProperty(video, 'duration', {
          configurable: true,
          value: 600
        })
        video.dispatchEvent(
          new window.Event('durationchange', { bubbles: true })
        )
      }
      await pause()
    })
    // Ten seconds on with the remote: the TV's clock has a wall time.
    await press('Close panel')
    await act(async () => {
      emitTvDirection('right')
      await pause()
    })
    await act(async () => {
      await pause()
    })
    const reel = document.querySelector<HTMLElement>(
      '[data-testid="sponsor-reel"]'
    )!
    expect(reel).not.equals(null)
    expect(px(reel.style.left) + px(reel.style.width)).at.most(960 + 0.5)
    expect(px(reel.style.top) + px(reel.style.height)).at.most(540 + 0.5)
    expect(document.querySelector('[data-testid="tv-scoreboard"]')).equals(null)
    const volumes = [
      ...document.querySelectorAll<HTMLVideoElement>(
        '[data-testid^="tv-angle-"] video'
      )
    ].map(video => video.volume)
    expect(Math.min(...volumes)).lessThan(Math.max(...volumes))
  })

  it('draws no reel outside one', async () => {
    viewport = await windowSize(1920, 1080)
    sponsorsAnswer = sponsored(1000, 1000)
    await render()
    await act(async () => {
      await pause()
    })
    expect(document.querySelector('[data-testid="sponsor-reel"]')).equals(null)
  })
})

describe('the TV following a live game over its sockets', () => {
  const down = async (): Promise<void> => {
    throw Object.assign(new Error('Unavailable'), { status: 503 })
  }
  const denied = async (): Promise<void> => {
    throw Object.assign(new Error('Denied'), { status: 403 })
  }
  /** Holds a read's answers until the test lets each one land. */
  const holding = (): {
    hold: () => Promise<void>
    held: Array<() => void>
    land: (index: number) => Promise<void>
  } => {
    const held: Array<() => void> = []
    return {
      held,
      hold: async () => {
        await new Promise<void>(resolve => {
          held.push(resolve)
        })
      },
      land: async index => {
        await act(async () => {
          held[index]()
          await flush()
        })
      }
    }
  }
  const lineStep = (at: number, runs: number): LineScoreStep => ({
    at,
    line: {
      away: { innings: [runs], r: runs, h: 0, e: 0 },
      home: { innings: [0], r: 0, h: 0, e: 0 }
    }
  })
  const cameras = (): HTMLVideoElement[] => [
    ...document.querySelectorAll<HTMLVideoElement>(
      '[data-testid^="tv-angle-"] video'
    )
  ]
  /** Every camera has loaded, as its recording or its stream does. */
  const loadCameras = async (duration = 600): Promise<void> => {
    await act(async () => {
      for (const video of cameras()) {
        Object.defineProperty(video, 'duration', {
          configurable: true,
          value: duration
        })
        video.dispatchEvent(
          new window.Event('durationchange', { bubbles: true })
        )
      }
      await flush()
    })
  }
  /** Every camera shows its picture at `seconds`. */
  const show = async (seconds: number): Promise<void> => {
    await act(async () => {
      for (const video of cameras()) {
        video.currentTime = seconds
        video.dispatchEvent(new window.Event('seeked'))
        video.dispatchEvent(new window.Event('timeupdate'))
      }
      await flush()
    })
  }
  const failCameras = async (): Promise<void> => {
    await act(async () => {
      for (const video of cameras()) {
        Object.defineProperty(video, 'error', {
          configurable: true,
          value: { code: 3, message: 'fixture' }
        })
        video.dispatchEvent(new window.Event('error', { bubbles: true }))
      }
      await flush()
    })
  }
  /** The game's change notice, on every socket the player holds. */
  const change = async (fromMs?: number): Promise<void> => {
    await act(async () => {
      for (const socket of openSockets())
        socket.receive({
          type: 'changed',
          ...(fromMs == null ? {} : { fromMs })
        })
      await flush()
    })
  }
  const drop = async (dropped: FakeSocket[], code: number): Promise<void> => {
    await act(async () => {
      for (const socket of dropped) socket.drop(code)
      await flush()
    })
  }
  const placeOverlay = async (shown: boolean): Promise<void> => {
    overlay = { ...SHOWN_OVERLAY, show: shown }
    await act(async () => {
      pollPlacement!()
      await flush()
    })
  }
  const remote = async (type: string, action = 0): Promise<void> => {
    await act(async () => {
      emitTvDirection(type, action)
      await flush()
    })
  }
  const openGame = async (id: string): Promise<void> => {
    await act(async () => {
      root!.render(player({ game: { ...game, id } }, client))
      await pause()
    })
  }
  /** What was read of the game, leaving out the cameras' own wall timelines. */
  const drainGame = (): Partial<Record<Read, number>> => {
    const counts = drain()
    delete counts.wall
    return counts
  }
  /**
   * A live game with its sockets open and its picture `seconds` in, after the
   * tick that reads what the opening sockets marked. Ticks then come at 15 s,
   * 25 s and so on.
   */
  const follow = async (seconds = 100): Promise<void> => {
    live = true
    await render()
    await connect()
    await loadCameras()
    await show(seconds)
    await advance(5000)
    drain()
  }
  const panel = (): string =>
    document.querySelector('[data-testid="tv-stats-scroll"]')!.textContent!
  const lineBox = (): HTMLElement | null =>
    document.querySelector<HTMLElement>('[data-testid="line-score-box"]')
  const boxRect = (): string[] | null => {
    const view = lineBox()?.parentElement
    // Seen, not only there to be laid out.
    if (view == null || getComputedStyle(view).opacity === '0') return null
    const { left, top, width, height } = view.style
    return [left, top, width, height]
  }
  interface Drawn {
    board: boolean
    line: string[] | null
  }
  const drawn = (): Drawn => ({
    // Seen, not only there to measure itself.
    board:
      document.querySelector('[data-testid="scoreboard-overlay"]') !== null,
    line: boxRect()
  })
  const NEITHER: Drawn = { board: false, line: null }
  /** What each commit from now on leaves on the screen. */
  const watch = (): { seen: Drawn[]; stop: () => void } => {
    const seen: Drawn[] = []
    const observer = new window.MutationObserver(() => {
      seen.push(drawn())
    })
    observer.observe(document.body, {
      attributes: true,
      childList: true,
      subtree: true
    })
    return {
      seen,
      stop: () => {
        observer.disconnect()
      }
    }
  }
  /**
   * The master camera's progress interval: the native prop, which no DOM
   * shows. Read down from the root's current tree, since an element's own
   * fiber can be the one of the render before.
   */
  const progressInterval = (): number | undefined => {
    interface Fiber {
      memoizedProps: { progressUpdateInterval?: number } | null
      stateNode: unknown
      child: Fiber | null
      sibling: Fiber | null
    }
    const video = cameras()[0]
    const find = (first: Fiber | null, outer?: number): number | undefined => {
      for (let fiber = first; fiber !== null; fiber = fiber.sibling) {
        const interval = fiber.memoizedProps?.progressUpdateInterval ?? outer
        if (fiber.stateNode === video) return interval
        const found = find(fiber.child, interval)
        if (found !== undefined) return found
      }
      return undefined
    }
    const host = document.body.firstElementChild!
    const key = Object.keys(host).find(name =>
      name.startsWith('__reactContainer$')
    )!
    const top = (
      host as unknown as Record<string, { stateNode: { current: Fiber } }>
    )[key]
    return find(top.stateNode.current)
  }

  it('leaves the board and the sponsors a socket each, signed in as the viewer (U1)', async () => {
    live = true
    await render()
    const open = openSockets()
    expect(open.map(socket => socket.url)).deep.equals([
      'wss://example.test/api/v1/scoreboard/game/socket?timeline=1',
      'wss://example.test/api/v1/scoreboard/game/socket?timeline=1'
    ])
    for (const socket of open)
      expect(socket.headers).deep.equals({
        Authorization: 'Bearer viewer-session'
      })
    // Neither is the line score's: a notice on each reads the sponsors once
    // and, over the board's, the line score once.
    await connect()
    await advance(SPONSORS_AFTER_MS)
    drain()
    await act(async () => {
      open[0].receive({ type: 'changed' })
    })
    await advance(SPONSORS_AFTER_MS)
    expect(drain()).deep.equals({ sponsors: 1 })
    await act(async () => {
      open[1].receive({ type: 'changed' })
    })
    await advance(NOTICE_DEBOUNCE_MS)
    expect(drain()).deep.equals({ board: 1, line: 1 })
  })

  it('reads the board and line score once a notice, the sponsors a random moment later, and the statistics and highlights at the next tick (U2)', async () => {
    await follow()
    await change()
    await advance(NOTICE_DEBOUNCE_MS - 1)
    expect(drainGame()).deep.equals({})
    await advance(1)
    expect(boardAsks).deep.equals([
      { gameId: 'game', fromMs: BASE + 100_000 - LOOK_BACK_MS }
    ])
    expect(drainGame()).deep.equals({ board: 1, line: 1 })
    await advance(1499)
    expect(drainGame()).deep.equals({})
    await advance(1)
    expect(drainGame()).deep.equals({ sponsors: 1 })
    // Up to the tick at 15 s, and not again at the one after.
    await advance(8249)
    expect(drainGame()).deep.equals({})
    await advance(1)
    expect(drainGame()).deep.equals({ statistics: 1, highlights: 1 })
    await advance(BOARD_POLL_MS)
    expect(drainGame()).deep.equals({})
    // A burst is one change.
    for (let i = 0; i < 3; i++) {
      await change()
      await advance(100)
    }
    await advance(NOTICE_DEBOUNCE_MS)
    expect(drainGame()).deep.equals({ board: 1, line: 1 })
    await advance(BOARD_POLL_MS)
    expect(drainGame()).deep.equals({
      sponsors: 1,
      statistics: 1,
      highlights: 1
    })
    // An older correction is read from its own time, never before the window.
    for (const [fromMs, asked] of [
      [BASE + 10_000, BASE + 10_000],
      [BASE - 5000, BASE]
    ]) {
      await change(fromMs)
      await advance(NOTICE_DEBOUNCE_MS)
      expect(boardAsks.map(ask => ask.fromMs)).deep.equals([asked])
      drain()
    }
  })

  it('draws a reading that arrives live mid-wipe, with fine progress until its second wipe ends (U3)', async () => {
    viewport = await windowSize(1920, 1080)
    boardSteps = [boardStep(BASE)]
    await follow(50)
    expect(progressInterval()).equals(250)
    const hit = boardStep(BASE + 50_000)
    const reading = { mph: 87, startedAt: hit.at, receivedAt: hit.at }
    hit.state.exitReading = reading
    boardSteps = [boardStep(BASE), hit]
    await change()
    await advance(NOTICE_DEBOUNCE_MS)
    await show(50.25)
    const caption = document.querySelector<HTMLElement>(
      '[data-scoreboard="exitSpeed"]'
    )!
    expect(caption.textContent).equals('Exit: 87 MPH')
    const mask = caption.parentElement!.parentElement!
    expect(parseFloat(getComputedStyle(mask).width)).equals(96.5)
    expect(progressInterval()).equals(33)
    const ends = (exitWipes(reading)[1].to - BASE) / 1000
    await show(ends - 0.1)
    expect(progressInterval()).equals(33)
    await show(ends + 0.1)
    expect(progressInterval()).equals(250)
    expect(document.querySelector('[data-scoreboard="exitSpeed"]')).equals(null)
  })

  it('reads nothing but the wall timelines in a quiet minute (U4)', async () => {
    await follow()
    await advance(60_000)
    expect(drain()).deep.equals({ wall: 4 * 6 })
  })

  it('polls everything every 10 s while its sockets are down, and stops once they are back (U5)', async () => {
    await follow()
    await drop(openSockets(), 1006)
    await advance(3 * BOARD_POLL_MS)
    // The first read after the drop is of the whole window.
    expect(boardAsks.map(ask => ask.fromMs)).deep.equals([
      BASE,
      BASE + 100_000 - LOOK_BACK_MS,
      BASE + 100_000 - LOOK_BACK_MS
    ])
    expect(drainGame()).deep.equals({
      board: 3,
      line: 3,
      statistics: 3,
      highlights: 3,
      sponsors: 3
    })
    await connect()
    expect(drainGame()).deep.equals({ board: 1, line: 1 })
    // What was announced with no socket to hear it is read too.
    await advance(SPONSORS_AFTER_MS)
    expect(drainGame()).deep.equals({ sponsors: 1 })
    await advance(BOARD_POLL_MS)
    expect(drainGame()).deep.equals({ statistics: 1, highlights: 1 })
    await advance(60_000)
    expect(drainGame()).deep.equals({})
    // Back before a poll came, the reopened socket reads the whole window.
    await drop(openSockets(), 1006)
    await advance(3000)
    await connect()
    expect(boardAsks.map(ask => ask.fromMs)).deep.equals([BASE])
  })

  for (const code of [4401, 4403, 4404])
    it(`makes no further socket after a ${code}, and polls on (U6)`, async () => {
      await follow()
      const made = sockets.sockets.length
      await drop(openSockets(), code)
      await advance(3 * BOARD_POLL_MS)
      expect(sockets.sockets).length(made)
      expect(drainGame()).deep.equals({
        board: 3,
        line: 3,
        statistics: 3,
        highlights: 3,
        sponsors: 3
      })
    })

  it('reads a recorded game that is over once, whatever the viewer does (U7)', async () => {
    viewport = await windowSize(1920, 1080)
    count = 1
    boardSteps = [boardStep(BASE)]
    await render()
    await loadCameras()
    expect(drain()).deep.equals({
      board: 1,
      line: 1,
      statistics: 1,
      highlights: 1,
      sponsors: 1,
      wall: 1
    })
    await advance(60_000)
    expect(drain()).deep.equals({})
    expect(clock.pending()).equals(0)
    await press('Close panel')
    const quiet = async (move: string): Promise<void> => {
      await advance(1000)
      expect(drain(), move).deep.equals({})
    }
    await remote('right')
    expect(cameras()[0].currentTime).equals(10)
    await quiet('a skip')
    await act(async () => {
      emitTvPan('Began', 0)
      emitTvPan('Changed', 100)
      emitTvPan('Ended', 100)
      await flush()
    })
    expect(cameras()[0].currentTime).greaterThan(10)
    await quiet('a scrub')
    await press('Highlights')
    await press('Home run')
    expect(cameras()[0].currentTime).equals(5)
    await quiet('a highlight')
    await act(async () => {
      cameras()[0].dispatchEvent(new window.Event('ended', { bubbles: true }))
      await flush()
    })
    await press('Close panel')
    await press('Play')
    expect(cameras()[0].currentTime).equals(0)
    await quiet('Play at the end')
    expect(sockets.sockets).length(0)
  })

  it('asks again for a recorded game’s board and line score only until they arrive (U7)', async () => {
    count = 1
    before = { board: down, line: down }
    await render()
    await loadCameras()
    await press('Close panel')
    drain()
    await advance(5000)
    expect(drain()).deep.equals({})
    await advance(BOARD_POLL_MS)
    expect(drain()).deep.equals({ board: 1, line: 1 })
    await remote('right')
    await advance(500)
    expect(drain()).deep.equals({ board: 1, line: 1 })
    before = { board: down }
    await advance(9500)
    expect(drain()).deep.equals({ board: 1, line: 1 })
    before = {}
    await advance(BOARD_POLL_MS)
    expect(drain()).deep.equals({ board: 1 })
    expect(clock.pending()).equals(0)
    await advance(60_000)
    expect(drain()).deep.equals({})
  })

  it('reads a game in progress with no live camera every 10 s, over no socket (U8)', async () => {
    inProgress = true
    await render()
    await loadCameras()
    await show(0)
    await show(100)
    drain()
    await advance(5000)
    for (let i = 0; i < 2; i++) {
      // From a minute before the picture, not the whole game.
      expect(boardAsks.map(ask => ask.fromMs)).deep.equals([
        BASE + 100_000 - LOOK_BACK_MS
      ])
      expect(drain()).deep.equals({
        board: 1,
        line: 1,
        statistics: 1,
        highlights: 1,
        sponsors: 1
      })
      await advance(BOARD_POLL_MS)
    }
    expect(sockets.sockets).length(0)
  })

  for (const code of [1006, 4403])
    it(`keeps the line score moving with the overlay hidden, also after a ${code} (U9)`, async () => {
      viewport = await windowSize(1920, 1080)
      count = 3
      live = true
      overlay = { ...SHOWN_OVERLAY, show: false }
      lineSteps = [lineStep(BASE, 41)]
      await render()
      // The sponsors' and the line score's own.
      expect(openSockets()).length(2)
      drain()
      await connect()
      expect(drainGame()).deep.equals({ line: 1 })
      await loadCameras()
      await show(1)
      expect(lineBox()!.textContent).contains('41')
      await advance(5000)
      expect(drainGame().sponsors).equals(1)
      await advance(BOARD_POLL_MS)
      for (let i = 0; i < 2; i++) {
        expect(drainGame()).deep.equals({
          line: 1,
          statistics: 1,
          highlights: 1
        })
        await advance(BOARD_POLL_MS)
      }
      await drop([openSockets()[1]], code)
      lineSteps = [lineStep(BASE, 42)]
      await advance(9999)
      expect(lineBox()!.textContent).contains('41')
      await advance(1)
      expect(lineBox()!.textContent).contains('42')
    })

  it('hands the game from the line score’s socket to the board’s and back with the overlay (U9)', async () => {
    live = true
    overlay = { ...SHOWN_OVERLAY, show: false }
    await render()
    await connect()
    await advance(5000)
    const [sponsorsSocket, lineSocket] = openSockets()
    drain()
    await placeOverlay(true)
    expect(lineSocket.closedWith).equals(1000)
    expect(openSockets()).length(2)
    expect(openSockets()[0]).equals(sponsorsSocket)
    const boardSocket = openSockets()[1]
    expect(drainGame().board).equals(1)
    await connect()
    await advance(BOARD_POLL_MS)
    drain()
    await advance(2 * BOARD_POLL_MS)
    expect(drainGame()).deep.equals({})
    await placeOverlay(false)
    expect(boardSocket.closedWith).equals(1000)
    expect(openSockets()).length(2)
    expect(openSockets()[1]).not.equals(boardSocket)
    await connect()
    drain()
    await advance(2 * BOARD_POLL_MS)
    expect(drainGame()).deep.equals({ line: 2, statistics: 2, highlights: 2 })
  })

  for (const [asker, begin] of [
    [
      'a tick’s',
      async () => {
        await change()
        await advance(BOARD_POLL_MS)
      }
    ],
    [
      'a poll’s, with a notice during it',
      async () => {
        await drop(openSockets(), 1006)
        await advance(BOARD_POLL_MS)
        await connect()
      }
    ],
    [
      'Retry’s',
      async () => {
        await press('Retry statistics')
      }
    ]
  ] as const)
    it(`has one statistics read out and one waiting while the first is ${asker} (U10)`, async () => {
      statisticsNote = asker === 'Retry’s' ? null : 'Statistics 1'
      await follow()
      const reading = holding()
      before.statistics = reading.hold
      statisticsNote = 'Statistics 2'
      await begin()
      expect(reading.held).length(1)
      await change()
      await advance(2 * BOARD_POLL_MS)
      expect(reading.held).length(1)
      statisticsNote = 'Statistics 3'
      await reading.land(0)
      expect(panel()).contains('Statistics 2')
      expect(reading.held).length(2)
      await reading.land(1)
      expect(panel()).contains('Statistics 3')
      await advance(2 * BOARD_POLL_MS)
      expect(reading.held).length(2)
    })

  it('keeps the statistics and highlights through a failed refresh and asks again by itself (U11)', async () => {
    statisticsNote = 'Statistics 1'
    await follow()
    await press('Highlights')
    before = { statistics: down, highlights: down }
    statisticsNote = 'Statistics 2'
    homeRunTitle = 'Longer home run'
    await change()
    await advance(BOARD_POLL_MS)
    expect(drainGame()).deep.equals({
      board: 1,
      line: 1,
      sponsors: 1,
      statistics: 1,
      highlights: 1
    })
    const page = (): string => document.body.textContent!
    expect(panel()).contains('Statistics 1')
    expect(page()).contains('Home run')
    expect(page()).not.contains('Highlights are unavailable')
    expect(document.querySelector('[aria-label="Retry statistics"]')).equals(
      null
    )
    // Either one failing is asked for again.
    before = { highlights: down }
    await advance(BOARD_POLL_MS)
    expect(panel()).contains('Statistics 2')
    expect(page()).not.contains('Longer home run')
    before = {}
    await advance(BOARD_POLL_MS)
    expect(page()).contains('Longer home run')
    drain()
    await advance(2 * BOARD_POLL_MS)
    expect(drainGame()).deep.equals({})
  })

  it('asks once more after a new highlight, whose still may not have been there yet (U21)', async () => {
    await follow()
    await press('Highlights')
    laterClip = true
    await change()
    await advance(BOARD_POLL_MS)
    const still = (): string | null | undefined =>
      [...document.querySelectorAll('img')]
        .map(image => image.getAttribute('src'))
        .find(uri => uri?.includes('later.jpg') === true)
    const first = still()
    expect(first).not.equals(undefined)
    drain()
    await advance(BOARD_POLL_MS)
    expect(drainGame()).deep.equals({ statistics: 1, highlights: 1 })
    expect(still()).not.equals(first)
    await advance(60_000)
    expect(drainGame()).deep.equals({})
  })

  it('asks again at the next tick for a board, line score or sponsors read that failed after a notice (U11)', async () => {
    viewport = await windowSize(1920, 1080)
    count = 3
    boardSteps = [boardStep(BASE)]
    lineSteps = [lineStep(BASE, 41)]
    await follow()
    before = { board: down, line: down, sponsors: down }
    const hit = boardStep(BASE + 40_000)
    boardSteps = [...boardSteps, hit]
    lineSteps = [lineStep(BASE, 42)]
    // The change is older than the minute the next ask would look back.
    await change(BASE + 30_000)
    await advance(SPONSORS_AFTER_MS)
    const each = { board: 1, line: 1, sponsors: 1 }
    expect(drainGame()).deep.equals(each)
    expect(lineBox()!.textContent).contains('41')
    await advance(BOARD_POLL_MS - SPONSORS_AFTER_MS)
    expect(drainGame()).deep.equals({
      ...each,
      statistics: 1,
      highlights: 1
    })
    before = {}
    await advance(BOARD_POLL_MS)
    expect(boardAsks.map(ask => ask.fromMs)).deep.equals([BASE + 30_000])
    expect(drainGame()).deep.equals(each)
    expect(lineBox()!.textContent).contains('42')
    await advance(60_000)
    expect(drainGame()).deep.equals({})
    // A refusal is not asked again.
    before = { board: denied, line: denied, sponsors: denied }
    await change()
    await advance(SPONSORS_AFTER_MS)
    drain()
    await advance(BOARD_POLL_MS)
    expect(drainGame()).deep.equals({ statistics: 1, highlights: 1 })
  })

  it('clears the statistics when access goes, and asks again only after a change (U11)', async () => {
    statisticsNote = 'Statistics 1'
    await follow()
    before = { statistics: denied, highlights: denied }
    await change()
    await advance(BOARD_POLL_MS)
    expect(panel()).contains('You do not have access to these statistics.')
    expect(panel()).not.contains('Statistics 1')
    drain()
    await advance(2 * BOARD_POLL_MS)
    expect(drainGame()).deep.equals({})
    before = {}
    await change()
    await advance(BOARD_POLL_MS)
    expect(panel()).contains('Statistics 1')
  })

  it('offers Retry statistics after a first read that failed, for all that is missing (U11)', async () => {
    before = { statistics: down, board: down, line: down, highlights: down }
    statisticsNote = 'Statistics 1'
    await render()
    await loadCameras()
    await show(0)
    expect(panel()).contains('Statistics could not load')
    await press('Highlights')
    expect(document.body.textContent).contains('Highlights are unavailable')
    before = {}
    drain()
    await press('Retry statistics')
    expect(drain()).deep.equals({
      statistics: 1,
      highlights: 1,
      board: 1,
      line: 1
    })
    expect(panel()).contains('Statistics 1')
    expect(document.body.textContent).contains('Home run')
    expect(document.body.textContent).not.contains('Highlights are unavailable')
  })

  it('asks once around each move of a followed game, half a second after it (U12)', async () => {
    viewport = await windowSize(1920, 1080)
    count = 1
    inProgress = true
    random = 0.99
    await render()
    await loadCameras()
    await press('Close panel')
    await show(0)
    await show(200)
    drain()
    const asksOnce = async (move: string): Promise<void> => {
      const wallMs = BASE + cameras()[0].currentTime * 1000
      await advance(499)
      expect(drain(), move).deep.equals({})
      await advance(1)
      expect(boardAsks, move).length(1)
      expect(boardAsks[0].fromMs, move).closeTo(
        Math.max(BASE, wallMs - LOOK_BACK_MS),
        1
      )
      expect(drain(), move).deep.equals({ board: 1, line: 1 })
    }
    await remote('right')
    expect(cameras()[0].currentTime).equals(210)
    await asksOnce('a skip')
    await act(async () => {
      emitTvPan('Began', 0)
      emitTvPan('Changed', 100)
      emitTvPan('Ended', 100)
      await flush()
    })
    expect(cameras()[0].currentTime).greaterThan(210)
    await asksOnce('a scrub')
    await press('Highlights')
    await press('Home run')
    expect(cameras()[0].currentTime).equals(5)
    await asksOnce('a highlight')
    await act(async () => {
      cameras()[0].dispatchEvent(new window.Event('ended', { bubbles: true }))
      await flush()
    })
    await press('Close panel')
    await press('Play')
    expect(cameras()[0].currentTime).equals(0)
    await asksOnce('a replay from the end')
  })

  it('asks once for a whole held skip, after it ends (U12)', async () => {
    viewport = await windowSize(1920, 1080)
    count = 1
    inProgress = true
    random = 0.99
    await render()
    await loadCameras()
    await press('Close panel')
    drain()
    await remote('longRight', 0)
    // The hold repeats every third of a second on the platform's clock.
    while (cameras()[0].currentTime < 100) {
      const from = cameras()[0].currentTime
      await act(async () => {
        while (cameras()[0].currentTime === from) await pause()
        clock.advance(333)
        await flush()
      })
    }
    await remote('longRight', 1)
    expect(drain()).deep.equals({})
    const wallMs = BASE + cameras()[0].currentTime * 1000
    await advance(500)
    expect(boardAsks.map(ask => ask.fromMs)).deep.equals([
      wallMs - LOOK_BACK_MS
    ])
    expect(drain()).deep.equals({ board: 1, line: 1 })
  })

  it('opens on a chosen clip and asks around it once (U12)', async () => {
    count = 1
    inProgress = true
    random = 0.99
    await render({
      game,
      clip: {
        game,
        videoId: 'elsewhere',
        eventId: 'clip',
        eventType: 'home_run',
        title: 'Home run',
        description: null,
        startOffsetSec: 90,
        playOffsetSec: 91,
        atBatIndex: 0,
        isScoringPlay: true,
        preferred: false,
        stillUrl: ''
      }
    })
    await loadCameras()
    expect(cameras()[0].currentTime).equals(90)
    drain()
    await advance(500)
    expect(boardAsks).deep.equals([
      { gameId: 'game', fromMs: BASE + 90_000 - LOOK_BACK_MS }
    ])
    expect(drain()).deep.equals({ board: 1, line: 1 })
  })

  const startingAt = (at: number, id = ''): void => {
    for (let i = 0; i < 4; i++)
      wallTimelines.set(`${id}${i}`, timelineFor(new Date(at).toISOString()))
  }

  it('keeps the window it opened with through later wall timelines (U13)', async () => {
    await follow()
    const made = sockets.sockets.length
    startingAt(BASE + 30_000)
    await advance(BOARD_POLL_MS)
    drain()
    await change(BASE - 100_000)
    await advance(NOTICE_DEBOUNCE_MS)
    expect(boardAsks.map(ask => ask.fromMs)).deep.equals([BASE])
    expect(sockets.sockets).length(made)
  })

  it('starts the board from the first wall timeline that has a start (U13)', async () => {
    live = true
    for (let i = 0; i < 4; i++) wallTimelines.set(String(i), timelineFor(null))
    await render()
    await connect()
    expect(boardAsks).deep.equals([])
    startingAt(BASE + 30_000)
    await advance(BOARD_POLL_MS)
    expect(boardAsks).deep.equals([{ gameId: 'game', fromMs: BASE + 30_000 }])
    // The board's socket has taken over from the line score's.
    expect(openSockets()).length(2)
    expect(openSockets()[1].readyState).equals(0)
  })

  it('never reads a new load’s board from the old window (U13)', async () => {
    await render()
    await failCameras()
    startingAt(BASE + 30_000)
    drain()
    await press('Retry video')
    expect(boardAsks).deep.equals([{ gameId: 'game', fromMs: BASE + 30_000 }])
    startingAt(BASE + 90_000, 'other-')
    drain()
    await openGame('other')
    expect(boardAsks).deep.equals([{ gameId: 'other', fromMs: BASE + 90_000 }])
  })

  it('drops an older wall timeline that lands after a newer one (U14)', async () => {
    viewport = await windowSize(1920, 1080)
    count = 3
    live = true
    lineSteps = [lineStep(BASE, 41), lineStep(BASE + 100_000, 42)]
    await render()
    await connect()
    await loadCameras()
    const older = holding()
    before.wall = older.hold
    await advance(BOARD_POLL_MS)
    expect(older.held).length(3)
    delete before.wall
    startingAt(BASE + 100_000)
    await advance(BOARD_POLL_MS)
    await act(async () => {
      for (const land of older.held) land()
      await flush()
    })
    await show(1)
    expect(lineBox()!.textContent).contains('42')
    drain()
    await change()
    await advance(SPONSORS_AFTER_MS)
    expect(drain()).deep.equals({ board: 1, line: 1, sponsors: 1 })
    // A read that fails leaves the timeline as it is.
    before.wall = down
    await advance(BOARD_POLL_MS)
    await show(2)
    expect(lineBox()!.textContent).contains('42')
  })

  it('closes every socket and ends every poll with the player (U16)', async () => {
    await follow()
    await remote('right')
    await act(async () => {
      root!.unmount()
      await flush()
    })
    root = undefined
    expect(openSockets()).length(0)
    expect(clock.pending()).equals(0)
    await advance(60_000)
    expect(drain()).deep.equals({})
  })

  it('leaves nothing of one game behind when it opens another (U16)', async () => {
    await follow()
    const old = openSockets()
    await openGame('other')
    expect(old.map(socket => socket.closedWith)).deep.equals([1000, 1000])
    expect(openSockets().map(socket => socket.url)).deep.equals([
      'wss://example.test/api/v1/scoreboard/other/socket?timeline=1',
      'wss://example.test/api/v1/scoreboard/other/socket?timeline=1'
    ])
    await connect()
    await advance(BOARD_POLL_MS)
    expect(boardAsks.every(ask => ask.gameId === 'other')).equals(true)
    drain()
    await advance(60_000)
    expect(drain()).deep.equals({ wall: 4 * 6 })
  })

  describe('with two or three cameras (U18)', () => {
    const three = async (): Promise<void> => {
      viewport = await windowSize(1920, 1080)
      count = 3
      boardSteps = [boardStep(BASE)]
      lineSteps = [lineStep(BASE, 41)]
    }
    /** The line score's view is laid out, as a TV does after it is mounted. */
    const placeLine = async (): Promise<void> => {
      const view:
        | (HTMLElement & { __reactLayoutHandler?: (event: unknown) => void })
        | null
        | undefined = lineBox()?.parentElement
      await act(async () => {
        view?.__reactLayoutHandler?.({
          nativeEvent: { layout: { x: 0, y: 0, width: 960, height: 175 } }
        })
      })
    }
    const measureBoard = async (): Promise<void> => {
      await layOutBoards(
        SCOREBOARD_BOARD_SIZE.width,
        SCOREBOARD_BOARD_SIZE.height
      )
    }
    /** Both are laid out, the board measuring itself. */
    const measure = async (): Promise<void> => {
      await placeLine()
      await measureBoard()
    }
    /** No commit drew the line score without the board, or moved it. */
    const together = (seen: Drawn[]): void => {
      expect(seen.some(one => one.line !== null)).equals(true)
      for (const one of seen)
        if (one.line !== null) {
          expect(one.board).equals(true)
          expect(one.line).deep.equals(boxRect())
        }
    }

    it('draws the line score with a late board, below it', async () => {
      await three()
      const reading = holding()
      before.board = reading.hold
      await render()
      await loadCameras()
      await show(0)
      await show(1)
      expect(drawn()).deep.equals(NEITHER)
      const screen = watch()
      await reading.land(0)
      expect(drawn()).deep.equals(NEITHER)
      await measure()
      screen.stop()
      expect(drawn().board).equals(true)
      expect(parseFloat(boxRect()![1])).greaterThan(0)
      together(screen.seen)
    })

    it('waits for the retry of a board that failed', async () => {
      await three()
      before.board = down
      await render()
      const screen = watch()
      await loadCameras()
      await show(0)
      await advance(5000)
      expect(drawn()).deep.equals(NEITHER)
      before = {}
      await advance(BOARD_POLL_MS)
      await measure()
      screen.stop()
      expect(drawn().board).equals(true)
      together(screen.seen)
    })

    for (const [why, arrange] of [
      [
        'the overlay is hidden',
        () => {
          overlay = { ...SHOWN_OVERLAY, show: false }
        }
      ],
      [
        'the board has no steps',
        () => {
          boardSteps = []
        }
      ]
    ] as const)
      it(`draws the line score at the top when ${why}`, async () => {
        await three()
        arrange()
        await render()
        await loadCameras()
        await show(0)
        expect(drawn().board).equals(false)
        expect(boxRect()![1]).equals('0px')
      })

    it('moves the line score in the commit that draws the board, each time the overlay is turned on', async () => {
      await three()
      overlay = { ...SHOWN_OVERLAY, show: false }
      await render()
      await loadCameras()
      await show(0)
      const above: Drawn = { board: false, line: boxRect() }
      expect(above.line![1]).equals('0px')
      for (let time = 0; time < 2; time++) {
        const reading = holding()
        before.board = reading.hold
        await placeOverlay(true)
        expect(drawn()).deep.equals(above)
        const screen = watch()
        await reading.land(0)
        // The board is there to be measured, and not seen.
        expect(
          document.querySelector('[data-testid="tv-scoreboard"]')
        ).not.equals(null)
        expect(drawn()).deep.equals(above)
        await measure()
        screen.stop()
        const both = drawn()
        expect(both.board).equals(true)
        expect(parseFloat(both.line![1])).greaterThan(0)
        for (const one of screen.seen)
          expect(one).deep.equals(one.board ? both : above)
        await placeOverlay(false)
        expect(drawn()).deep.equals(above)
      }
    })

    it('draws the line score of two cameras with the board, and keeps its place while the overlay goes and comes back', async () => {
      await three()
      count = 2
      const reading = holding()
      before.board = reading.hold
      await render()
      await loadCameras()
      await show(0)
      expect(drawn()).deep.equals(NEITHER)
      const opening = watch()
      await reading.land(0)
      expect(drawn()).deep.equals(NEITHER)
      await measure()
      opening.stop()
      const both = drawn()
      expect(both.board).equals(true)
      together(opening.seen)
      before = {}
      const toggled = watch()
      await placeOverlay(false)
      expect(drawn()).deep.equals({ board: false, line: both.line })
      await placeOverlay(true)
      await measure()
      toggled.stop()
      expect(drawn()).deep.equals(both)
      for (const one of toggled.seen) expect(one.line).deep.equals(both.line)
    })

    for (const angleCount of [2, 3])
      it(`draws the board of ${angleCount} cameras with a late line score, in one commit`, async () => {
        await three()
        count = angleCount
        statisticsNote = 'No player statistics'
        const reading = holding()
        before.line = reading.hold
        await render()
        const screen = watch()
        await loadCameras()
        await show(0)
        await measure()
        await advance(999, 999)
        expect(drawn()).deep.equals(NEITHER)
        await reading.land(0)
        // The line score is there to be laid out, and neither is seen.
        expect(lineBox()).not.equals(null)
        expect(drawn()).deep.equals(NEITHER)
        await placeLine()
        screen.stop()
        expect(drawn().board).equals(true)
        expect(drawn().line).not.equals(null)
        together(screen.seen)
        for (const one of screen.seen)
          expect(one.board).equals(one.line !== null)
      })

    for (const order of ['line', 'board'] as const)
      it(`mounts the line score unseen with the board, and shows both once each is laid out, the ${order} first`, async () => {
        await three()
        await render()
        const screen = watch()
        await loadCameras()
        await show(0)
        expect(lineBox()).not.equals(null)
        expect(drawn()).deep.equals(NEITHER)
        await (order === 'line' ? placeLine() : measureBoard())
        expect(drawn()).deep.equals(NEITHER)
        await (order === 'line' ? measureBoard() : placeLine())
        screen.stop()
        expect(drawn().board).equals(true)
        together(screen.seen)
        for (const one of screen.seen)
          expect(one.board).equals(one.line !== null)
      })

    it('draws the board alone after a second when the line score is slow, and the line score below it once it lands', async () => {
      await three()
      statisticsNote = 'No player statistics'
      const reading = holding()
      before.line = reading.hold
      await render()
      await loadCameras()
      await show(0)
      await measure()
      await advance(999, 999)
      expect(drawn()).deep.equals(NEITHER)
      await advance(1)
      expect(drawn()).deep.equals({ board: true, line: null })
      const screen = watch()
      await reading.land(0)
      screen.stop()
      expect(parseFloat(boxRect()![1])).greaterThan(0)
      together(screen.seen)
    })

    it('draws the board alone after a second when the line score failed, and never makes it wait again', async () => {
      await three()
      statisticsNote = 'No player statistics'
      before.line = down
      await render()
      await loadCameras()
      await show(0)
      await measure()
      expect(drawn()).deep.equals(NEITHER)
      await advance(1000)
      const alone: Drawn = { board: true, line: null }
      expect(drawn()).deep.equals(alone)
      await placeOverlay(false)
      expect(drawn()).deep.equals(NEITHER)
      await placeOverlay(true)
      await measure()
      expect(drawn()).deep.equals(alone)
      before = {}
      await advance(15_000)
      expect(drawn().board).equals(true)
      expect(parseFloat(boxRect()![1])).greaterThan(0)
    })

    it('draws a live reading at its own notice while the line score still fails', async () => {
      await three()
      statisticsNote = 'No player statistics'
      before.line = down
      await follow()
      await measure()
      expect(drawn()).deep.equals({ board: true, line: null })
      const hit = boardStep(BASE + 100_000)
      hit.state.exitReading = { mph: 87, startedAt: hit.at, receivedAt: hit.at }
      boardSteps = [...boardSteps, hit]
      await change()
      await advance(NOTICE_DEBOUNCE_MS, NOTICE_DEBOUNCE_MS)
      await show(100.25)
      expect(
        document.querySelector('[data-scoreboard="exitSpeed"]')?.textContent
      ).equals('Exit: 87 MPH')
      expect(drawn()).deep.equals({ board: true, line: null })
    })

    it('does not draw the player again for a line score laid out after the first board', async () => {
      await three()
      await render()
      await loadCameras()
      await show(0)
      await measure()
      const both = drawn()
      expect(both.board).equals(true)
      // The box score a game opens with takes the first Back.
      await press('Close panel')
      // Made full and small again, the line score is laid out anew.
      await press('Camera Angle 1')
      expect(drawn().line).equals(null)
      await press('Back to cameras')
      expect(lineBox()).not.equals(null)
      commits = 0
      await placeLine()
      expect(commits).equals(0)
      expect(drawn()).deep.equals(both)
    })

    it('measures the board again after a sponsor reel took its place, and shows it with the line score', async () => {
      await three()
      sponsorsAnswer = {
        ...NO_SPONSORS,
        // As large as the board's quarter of the screen.
        overlay: {
          ...NO_SPONSORS.overlay,
          reel: {
            ...NO_SPONSORS.overlay.reel,
            landscape3: { maxWidth: 0.5, maxHeight: 0.5 }
          }
        },
        reels: [
          {
            id: 'srp_tv',
            reelId: 'srl_tv',
            url: 'https://cdn.example.test/reel.mp4',
            width: 640,
            height: 360,
            startMs: BASE + 100_000,
            durationMs: 10_000
          }
        ]
      }
      const reel = (): Element | null =>
        document.querySelector('[data-testid="sponsor-reel"]')
      const showAt = async (seconds: number): Promise<void> => {
        await show(seconds)
        // The reel is looked for once a display frame.
        await act(async () => {
          await pause()
          await pause()
        })
      }
      await render()
      await loadCameras()
      await show(0)
      await measure()
      const both = drawn()
      expect(both.board).equals(true)
      await showAt(105)
      expect(reel()).not.equals(null)
      // It covers the line score's place too.
      expect(drawn()).deep.equals(NEITHER)
      const screen = watch()
      await showAt(120)
      expect(reel()).equals(null)
      expect(drawn()).deep.equals(NEITHER)
      await measureBoard()
      screen.stop()
      expect(drawn()).deep.equals(both)
      together(screen.seen)
    })

    it('does not make the board of four cameras wait for a line score it does not draw', async () => {
      await three()
      count = 4
      statisticsNote = 'No player statistics'
      before.line = down
      await render()
      await loadCameras()
      await show(0)
      await measure()
      expect(drawn()).deep.equals({ board: true, line: null })
    })

    for (const reload of ['opens', 'fails'] as const)
      it(`draws neither while Retry video reloads a recorded game, and the reload ${reload}`, async () => {
        await three()
        await render()
        await loadCameras()
        await show(0)
        await measure()
        const rect = boxRect()
        expect(drawn()).deep.equals({ board: true, line: rect })
        await failCameras()
        const game = holding()
        before.game =
          reload === 'opens'
            ? game.hold
            : async () => {
                await game.hold()
                throw new Error('Game unavailable')
              }
        const screen = watch()
        await press('Retry video')
        expect(drawn()).deep.equals(NEITHER)
        await game.land(0)
        await act(async () => {
          await pause()
        })
        // Before the players load, nothing of either was drawn in any commit.
        expect(screen.seen.length).greaterThan(0)
        for (const one of screen.seen) expect(one).deep.equals(NEITHER)
        expect(drawn()).deep.equals(NEITHER)
        if (reload === 'fails') {
          screen.stop()
          expect(document.body.textContent).contains('Game unavailable')
          return
        }
        expect(cameras()).length(3)
        await loadCameras()
        await show(0)
        await measure()
        screen.stop()
        expect(drawn()).deep.equals({ board: true, line: rect })
        together(screen.seen)
      })
  })

  /** Every two reads of one kind are at least a tick apart. */
  const spaced = (kind: Read): void => {
    const times = reads.filter(one => one.read === kind).map(one => one.at)
    times.slice(1).forEach((at, i) => {
      expect(at - times[i], kind).at.least(BOARD_POLL_MS)
    })
  }

  it('tries again ever less often while every try is accepted and then refused, and reads the statistics no faster (U19)', async () => {
    await follow()
    await drop(openSockets(), 1011)
    const waits: number[] = []
    for (let i = 0; i < 6; i++) {
      const from = clockNow
      while (openSockets().length === 0) await advance(1000)
      waits.push(clockNow - from)
      await connect()
      await drop(openSockets(), 1011)
    }
    expect(waits).deep.equals([3000, 6000, 12_000, 20_000, 20_000, 20_000])
    spaced('statistics')
    spaced('highlights')
    spaced('sponsors')
    const counts = drainGame()
    // Six tries and the eight polls in their 81 s.
    expect(counts.board).equals(14)
    expect(counts.line).equals(14)
    while (openSockets().length === 0) await advance(1000)
    await connect()
    await advance(BOARD_POLL_MS)
    drain()
    await advance(60_000)
    expect(drainGame()).deep.equals({})
  })

  it('brings two TVs back at moments of their own, about 3 s after a socket that had stayed open (U19)', async () => {
    await follow()
    await advance(BOARD_POLL_MS)
    // The board's and the sponsors' sockets draw as two TVs would.
    const draws = [0, 0.96]
    Math.random = () => draws.shift() ?? 0.5
    const made = sockets.sockets.length
    await drop(openSockets(), 1006)
    await advance(2200, 50)
    expect(sockets.sockets).length(made)
    await advance(50)
    expect(sockets.sockets).length(made + 1)
    await advance(1400, 50)
    expect(sockets.sockets).length(made + 1)
    await advance(50)
    expect(sockets.sockets).length(made + 2)
  })

  it('keeps sending over its sockets, so one that nobody closed is found out (U23)', async () => {
    await follow()
    const held = openSockets()
    await advance(60_000)
    for (const socket of held) expect(socket.sent).deep.equals([ALIVE, ALIVE])
    expect(drainGame()).deep.equals({})
  })

  it('bounds a radar pitch’s three notices to a statistics read a tick, the last after them all (U20)', async () => {
    await follow()
    await advance(8000)
    drain()
    // The speed, the play, and the zero 5 s later, around the tick at 15 s.
    await change()
    await advance(1000)
    await change()
    await advance(5000)
    await change()
    const last = clockNow
    await advance(2 * BOARD_POLL_MS)
    spaced('statistics')
    spaced('highlights')
    expect(
      reads.filter(one => one.read === 'statistics').at(-1)!.at
    ).greaterThan(last)
    expect(drainGame()).deep.equals({
      board: 3,
      line: 3,
      // The speed's and the play's together.
      sponsors: 2,
      statistics: 2,
      highlights: 2
    })
  })

  it('reads two TVs’ sponsors at moments of their own after a notice and a reopening (U22)', async () => {
    live = true
    await render()
    const asked: number[] = []
    const second = Object.assign(Object.create(client) as TeamStationClient, {
      gameSponsors: async () => {
        asked.push(clockNow)
        return NO_SPONSORS
      }
    })
    const host = document.createElement('div')
    document.body.append(host)
    secondRoot = createRoot(host)
    await act(async () => {
      secondRoot!.render(player({ game }, second))
      await pause()
    })
    await connect()
    await advance(BOARD_POLL_MS)
    const readAt = (): number[] => {
      const first = reads
        .filter(one => one.read === 'sponsors')
        .map(one => one.at)
      drain()
      return [...first, ...asked.splice(0)]
    }
    /** Each player draws the next of these when it hears the change. */
    const draw = (values: number[]): void => {
      Math.random = () => values.shift() ?? 0.5
    }
    readAt()
    draw([0.1, 0.9])
    let from = clockNow
    await change()
    await advance(5000, 50)
    expect(readAt().map(at => at - from)).deep.equals([550, 2950])
    draw([])
    await drop(openSockets(), 1006)
    await advance(4000)
    readAt()
    draw([0.1, 0.9])
    from = clockNow
    await connect()
    await advance(5000, 50)
    expect(readAt().map(at => at - from)).deep.equals([550, 2950])
  })

  it('reads two TVs’ statistics at moments of their own (U20)', async () => {
    live = true
    await render()
    const asked: number[] = []
    const second = Object.assign(Object.create(client) as TeamStationClient, {
      gameStatistics: async () => {
        asked.push(clockNow)
        return nativeStatistics(await client.game('game'), {
          plays: [],
          currentPlay: null,
          generation: 0
        })
      }
    })
    Math.random = () => 0.8
    const host = document.createElement('div')
    document.body.append(host)
    secondRoot = createRoot(host)
    await act(async () => {
      secondRoot!.render(player({ game }, second))
      await pause()
    })
    await connect()
    await advance(BOARD_POLL_MS)
    const readAt = (): { first: number[]; second: number[] } => {
      const first = reads
        .filter(one => one.read === 'statistics')
        .map(one => one.at)
      const result = { first, second: asked.splice(0) }
      drain()
      return result
    }
    readAt()
    await change()
    await advance(BOARD_POLL_MS)
    expect(readAt()).deep.equals({ first: [15_000], second: [18_000] })
    Math.random = () => 0.5
    await drop(openSockets(), 1006)
    await advance(3000)
    await connect()
    await advance(7000)
    expect(readAt()).deep.equals({ first: [25_000], second: [28_000] })
  })
})

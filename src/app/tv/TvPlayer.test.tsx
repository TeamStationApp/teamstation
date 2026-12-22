import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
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

import { asVideoGame, type TeamStationClient } from '../../common/api'
import {
  defaultSponsorSettings,
  type LogoPlacement
} from '../../common/nodeSettings'
import type { GameStatistics } from '../../common/gameStatistics'
import type { ReplayBoxScore } from '../../common/replay/replayBoxScore'
import type { GameSponsors } from '../../common/sponsors/types'
import { nativeStatistics } from '../../test/gameStatisticsFixture'
import { preferMotion, restoreMotion } from '../../test/motionPreference'
import { boardStep, SHOWN_OVERLAY } from '../../test/overlayFixtures'
import { replayContext, scored } from '../../test/replayGameFixture'
import { manualClock, windowSize } from '../../test/tessTestKit'
import {
  emitTvDirection,
  emitTvPan,
  panRequests
} from '../../test/tvRemoteRuntime'
import { logoRect } from '../player/sponsors/overlayRects'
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
let sponsorsAnswer: GameSponsors | null = null
let sponsorReads = 0
const client = {
  gameSponsors: async () => {
    sponsorReads++
    if (sponsorsAnswer == null) throw new Error('No sponsorship')
    return sponsorsAnswer
  },
  game: async () => {
    if (fail) throw new Error('Game unavailable')
    return {
      ...game,
      awayTeamId: replayContext().teams.away.id,
      homeTeamId: replayContext().teams.home.id,
      videos: [
        ...Array.from({ length: count }, (_, i) => ({
          id: String(i),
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
  scoreboardOverlay: async () => SHOWN_OVERLAY,
  wallTimeline: async () => timelineFor('2026-10-01T00:00:00Z'),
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
      data.line.teams = { away: 'Recorded Visitors', home: 'Recorded Hosts' }
      data.line.steps = [
        {
          at: 0,
          line: {
            away: { innings: [2], r: 2, h: null, e: null },
            home: { innings: [1], r: 1, h: null, e: null }
          }
        }
      ]
    }
    return data
  },
  lineScore: async () => {
    throw new Error('TV must use replay state')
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
  tvHighlights: async () => [
    {
      eventId: 'clip',
      title: 'Home run',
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
    }
  ],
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
async function render(): Promise<void> {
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
    root!.render(
      <TvPlayer
        client={client}
        request={{ game }}
        onClose={() => {
          closed = true
        }}
      />
    )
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
afterEach(async () => {
  await act(async () => {
    root?.unmount()
  })
  mediaPrototype.play = originalPlay
  mediaPrototype.pause = originalPause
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
  sponsorsAnswer = null
  sponsorReads = 0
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
  it('applies slow overlapping refreshes and never lets an older response replace newer highlights', async () => {
    live = true
    const originalInterval = globalThis.setInterval
    const originalHighlights = client.tvHighlights.bind(client)
    let poll: (() => void) | undefined
    globalThis.setInterval = ((callback: () => void, delay: number) => {
      if (delay === 10000) poll = callback
      return originalInterval(callback, delay)
    }) as typeof setInterval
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
      expect(poll).not.equals(undefined)
      await act(async () => {
        poll!()
        poll!()
        await pause()
      })
      const clips = await originalHighlights('0')
      await act(async () => {
        pendingRefreshes[0]([{ ...clips[0], title: 'First slow refresh' }])
        await pause()
      })
      expect(document.body.textContent).contains('First slow refresh')
      await act(async () => {
        pendingRefreshes[1]([{ ...clips[0], title: 'Second slow refresh' }])
        await pause()
        poll!()
        poll!()
        await pause()
      })
      await act(async () => {
        pendingRefreshes[3]([{ ...clips[0], title: 'Newest response' }])
        await pause()
        pendingRefreshes[2]([{ ...clips[0], title: 'Stale response' }])
        await pause()
      })
      expect(document.body.textContent).contains('Newest response')
      expect(document.body.textContent).not.contains('Stale response')
    } finally {
      globalThis.setInterval = originalInterval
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
    const stats = client.gameStatistics.bind(client)
    const base = Date.parse('2026-10-01T00:00:00Z')
    const hit = boardStep(base + 1000)
    hit.state.exitReading = { mph: 55, startedAt: hit.at, receivedAt: hit.at }
    client.gameStatistics = async id => {
      const data = await stats(id)
      data.board.steps = [boardStep(base), hit]
      return data
    }
    try {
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
    } finally {
      client.gameStatistics = stats
    }
  })

  for (const reduced of [false, true]) {
    it(`schedules TV layout transitions only when motion is allowed (reduce motion ${reduced})`, async () => {
      const tvFlag = Object.getOwnPropertyDescriptor(Platform, 'isTV')
      const preference =
        AccessibilityInfo.isReduceMotionEnabled.bind(AccessibilityInfo)
      const configure = LayoutAnimation.configureNext
      const stats = client.gameStatistics.bind(client)
      const animations: Array<Parameters<typeof configure>[0]> = []
      try {
        Object.defineProperty(Platform, 'isTV', {
          configurable: true,
          value: true
        })
        AccessibilityInfo.isReduceMotionEnabled = async () => reduced
        LayoutAnimation.configureNext = config => {
          animations.push(config)
        }
        client.gameStatistics = async id => {
          const data = await stats(id)
          data.board.steps = [boardStep(0)]
          return data
        }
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
        expect(animations).length(reduced ? 0 : 1)
        await press('Back to cameras')
        expect(animations).length(reduced ? 0 : 2)
        await press('Cameras')
        await press('Toggle Angle 0')
        expect(animations).length(reduced ? 0 : 3)
        expect(getComputedStyle(board()).width)
          .equals('960px')
          .and.not.equals(fourWidth)
        await press('Toggle Angle 0')
        expect(getComputedStyle(board()).width).equals(fourWidth)
        expect(animations).deep.equals(
          Array(reduced ? 0 : 4).fill(
            LayoutAnimation.create(240, 'easeInEaseOut', 'scaleXY')
          )
        )
      } finally {
        if (tvFlag !== undefined)
          Object.defineProperty(Platform, 'isTV', tvFlag)
        else Reflect.deleteProperty(Platform, 'isTV')
        AccessibilityInfo.isReduceMotionEnabled = preference
        LayoutAnimation.configureNext = configure
        client.gameStatistics = stats
      }
    })
  }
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
  // eslint-disable-next-line @typescript-eslint/unbound-method -- Kept to put back.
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
    await preferMotion(false)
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
    expect(Number(el('tv-stats-sides').style.opacity)).equals(1)
  })

  it('with Reduce Motion on, fades the tables out as they were, then in with his row', async function () {
    this.timeout(20000)
    await preferMotion(true)
    answer(data => [boxOf(data, [starter]), boxOf(data, [starter, reliever])])
    await render()
    await seek(1)
    await openStatistics()
    await seek(6)
    expect(pitcherRow('home', 'Rollie Fingers')).equals(undefined)
    await wait(60)
    expect(Number(el('tv-stats-sides').style.opacity)).lessThan(1)
    await faded()
    expect(pitcherRow('home', 'Rollie Fingers')).not.equals(undefined)
    expect(Number(el('tv-stats-sides').style.opacity)).equals(1)
  })

  it('fades the old innings out before a seventh’s come, and back as it is stepped back', async function () {
    this.timeout(20000)
    await preferMotion(false)
    answer(data => [boxOf(data, [starter], 6), boxOf(data, [starter], 7)])
    await render()
    await seek(1)
    await openStatistics()
    const seventh = (): HTMLElement | null =>
      document.querySelector('[data-testid="tv-score-column-7"]')
    const sides = el('tv-stats-sides')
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
    expect(el('tv-stats-sides')).equals(sides)
    expect(Number(sides.style.opacity)).equals(1)
  })

  it('fades “Loading statistics…” out before the figures come, and them out before a failed read’s message and Retry', async function () {
    this.timeout(20000)
    await preferMotion(false)
    live = true
    let arrive: () => void = () => undefined
    answer(data => [boxOf(data, [starter])])
    const answered = client.gameStatistics.bind(client)
    const held = new Promise<void>(resolve => {
      arrive = resolve
    })
    client.gameStatistics = async (id: string) => {
      await held
      return await answered(id)
    }
    const clock = manualClock(5000, { intervals: true })
    try {
      await render()
      await seek(1)
      await openStatistics()
      const content = (): string => el('tv-stats-content').textContent ?? ''
      const figures = (): HTMLElement | null =>
        document.querySelector('[data-testid="tv-stats-home"]')
      const retry = (): HTMLElement | null =>
        document.querySelector('[aria-label="Retry statistics"]')
      expect(content()).equals('Loading statistics…')
      await act(async () => {
        arrive()
        await pause()
      })
      // Still the words, in the render that brings the figures.
      expect(content()).equals('Loading statistics…')
      expect(figures()).equals(null)
      await faded()
      expect(content()).not.includes('Loading statistics…')
      expect(figures()).not.equals(null)
      expect(Number(el('tv-stats-content').style.opacity)).equals(1)
      // The next read fails.
      client.gameStatistics = async () => {
        throw new Error('Unreachable')
      }
      await clock.advance(10_000)
      await act(async () => {
        await pause()
      })
      expect(figures()).not.equals(null)
      expect(retry()).equals(null)
      await faded()
      expect(figures()).equals(null)
      expect(content()).includes('Statistics could not load.')
      expect(retry()).not.equals(null)
      // Read again, the message and its button go the same way.
      client.gameStatistics = answered
      await press('Retry statistics')
      expect(retry()).not.equals(null)
      expect(figures()).equals(null)
      await faded()
      expect(retry()).equals(null)
      expect(figures()).not.equals(null)
      expect(Number(el('tv-stats-content').style.opacity)).equals(1)
    } finally {
      clock.restore()
    }
  })

  it('changes at once what the closed panel holds', async function () {
    this.timeout(20000)
    await preferMotion(false)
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

  it('reads it again with the live statistics refresh', async function () {
    this.timeout(30000)
    viewport = await windowSize(1920, 1080)
    live = true
    sponsorsAnswer = { ...sponsored, logo: null }
    await render()
    expect(logos()).deep.equals([])
    expect(sponsorReads).equals(1)
    sponsorsAnswer = sponsored
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 10_200))
    })
    await act(async () => {
      await pause()
    })
    expect(sponsorReads).equals(2)
    expect(logos()).length(4)
  })

  it('draws none when the game has no sponsorship to read', async () => {
    viewport = await windowSize(1920, 1080)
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

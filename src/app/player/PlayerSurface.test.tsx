import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { GestureHandlerRootView } from 'react-native-gesture-handler'

import {
  asGameDetail,
  asHighlightsResponse,
  asVideoSummary,
  TeamStationClient
} from '../../common/api'
import {
  defaultScoreboardSettings,
  defaultSponsorSettings
} from '../../common/nodeSettings'
import type { GameSponsors } from '../../common/sponsors/types'
import {
  expectFadeToward,
  opacityByFrame,
  opacityOf,
  opacityUntil,
  watchArrival
} from '../../test/fadeSamples'
import { type FrameClock, installFrameClock } from '../../test/frameClock'
import { normalMotion } from '../../test/normalMotion'
import {
  boardStep,
  layOutBoards,
  OVERLAY_T0,
  overlayServer,
  settle,
  wallTimelineOf
} from '../../test/overlayFixtures'
import { LivePill } from '../components/LivePill'
import { SceneShownProvider } from '../components/sceneShown'
import { lstrings } from '../locales/strings'
import { GameScreen } from '../screens/GameScreen'
import { ThemeProvider } from '../theme/ThemeContext'
import {
  forgetGameClocks,
  type GameClock,
  type GameClockAngle
} from './gameClock'
import { type CardHandle, PARK_TICK_MS, PlayerSurface } from './PlayerSurface'
import { WALL_POLL_MS } from './scoreboardOverlay/useWallTimeline'
import { boardPlaceSpace, logoRect, reelRect } from './sponsors/overlayRects'
import type { VideoHandle } from './videoHandle'
import { fromAnchors, fromMedia, type WallMapping } from './wallMapping'

// The game-clock store keeps a game's clock after its last subscriber
// leaves: one test's is not the next one's.
afterEach(function () {
  forgetGameClocks()
})

let root: Root | undefined

const gameFixture = asGameDetail({
  nonMemberView: false,
  id: 'g1',
  awayTeamId: 'away',
  homeTeamId: 'home',
  awayTeamName: 'Owls',
  homeTeamName: 'Hawks',
  divisionId: null,
  startAt: null,
  venue: null,
  status: 'final',
  homeScore: 5,
  awayScore: 3,
  ingestStatus: 'pending',
  ingestMessage: null,
  canScore: false,
  videos: []
})

/**
 * Unmounted inside each suite, before the shared setup empties the body: the
 * grid is portalled into the body, and React must take it out itself.
 */
async function unmount(): Promise<void> {
  await act(async () => {
    root?.unmount()
  })
  root = undefined
}

async function render(element: React.ReactElement): Promise<void> {
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(
      <ThemeProvider>
        <GestureHandlerRootView>{element}</GestureHandlerRootView>
      </ThemeProvider>
    )
  })
}

const overlay = (): HTMLElement | null =>
  document.querySelector('[data-testid="scoreboard-overlay"]')

/** A player that plays and pauses when told, and remembers being told. */
function fakeVideo(): VideoHandle & {
  calls: string[]
  emit: (name: string) => void
} {
  const calls: string[] = []
  const listeners = new Map<string, Set<() => void>>()
  const video = {
    calls,
    emit(name: string) {
      for (const listener of listeners.get(name) ?? []) listener()
    },
    currentTime: 2,
    duration: 600,
    paused: true,
    playbackRate: 1,
    muted: true,
    volume: 1,
    async play() {
      calls.push('play')
      video.paused = false
      video.emit('play')
    },
    pause() {
      calls.push('pause')
      video.paused = true
      video.emit('pause')
    },
    addEventListener(name: string, listener: () => void) {
      listeners.set(name, (listeners.get(name) ?? new Set()).add(listener))
    },
    removeEventListener(name: string, listener: () => void) {
      listeners.get(name)?.delete(listener)
    }
  }
  return video as unknown as VideoHandle & {
    calls: string[]
    emit: (name: string) => void
  }
}

describe('the board over the single player (C2)', function () {
  afterEach(unmount)

  it('is drawn over the picture at single, with a reveal before opening the player (U11)', async function () {
    const server = overlayServer()
    server.timelines.set('v1', wallTimelineOf([[0, OVERLAY_T0]]))
    server.steps.set('g1', [boardStep(OVERLAY_T0 + 1000, 1)])
    const client = new TeamStationClient({
      baseUrl: '/api/v1',
      fetch: server.fetch
    })
    const video = fakeVideo()
    const ref = { current: video as VideoHandle }
    let opened = 0
    await render(
      <PlayerSurface
        videoRef={ref}
        width={640}
        height={360}
        scoreboard={{
          client,
          gameId: 'g1',
          videoId: 'v1',
          live: false,
          durationSec: 600,
          picture: { x: 0, y: 0, w: 640, h: 360 }
        }}
        onOpen={() => {
          opened += 1
        }}
      >
        <div data-testid="picture" />
      </PlayerSurface>
    )
    await settle()
    await layOutBoards(607, 247)

    const board = overlay()!
    expect(board).not.equals(null)
    expect(board.getAttribute('data-at')).equals(String(OVERLAY_T0 + 1000))
    // Inside the surface, after the picture: drawn over it, at `single`.
    const picture = document.querySelector('[data-testid="picture"]')!
    const surface = picture.parentElement!
    const order = [...surface.children]
    expect(order.indexOf(board)).greaterThan(order.indexOf(picture))
    expect(board.style.top).equals(`${0.01 * 360}px`)
    expect(board.style.height).equals(`${0.15 * 360}px`)
    // The sound icon sits in the very top-left corner, level with full
    // screen top right, over the board while the controls show.
    const sound = document.querySelector<HTMLElement>(
      '[data-testid="zoneIcon-volume_off"]'
    )!
    const fullScreen = document.querySelector<HTMLElement>(
      '[data-testid="zoneIcon-fullscreen"]'
    )!
    expect(sound.style.top).equals(fullScreen.style.top)
    expect(Number.parseFloat(sound.style.left)).equals(
      640 -
        Number.parseFloat(fullScreen.style.left) -
        Number.parseFloat(fullScreen.style.width)
    )
    expect(Number.parseFloat(sound.style.top)).lessThan(
      Number.parseFloat(board.style.top) + Number.parseFloat(board.style.height)
    )
    expect(getComputedStyle(board).pointerEvents).equals('none')

    // The top-right square opens the player.
    const open = document.querySelector<HTMLElement>(
      '[data-testid="gameVideoOpen"]'
    )!
    expect(open.getAttribute('aria-label')).equals(lstrings.game_video_open)
    expect(order.indexOf(open)).greaterThan(order.indexOf(board))
    expect(order.at(-1)).equals(open)
    await act(async () => {
      open.click()
    })
    expect(opened).equals(0)
    await act(async () => {
      open.click()
    })
    expect(opened).equals(1)
    expect(open.style.left).equals(`${640 * 0.75}px`)
    expect(open.style.width).equals(`${640 / 4}px`)
    // No keys: the picture was not touched.
    await act(async () => {
      document.body.dispatchEvent(
        new window.KeyboardEvent('keydown', {
          key: 'ArrowRight',
          bubbles: true
        })
      )
      document.body.dispatchEvent(
        new window.KeyboardEvent('keydown', { key: 'k', bubbles: true })
      )
    })
    expect(video.calls).deep.equals([])
    expect(video.currentTime).equals(2)
  })

  it('has nothing to press without somewhere to open', async function () {
    await render(
      <PlayerSurface
        videoRef={{ current: fakeVideo() }}
        width={640}
        height={360}
      >
        <div />
      </PlayerSurface>
    )
    expect(document.querySelector('[data-testid="gameVideoOpen"]')).equals(null)
    // Nor a full-screen icon for a square that opens nothing.
    expect(
      document.querySelector('[data-testid="zoneIcon-fullscreen"]')
    ).equals(null)
  })

  it('has no controls while there is no video to play', async function () {
    const video = fakeVideo()
    await render(
      <PlayerSurface
        videoRef={{ current: video }}
        player={video}
        width={640}
        height={360}
        playable={false}
      >
        <div />
      </PlayerSurface>
    )
    expect(document.querySelector('[data-testid="gameVideoZones"]')).equals(
      null
    )
    const icon = document.querySelector<HTMLElement>(
      '[data-testid="zoneIcon-replay_10"]'
    )!
    expect(icon.parentElement!.style.opacity).equals('0')
    const line = document.querySelector<HTMLElement>(
      '[data-testid="gameVideoScrubLine"]'
    )!
    expect(line.style.opacity).equals('0')
  })

  it('draws no board, and asks for none, while the grid has the screen', async function () {
    const server = overlayServer()
    server.timelines.set('v1', wallTimelineOf([[0, OVERLAY_T0]]))
    server.steps.set('g1', [boardStep(OVERLAY_T0 + 1000, 1)])
    const client = new TeamStationClient({
      baseUrl: '/api/v1',
      fetch: server.fetch
    })
    await render(
      <PlayerSurface
        videoRef={{ current: fakeVideo() }}
        width={640}
        height={360}
        active={false}
        scoreboard={{
          client,
          gameId: 'g1',
          videoId: 'v1',
          live: false,
          durationSec: 600,
          picture: { x: 0, y: 0, w: 640, h: 360 }
        }}
      >
        <div />
      </PlayerSurface>
    )
    await settle()
    expect(document.querySelector('[data-scoreboard="board"]')).equals(null)
    expect(server.asked).deep.equals([])
  })

  it('draws no board without one to draw', async function () {
    const video = fakeVideo()
    await render(
      <PlayerSurface videoRef={{ current: video }} width={640} height={360}>
        <div />
      </PlayerSurface>
    )
    await settle()
    expect(document.querySelector('[data-scoreboard="board"]')).equals(null)
  })
})

describe("the event card's press grid (U14)", function () {
  afterEach(unmount)
  const W = 400
  const H = 200

  async function card(
    live = false,
    seekWaits = false
  ): Promise<{
    video: ReturnType<typeof fakeVideo>
    muted: boolean[]
    opened: () => number
    press: (x: number, y: number, holdMs?: number) => Promise<void>
    drag: (y: number, from: number, to: number) => Promise<void>
    shown: () => { icons: boolean; line: boolean }
    rerender: (muted: boolean) => Promise<void>
  }> {
    const video = fakeVideo()
    const ref = { current: video as VideoHandle }
    const muted: boolean[] = []
    let opened = 0
    const view = (mute: boolean): React.ReactElement => (
      <PlayerSurface
        videoRef={ref}
        player={video}
        live={live}
        seekWaits={seekWaits}
        width={W}
        height={H}
        muted={mute}
        onMutedChange={next => muted.push(next)}
        onOpen={() => {
          opened += 1
        }}
      >
        <div />
      </PlayerSurface>
    )
    await render(view(true))
    const layer = document.querySelector('[data-testid="gameVideoZones"]')!
    const mouse = async (type: string, x: number, y: number): Promise<void> => {
      await act(async () => {
        layer.dispatchEvent(
          new window.MouseEvent(type, {
            bubbles: true,
            clientX: x,
            clientY: y,
            button: 0,
            buttons: type === 'mouseup' ? 0 : 1
          })
        )
      })
    }
    const wait = async (ms: number): Promise<void> => {
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, ms))
      })
    }
    return {
      video,
      muted,
      opened: () => opened,
      press: async (x, y, holdMs = 0) => {
        await mouse('mousedown', x, y)
        if (holdMs > 0) await wait(holdMs)
        await mouse('mouseup', x, y)
      },
      drag: async (y, from, to) => {
        await mouse('mousedown', from, y)
        for (const step of [1, 2, 3, 4])
          await mouse('mousemove', from + ((to - from) * step) / 4, y)
        await mouse('mouseup', to, y)
      },
      shown: () => {
        const icon = document.querySelector(
          '[data-testid="zoneIcon-replay_10"]'
        )
        const line = document.querySelector<HTMLElement>(
          '[data-testid="gameVideoScrubLine"]'
        )!
        return {
          icons: icon?.parentElement?.style.opacity === '1',
          line: line.style.opacity === '1'
        }
      },
      rerender: async (mute: boolean) => {
        await act(async () => {
          root!.render(
            <ThemeProvider>
              <GestureHandlerRootView>{view(mute)}</GestureHandlerRootView>
            </ThemeProvider>
          )
        })
      }
    }
  }

  it('reveals a hidden scrub tap without seeking, then seeks on the visible tap', async function () {
    const c = await card()
    await c.press(W * 0.75, H * 0.9)
    expect(c.video.currentTime).equals(2)
    expect(c.shown()).deep.equals({ icons: true, line: true })
    await c.press(W * 0.75, H * 0.9)
    expect(c.video.currentTime).equals(450)
  })

  it('consumes the entire hidden scrub drag and permits the next drag', async function () {
    const c = await card()
    await c.drag(H * 0.9, W * 0.25, W * 0.75)
    expect(c.video.currentTime).equals(2)
    expect(c.video.calls).deep.equals([])
    await c.drag(H * 0.9, W * 0.25, W * 0.75)
    expect(c.video.currentTime).equals(450)
  })

  it('requires the separate fullscreen button to be visible before activation', async function () {
    const c = await card()
    const open = document.querySelector<HTMLElement>(
      '[data-testid="gameVideoOpen"]'
    )!
    const tap = async (): Promise<void> => {
      for (const type of ['mousedown', 'mouseup']) {
        await act(async () => {
          open.dispatchEvent(
            new window.MouseEvent(type, {
              bubbles: true,
              button: 0,
              buttons: type === 'mousedown' ? 1 : 0
            })
          )
        })
      }
      await act(async () => {
        open.dispatchEvent(
          new window.MouseEvent('click', { bubbles: true, detail: 1 })
        )
      })
    }
    await tap()
    expect(c.opened()).equals(0)
    expect(c.shown()).deep.equals({ icons: true, line: true })
    await tap()
    expect(c.opened()).equals(1)
  })

  it('keeps hidden fullscreen reachable for accessible reveal and activation', async function () {
    const c = await card()
    const open = document.querySelector<HTMLElement>(
      '[data-testid="gameVideoOpen"]'
    )!
    expect(c.shown()).deep.equals({ icons: false, line: false })
    expect(open.tabIndex).equals(0)
    expect(open.getAttribute('aria-hidden')).not.equals('true')
    await act(async () => {
      open.focus()
    })
    await act(async () => {
      open.click()
    })
    expect(c.opened()).equals(0)
    expect(c.shown()).deep.equals({ icons: true, line: true })
    await act(async () => {
      open.click()
    })
    expect(c.opened()).equals(1)
  })

  it('does not turn a hidden pointer press into an open when it also focuses the button', async function () {
    const c = await card()
    const open = document.querySelector<HTMLElement>(
      '[data-testid="gameVideoOpen"]'
    )!
    await act(async () => {
      open.dispatchEvent(
        new window.MouseEvent('mousedown', {
          bubbles: true,
          button: 0,
          buttons: 1
        })
      )
      open.focus()
    })
    await act(async () => {
      open.dispatchEvent(
        new window.MouseEvent('mouseup', { bubbles: true, button: 0 })
      )
      open.dispatchEvent(
        new window.MouseEvent('click', { bubbles: true, detail: 1 })
      )
    })
    expect(c.opened()).equals(0)
    expect(c.shown()).deep.equals({ icons: true, line: true })
  })

  for (const visibleAtStart of [false, true])
    it(`uses current visibility for a virtual click after a canceled ${visibleAtStart ? 'visible' : 'hidden'} fullscreen press`, async function () {
      this.timeout(5000)
      const c = await card()
      const open = document.querySelector<HTMLElement>(
        '[data-testid="gameVideoOpen"]'
      )!
      if (visibleAtStart) {
        await act(async () => {
          open.click()
        })
      }
      await act(async () => {
        open.dispatchEvent(
          new window.MouseEvent('mousedown', {
            bubbles: true,
            button: 0,
            buttons: 1
          })
        )
      })
      await act(async () => {
        document.body.dispatchEvent(
          new window.MouseEvent('mouseup', { bubbles: true, button: 0 })
        )
      })
      if (visibleAtStart) {
        await act(async () => {
          await new Promise(resolve => setTimeout(resolve, 2100))
        })
        expect(c.shown().icons).equals(false)
      }
      await act(async () => {
        open.click()
      })
      expect(c.opened()).equals(visibleAtStart ? 0 : 1)
      expect(c.shown()).deep.equals({ icons: true, line: true })
    })

  it('consumes a hidden fullscreen pointer hold after its revealed controls expire', async function () {
    this.timeout(5000)
    const c = await card()
    const open = document.querySelector<HTMLElement>(
      '[data-testid="gameVideoOpen"]'
    )!
    await act(async () => {
      open.dispatchEvent(
        new window.MouseEvent('mousedown', {
          bubbles: true,
          button: 0,
          buttons: 1
        })
      )
    })
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 2100))
    })
    expect(c.shown().icons).equals(false)
    await act(async () => {
      open.dispatchEvent(
        new window.MouseEvent('mouseup', { bubbles: true, button: 0 })
      )
      open.dispatchEvent(
        new window.MouseEvent('click', { bubbles: true, detail: 1 })
      )
    })
    expect(c.opened()).equals(0)
    expect(c.shown()).deep.equals({ icons: true, line: true })
  })

  it('clears keyboard permission when focus leaves before activation', async function () {
    this.timeout(5000)
    const c = await card()
    const open = document.querySelector<HTMLElement>(
      '[data-testid="gameVideoOpen"]'
    )!
    await act(async () => {
      open.click()
      open.focus()
    })
    await act(async () => {
      open.dispatchEvent(
        new window.KeyboardEvent('keydown', { bubbles: true, key: 'Enter' })
      )
    })
    await act(async () => {
      open.blur()
    })
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 2100))
    })
    expect(c.shown().icons).equals(false)
    await act(async () => {
      open.click()
    })
    expect(c.opened()).equals(0)
    expect(c.shown()).deep.equals({ icons: true, line: true })
  })

  it('opens unavailable video on the first activation when there are no controls to reveal', async function () {
    let opened = 0
    await render(
      <PlayerSurface
        videoRef={{ current: null }}
        width={W}
        height={H}
        playable={false}
        onOpen={() => {
          opened += 1
        }}
      >
        <div />
      </PlayerSurface>
    )
    const open = document.querySelector<HTMLElement>(
      '[data-testid="gameVideoOpen"]'
    )!
    expect(open.tabIndex).equals(0)
    expect(open.getAttribute('aria-hidden')).not.equals('true')
    await act(async () => {
      open.click()
    })
    expect(opened).equals(1)
  })

  it('jumps live video to its fresh seekable end only when visible', async function () {
    const c = await card(true)
    let end: number | null = 500
    Object.defineProperty(c.video, 'seekableEnd', { get: () => end })
    const jump = document.querySelector<HTMLElement>(
      '[data-testid="jumpToPresent"]'
    )!
    await act(async () => {
      jump.click()
    })
    expect(c.video.currentTime).equals(2)
    await c.press(W * 0.5, 10)
    end = 550
    await act(async () => {
      jump.dispatchEvent(
        new window.MouseEvent('mousedown', {
          bubbles: true,
          button: 0,
          buttons: 1
        })
      )
    })
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 2100))
    })
    expect(c.shown()).deep.equals({ icons: true, line: true })
    expect(c.video.currentTime).equals(2)
    await act(async () => {
      jump.dispatchEvent(
        new window.MouseEvent('mouseup', {
          bubbles: true,
          button: 0,
          buttons: 0
        })
      )
      jump.click()
    })
    expect(c.video.currentTime).equals(550)
    end = 540
    await act(async () => {
      jump.click()
    })
    expect(c.video.currentTime).equals(550)
    for (const missing of [null, NaN, 0, Infinity]) {
      end = missing
      await act(async () => {
        jump.click()
      })
      expect(c.video.currentTime).equals(550)
    }
  })

  it('takes no slow motion or jump to present until the picture is in, and opens all the same', async function () {
    const c = await card(true, true)
    Object.defineProperty(c.video, 'seekableEnd', { get: () => 500 })
    await c.press(W * 0.5, 10)
    await c.press(W - 5, H * 0.5, 700)
    // Slow motion would have played it.
    expect(c.video.calls).deep.equals([])
    const line = document.querySelector('[data-testid="gameVideoScrubLine"]')!
    const before = line.textContent
    await act(async () => {
      document
        .querySelector<HTMLElement>('[data-testid="jumpToPresent"]')!
        .click()
    })
    expect(c.video.currentTime).equals(2)
    expect(line.textContent).equals(before)
    await act(async () => {
      document
        .querySelector<HTMLElement>('[data-testid="gameVideoOpen"]')!
        .click()
    })
    expect(c.opened()).equals(1)
  })

  it('omits jump to present on recorded video', async function () {
    await card()
    expect(document.querySelector('[data-testid="jumpToPresent"]')).equals(null)
  })

  it('runs each square, away from its icon, and shows the controls above the scrub line together', async function () {
    const c = await card()
    expect(c.shown()).deep.equals({ icons: false, line: false })
    // Top left: the sound. Near the square's corner, not its icon.
    await c.press(5, 5)
    expect(c.muted).deep.equals([])
    await c.press(5, 5)
    expect(c.muted).deep.equals([false])
    expect(c.shown()).deep.equals({ icons: true, line: true })
    // The two top-centre squares bring the controls up and do nothing else.
    await c.press(W * 0.3, 10)
    await c.press(W * 0.7, 40)
    expect(c.video.calls).deep.equals([])
    // The four in the middle play and pause.
    await c.press(W * 0.3, H * 0.3)
    expect(c.video.calls).deep.equals(['play'])
    await c.press(W * 0.7, H * 0.7)
    expect(c.video.calls).deep.equals(['play', 'pause'])
    // Down the sides, two rows each: ten seconds back and on.
    c.video.currentTime = 100
    await c.press(5, H * 0.3)
    expect(c.video.currentTime).equals(90)
    await c.press(5, H * 0.7)
    expect(c.video.currentTime).equals(80)
    await c.press(W - 5, H * 0.3)
    expect(c.video.currentTime).equals(90)
    await c.press(W - 5, H * 0.7)
    expect(c.video.currentTime).equals(100)
    expect(c.shown()).deep.equals({ icons: true, line: true })
  })

  it('shows the sound as it is, and hides the controls two seconds after the press', async function () {
    const c = await card()
    expect(
      document.querySelector('[data-testid="zoneIcon-volume_off"]')
    ).not.equals(null)
    await c.rerender(false)
    expect(
      document.querySelector('[data-testid="zoneIcon-volume_up"]')
    ).not.equals(null)
    await c.press(W * 0.5, 10)
    expect(c.shown().icons).equals(true)
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 2100))
    })
    expect(c.shown().icons).equals(false)
  })

  it('seeks on the bottom row without pausing, with the scrub line and controls showing', async function () {
    const c = await card()
    await c.press(W * 0.5, H * 0.5)
    expect(c.video.paused).equals(false)
    await c.press(W * 0.75, H * 0.9)
    expect(c.video.currentTime).equals(450)
    expect(c.video.paused).equals(false)
    expect(c.shown()).deep.equals({ icons: true, line: true })
    // A drag along it follows the finger, all controls showing.
    await c.drag(H * 0.95, W * 0.5, W * 0.25)
    expect(c.video.currentTime).equals(150)
    expect(c.shown()).deep.equals({ icons: true, line: true })
    expect(c.video.paused).equals(false)
  })

  it('shows both groups under a mouse, but not under one dragging with its button down', async function () {
    const c = await card()
    const layer = document.querySelector('[data-testid="gameVideoZones"]')!
    const hover = async (x: number, y: number, buttons = 0): Promise<void> => {
      const event = new window.MouseEvent('pointermove', {
        buttons,
        bubbles: true
      })
      Object.defineProperty(event, 'pointerType', { value: 'mouse' })
      Object.defineProperty(event, 'offsetX', { value: x })
      Object.defineProperty(event, 'offsetY', { value: y })
      await act(async () => {
        layer.dispatchEvent(event)
      })
    }
    await hover(W * 0.5, H * 0.5)
    expect(c.shown()).deep.equals({ icons: true, line: true })
    await hover(W * 0.5, H * 0.9, 1)
    expect(c.shown()).deep.equals({ icons: true, line: true })
    await hover(W * 0.5, H * 0.9)
    expect(c.shown()).deep.equals({ icons: true, line: true })
  })

  it('shows where the video is on the scrub line’s left and its length on the right, as full screen does', async function () {
    const c = await card()
    const line = document.querySelector<HTMLElement>(
      '[data-testid="gameVideoScrubLine"]'
    )!
    const times = (): string[] =>
      [...line.querySelectorAll<HTMLElement>('div')]
        .filter(node => node.childElementCount === 0)
        .map(node => node.textContent ?? '')
        .filter(text => text !== '')
    expect(times()).deep.equals(['0:02', '10:00'])
    await c.press(W * 0.5, 10)
    await c.press(W * 0.75, H * 0.9)
    await act(async () => {
      c.video.emit('timeupdate')
    })
    expect(times()).deep.equals(['7:30', '10:00'])
    expect(c.shown().line).equals(true)
  })

  it('seeks to where the finger is on the drawn track, once the track is laid out', async function () {
    const c = await card()
    const line = document.querySelector<HTMLElement>(
      '[data-testid="gameVideoScrubLine"]'
    )!
    // The bar's middle child is the track: between the two clocks.
    const track = line.children[1] as HTMLElement & {
      __reactLayoutHandler?: (event: unknown) => void
    }
    await act(async () => {
      track.__reactLayoutHandler?.({
        nativeEvent: { layout: { x: 60, y: 0, width: 200, height: 24 } }
      })
    })
    await c.press(W * 0.5, 10)
    // A quarter and three quarters of the way along the track, not the card.
    await c.press(60 + 50, H * 0.9)
    expect(c.video.currentTime).equals(150)
    await c.press(60 + 150, H * 0.9)
    expect(c.video.currentTime).equals(450)
    // Over the left clock, before the track starts: its start.
    await c.press(20, H * 0.9)
    expect(c.video.currentTime).equals(0)
  })

  it('follows the finger along the bar while it drags, before the player has got there', async function () {
    const c = await card()
    await c.press(W * 0.5, 10)
    const layer = document.querySelector('[data-testid="gameVideoZones"]')!
    const mouse = async (type: string, x: number): Promise<void> => {
      await act(async () => {
        layer.dispatchEvent(
          new window.MouseEvent(type, {
            bubbles: true,
            clientX: x,
            clientY: H * 0.9,
            button: 0,
            buttons: type === 'mouseup' ? 0 : 1
          })
        )
      })
    }
    const left = (): string =>
      [
        ...document
          .querySelector('[data-testid="gameVideoScrubLine"]')!
          .querySelectorAll<HTMLElement>('div')
      ].find(node => node.childElementCount === 0 && node.textContent !== '')!
        .textContent ?? ''
    await mouse('mousedown', W * 0.5)
    await mouse('mousemove', W * 0.5 + 20)
    await mouse('mousemove', W * 0.25)
    // The finger is a quarter of the way along: 2:30 of 10:00, held down.
    expect(left()).equals('2:30')
    await mouse('mousemove', W * 0.75)
    expect(left()).equals('7:30')
    await mouse('mouseup', W * 0.75)
    expect(left()).equals('7:30')
  })

  it('clears its times when its player goes or changes', async function () {
    const video = fakeVideo()
    const view = (player: VideoHandle | null): React.ReactElement => (
      <ThemeProvider>
        <GestureHandlerRootView>
          <PlayerSurface
            videoRef={{ current: player }}
            player={player}
            width={W}
            height={H}
          >
            <div />
          </PlayerSurface>
        </GestureHandlerRootView>
      </ThemeProvider>
    )
    await render(
      <PlayerSurface
        videoRef={{ current: video }}
        player={video}
        width={W}
        height={H}
      >
        <div />
      </PlayerSurface>
    )
    const times = (): string[] =>
      [
        ...document
          .querySelector('[data-testid="gameVideoScrubLine"]')!
          .querySelectorAll<HTMLElement>('div')
      ]
        .filter(node => node.childElementCount === 0)
        .map(node => node.textContent ?? '')
        .filter(text => text !== '')
    const layerPress = (x: number): void => {
      const layer = document.querySelector('[data-testid="gameVideoZones"]')!
      for (const type of ['mousedown', 'mouseup'])
        layer.dispatchEvent(
          new window.MouseEvent(type, {
            bubbles: true,
            clientX: x,
            clientY: H * 0.9,
            button: 0,
            buttons: type === 'mouseup' ? 0 : 1
          })
        )
    }
    expect(times()).deep.equals(['0:02', '10:00'])
    // A seek on its way when the player changes: the new one's time, not it.
    await act(async () => {
      layerPress(W * 0.75)
    })
    await act(async () => {
      layerPress(W * 0.75)
    })
    expect(times()).deep.equals(['7:30', '10:00'])
    const next = fakeVideo()
    await act(async () => {
      root!.render(view(next))
    })
    expect(times()).deep.equals(['0:02', '10:00'])
    await act(async () => {
      root!.render(view(null))
    })
    expect(times()).deep.equals(['0:00', '0:00'])
  })

  it('keeps the slow motion badge clear of the full-screen icon while it is held', async function () {
    this.timeout(5000)
    const c = await card()
    await c.press(W * 0.5, 10)
    const layer = document.querySelector('[data-testid="gameVideoZones"]')!
    await act(async () => {
      layer.dispatchEvent(
        new window.MouseEvent('mousedown', {
          bubbles: true,
          clientX: W - 5,
          clientY: H * 0.5,
          button: 0,
          buttons: 1
        })
      )
    })
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 600))
    })
    const badge = [...document.querySelectorAll<HTMLElement>('div')].find(
      node =>
        node.childElementCount === 0 &&
        node.textContent === lstrings.player_slow_mo
    )!.parentElement!
    const icon = document.querySelector<HTMLElement>(
      '[data-testid="zoneIcon-fullscreen"]'
    )!
    expect(icon.parentElement!.style.opacity).equals('1')
    // The badge's right edge is left of the icon's left edge.
    expect(W - Number.parseFloat(badge.style.right)).lessThanOrEqual(
      Number.parseFloat(icon.style.left)
    )
    await act(async () => {
      layer.dispatchEvent(
        new window.MouseEvent('mouseup', {
          bubbles: true,
          clientX: W - 5,
          clientY: H * 0.5,
          button: 0,
          buttons: 0
        })
      )
    })
  })

  it('plays slow for as long as fast forward is held, and opens full screen from the top right', async function () {
    this.timeout(5000)
    const c = await card()
    await c.press(W - 5, H * 0.5, 700)
    // Put back as it was found once the finger lifts.
    expect(c.video.playbackRate).equals(1)
    expect(c.video.calls).includes('play')
    expect(c.video.currentTime).equals(2)
    const open = document.querySelector<HTMLElement>(
      '[data-testid="gameVideoOpen"]'
    )!
    await act(async () => {
      open.click()
    })
    expect(c.opened()).equals(1)
  })
})

describe('the game page’s player', function () {
  afterEach(unmount)

  function video(id: string): ReturnType<typeof asVideoSummary> {
    return asVideoSummary({
      id,
      title: `Game — ${id}`,
      numCameras: 1,
      kind: 'primary',
      status: 'ready',
      storage: 'local',
      startAt: new Date(OVERLAY_T0).toISOString(),
      durationSec: 300,
      width: 1920,
      height: 1080,
      codecs: null
    })
  }

  async function page(
    videos: Array<ReturnType<typeof asVideoSummary>>,
    angles?: string[],
    signedIn = true
  ): Promise<ReturnType<typeof overlayServer>> {
    const server = overlayServer()
    for (const one of videos)
      server.timelines.set(one.id, wallTimelineOf([[0, OVERLAY_T0]]))
    server.steps.set(gameFixture.id, [boardStep(OVERLAY_T0 - 1000, 3)])
    const client = new TeamStationClient({
      baseUrl: '/api/v1',
      fetch: server.fetch
    })
    client.game = async () => ({ ...gameFixture, videos })
    client.highlights = async () =>
      asHighlightsResponse({ withheld: null, droppedCount: 0, highlights: [] })
    client.teams = async () => []
    client.gameScheduling = async () => {
      throw new Error('not a scheduler')
    }
    client.playback = async () => await new Promise(() => undefined)
    // A bare game address opens the event's default section, not Videos, so
    // the page is opened on Videos the way `?video=` or `?angles=` opens it.
    await render(
      <GameScreen
        signedIn={signedIn}
        client={client}
        gameId={gameFixture.id}
        initialTab="watch"
        angles={angles}
      />
    )
    await settle(60)
    return server
  }

  const askedBoard = (server: ReturnType<typeof overlayServer>): boolean =>
    server.asked.some(
      one =>
        one.path === `/games/${gameFixture.id}/box-score` &&
        one.query.get('view') === 'board' &&
        one.query.get('from') === String(OVERLAY_T0)
    )

  it('hands the player its game, video, start, liveness and picture', async function () {
    const server = await page([video('v1')])
    expect(
      server.asked.some(one => one.path === '/videos/v1/wall-timeline')
    ).equals(true)
    expect(askedBoard(server)).equals(true)
  })

  it('asks for no board for a game with no video', async function () {
    const server = await page([])
    expect(
      server.asked.filter(
        one => one.path.includes('timeline') || one.path.endsWith('/box-score')
      )
    ).deep.equals([])
  })

  it('asks for the game’s sponsorship signed in, and never signed out (U30)', async function () {
    const sponsorsAsked = (server: ReturnType<typeof overlayServer>): number =>
      server.asked.filter(
        one => one.path === `/games/${gameFixture.id}/sponsors`
      ).length
    expect(sponsorsAsked(await page([video('v1')]))).equals(1)
    await unmount()
    expect(sponsorsAsked(await page([video('v1')], undefined, false))).equals(0)
  })

  it('hands the grid its game', async function () {
    const server = await page([video('v1'), video('v2')], ['v1', 'v2'])
    // Each angle's own timeline, for the grid's board; the single player
    // still mounted beneath it asks for its own as well.
    expect(
      new Set(
        server.asked
          .filter(one => one.path.endsWith('/wall-timeline'))
          .map(one => one.path)
      )
    ).deep.equals(
      new Set(['/videos/v1/wall-timeline', '/videos/v2/wall-timeline'])
    )
    expect(askedBoard(server)).equals(true)
  })
})

describe('U19 the sponsor logo on the card', function () {
  afterEach(unmount)

  const sponsored: GameSponsors = {
    leagueId: 'lea_al',
    logo: { url: 'https://cdn.example.test/logo.png', width: 480, height: 120 },
    reels: [],
    overlay: {
      logo: {
        ...defaultSponsorSettings.logo,
        single: { side: 0.1, top: 0.05, maxWidth: 0.25, maxHeight: 0.25 }
      },
      reel: defaultSponsorSettings.reel
    }
  }
  const logo = (): HTMLElement | null =>
    document.querySelector<HTMLElement>('[data-testid="sponsor-logo"]')

  it('sits in the picture’s upper right by the single-camera placement, over the picture and under the controls, taking no press', async function () {
    const server = overlayServer()
    server.timelines.set('v1', wallTimelineOf([[0, OVERLAY_T0]]))
    server.steps.set('g1', [boardStep(OVERLAY_T0 + 1000, 1)])
    const client = new TeamStationClient({
      baseUrl: '/api/v1',
      fetch: server.fetch
    })
    // Letterboxed: the picture is a band of the card.
    const picture = { x: 0, y: 45, w: 640, h: 270 }
    await render(
      <PlayerSurface
        videoRef={{ current: fakeVideo() }}
        width={640}
        height={360}
        sponsors={sponsored}
        scoreboard={{
          client,
          gameId: 'g1',
          videoId: 'v1',
          live: false,
          durationSec: 600,
          picture
        }}
        onOpen={() => undefined}
      >
        <div data-testid="picture" />
      </PlayerSurface>
    )
    await settle()
    const drawn = logo()!
    const rect = logoRect(picture, sponsored.overlay.logo.single, {
      width: 480,
      height: 120
    })
    expect(drawn.style.left).equals(`${rect.x}px`)
    expect(drawn.style.top).equals(`${rect.y}px`)
    expect(drawn.style.width).equals(`${rect.w}px`)
    expect(drawn.style.height).equals(`${rect.h}px`)
    // 10% of the width in from the right, 5% of the picture down.
    expect(rect.x + rect.w).closeTo(640 - 64, 1e-9)
    expect(rect.y).closeTo(45 + 0.05 * 270, 1e-9)
    expect(getComputedStyle(drawn).pointerEvents).equals('none')
    const image = drawn.querySelector('img')
    expect(image?.getAttribute('src')).equals(sponsored.logo!.url)
    const order = [
      ...document.querySelector('[data-testid="picture"]')!.parentElement!
        .children
    ]
    const zones = document.querySelector('[data-testid="gameVideoZones"]')!
    expect(order.indexOf(drawn)).greaterThan(
      order.indexOf(document.querySelector('[data-testid="picture"]')!)
    )
    expect(order.indexOf(drawn)).lessThan(order.indexOf(zones))
    const board = overlay()
    if (board != null)
      expect(order.indexOf(drawn)).lessThan(order.indexOf(board))
  })

  it('fills the whole card without a board, and is not there without a logo', async function () {
    await render(
      <PlayerSurface
        videoRef={{ current: fakeVideo() }}
        width={640}
        height={360}
        sponsors={sponsored}
      >
        <div />
      </PlayerSurface>
    )
    const rect = logoRect(
      { x: 0, y: 0, w: 640, h: 360 },
      sponsored.overlay.logo.single,
      { width: 480, height: 120 }
    )
    expect(logo()!.style.left).equals(`${rect.x}px`)
    await unmount()
    await render(
      <PlayerSurface
        videoRef={{ current: fakeVideo() }}
        width={640}
        height={360}
        sponsors={{ ...sponsored, leagueId: null, logo: null }}
      >
        <div />
      </PlayerSurface>
    )
    expect(logo()).equals(null)
    await unmount()
    await render(
      <PlayerSurface
        videoRef={{ current: fakeVideo() }}
        width={640}
        height={360}
      >
        <div />
      </PlayerSurface>
    )
    expect(logo()).equals(null)
  })

  it('puts the live pill just below the logo, in the corner they share, and at its own inset without one', async function () {
    const pillTop = (): number => {
      const pill = document.querySelector<HTMLElement>(
        '[aria-label="Live now"]'
      )!
      return parseFloat(getComputedStyle(pill).top)
    }
    await render(
      <PlayerSurface
        videoRef={{ current: fakeVideo() }}
        width={640}
        height={360}
        sponsors={sponsored}
      >
        <LivePill />
      </PlayerSurface>
    )
    const rect = logoRect(
      { x: 0, y: 0, w: 640, h: 360 },
      sponsored.overlay.logo.single,
      { width: 480, height: 120 }
    )
    const below = pillTop()
    expect(below).greaterThan(rect.y + rect.h)
    expect(below).lessThan(rect.y + rect.h + 24)
    await unmount()
    await render(
      <PlayerSurface
        videoRef={{ current: fakeVideo() }}
        width={640}
        height={360}
        sponsors={{ ...sponsored, leagueId: null, logo: null }}
      >
        <LivePill />
      </PlayerSurface>
    )
    expect(pillTop()).lessThan(rect.y + rect.h)
  })

  it('keeps the live pill inside the picture, at its inset, for a logo placed low in it', async function () {
    const pill = (): HTMLElement =>
      document.querySelector<HTMLElement>('[aria-label="Live now"]')!
    for (const top of [0.8, 0.9, 0.99]) {
      await render(
        <PlayerSurface
          videoRef={{ current: fakeVideo() }}
          width={640}
          height={360}
          sponsors={{
            ...sponsored,
            overlay: {
              ...sponsored.overlay,
              logo: {
                ...sponsored.overlay.logo,
                single: { ...sponsored.overlay.logo.single, top }
              }
            }
          }}
        >
          <LivePill />
        </PlayerSurface>
      )
      const at = parseFloat(getComputedStyle(pill()).top)
      expect(at, `top ${top}`).lessThan(0.05 * 360)
      await unmount()
    }
  })
})

describe('U19 the sponsor reel on the card', function () {
  afterEach(unmount)

  const reel = {
    id: 'srp_card',
    reelId: 'srl_card',
    url: 'https://cdn.example.test/reel.mp4',
    width: 640,
    height: 360,
    startMs: OVERLAY_T0 + 1000,
    durationMs: 12000
  }
  const sponsored: GameSponsors = {
    leagueId: 'lea_al',
    logo: null,
    reels: [reel],
    overlay: {
      logo: defaultSponsorSettings.logo,
      reel: {
        ...defaultSponsorSettings.reel,
        landscape1: { maxWidth: 0.3, maxHeight: 0.3 }
      }
    }
  }
  const drawnReel = (): HTMLElement | null =>
    document.querySelector<HTMLElement>('[data-testid="sponsor-reel"]')

  it('plays in the board’s place while the picture is inside the reel, the board hidden, and the board back after, with the game quiet under it', async function () {
    const server = overlayServer()
    server.timelines.set('v1', wallTimelineOf([[0, OVERLAY_T0]]))
    server.steps.set('g1', [boardStep(OVERLAY_T0 + 500, 1)])
    const client = new TeamStationClient({
      baseUrl: '/api/v1',
      fetch: server.fetch
    })
    const picture = { x: 0, y: 45, w: 640, h: 270 }
    const video = fakeVideo()
    // 0.5 s into the game: before the reel's fade.
    video.currentTime = 0
    const placed: unknown[] = []
    await render(
      <PlayerSurface
        videoRef={{ current: video }}
        player={video}
        width={640}
        height={360}
        sponsors={sponsored}
        muted={false}
        scoreboard={{
          client,
          gameId: 'g1',
          videoId: 'v1',
          live: false,
          durationSec: 600,
          picture,
          onTimeline: timeline => placed.push(timeline)
        }}
      >
        <div data-testid="picture" />
      </PlayerSurface>
    )
    video.currentTime = 0.6
    await settle(80)
    await layOutBoards(607, 247)
    expect(drawnReel()).equals(null)
    expect(overlay()).not.equals(null)
    // The timeline reached the game screen as before.
    expect(placed.length).greaterThan(0)
    // Into the reel: in the board's place, by the landscape-1 box.
    video.currentTime = 4
    await settle(80)
    const drawn = drawnReel()!
    const rect = reelRect(
      boardPlaceSpace(picture, defaultScoreboardSettings.single),
      sponsored.overlay.reel.landscape1,
      { width: 640, height: 360 },
      16 / 9
    )
    expect(drawn.style.left).equals(`${rect.x}px`)
    expect(drawn.style.top).equals(`${rect.y}px`)
    expect(drawn.style.width).equals(`${rect.w}px`)
    expect(drawn.style.height).equals(`${rect.h}px`)
    expect(drawn.querySelector('video')?.getAttribute('src')).equals(reel.url)
    expect(overlay()).equals(null)
    expect(video.volume).closeTo(0.2, 1e-9)
    // Past its end: gone, the board kept and drawn again, the game back up.
    video.currentTime = 15
    await settle(80)
    await layOutBoards(607, 247)
    expect(drawnReel()).equals(null)
    expect(overlay()).not.equals(null)
    expect(video.volume).equals(1)
  })

  it('mutes a game whose volume cannot be set for the reel, keeping the viewer’s mute after', async function () {
    const server = overlayServer()
    server.timelines.set('v1', wallTimelineOf([[0, OVERLAY_T0]]))
    const client = new TeamStationClient({
      baseUrl: '/api/v1',
      fetch: server.fetch
    })
    const video = fakeVideo()
    Object.defineProperty(video, 'volume', {
      get: () => 1,
      set: () => undefined,
      configurable: true
    })
    video.muted = false
    video.currentTime = 4
    await render(
      <PlayerSurface
        videoRef={{ current: video }}
        player={video}
        width={640}
        height={360}
        sponsors={sponsored}
        muted={false}
        scoreboard={{
          client,
          gameId: 'g1',
          videoId: 'v1',
          live: false,
          durationSec: 600,
          picture: { x: 0, y: 0, w: 640, h: 360 }
        }}
      >
        <div />
      </PlayerSurface>
    )
    await settle(80)
    expect(drawnReel()).not.equals(null)
    expect(video.muted).equals(true)
    video.currentTime = 15
    await settle(80)
    expect(video.muted).equals(false)
  })

  it('leaves the game’s sound alone through a reel it cannot draw, the board’s placement refused', async function () {
    const server = overlayServer()
    server.timelines.set('v1', wallTimelineOf([[0, OVERLAY_T0]]))
    server.fail.add('/games/g1/scoreboard-overlay')
    server.failStatus = 403
    const client = new TeamStationClient({
      baseUrl: '/api/v1',
      fetch: server.fetch
    })
    const video = fakeVideo()
    video.currentTime = 0
    await render(
      <PlayerSurface
        videoRef={{ current: video }}
        player={video}
        width={640}
        height={360}
        sponsors={sponsored}
        muted={false}
        scoreboard={{
          client,
          gameId: 'g1',
          videoId: 'v1',
          live: false,
          durationSec: 600,
          picture: { x: 0, y: 0, w: 640, h: 360 }
        }}
      >
        <div />
      </PlayerSurface>
    )
    // Inside the reel on the picture's wall clock.
    video.currentTime = 4
    await settle(80)
    expect(
      server.asked.some(ask => ask.path === '/videos/v1/wall-timeline')
    ).equals(true)
    expect(drawnReel()).equals(null)
    expect(video.volume).equals(1)
  })

  it('draws no reel without the node’s board placement, behind the full-screen player, or with no sponsorship', async function () {
    const video = fakeVideo()
    video.currentTime = 4
    await render(
      <PlayerSurface
        videoRef={{ current: video }}
        width={640}
        height={360}
        sponsors={sponsored}
      >
        <div />
      </PlayerSurface>
    )
    await settle(80)
    expect(drawnReel()).equals(null)
    expect(video.volume).equals(1)
  })
})

describe('the card on the game clock (M4)', function () {
  afterEach(unmount)
  const W = 400
  const H = 200
  /** Zero: the game's start. */
  const Z = OVERLAY_T0
  /**
   * Angle `a` starts a minute before zero and has a 30 s hole a minute after
   * it; its last picture is at 3:00. Angle `b` runs from 0:30 to 4:00, the
   * game window's end.
   */
  const aSpans: Array<[number, number]> = [
    [Z - 60_000, Z + 60_000],
    [Z + 90_000, Z + 180_000]
  ]
  const bSpans: Array<[number, number]> = [[Z + 30_000, Z + 240_000]]
  /** `a` with its gap closed: the media runs straight on across it. */
  const aClosed = fromAnchors([
    [0, Z - 60_000],
    [120_000, Z + 90_000]
  ])
  /** `a` with its gap filled: 30 s of filler, no anchor, in the media. */
  const aFilled = fromAnchors([
    [0, Z - 60_000],
    [150_000, Z + 90_000]
  ])
  const bMapping = fromAnchors([[0, Z + 30_000]])
  function clockOf(
    angles: Array<Partial<GameClockAngle> & { videoId: string }>
  ): GameClock {
    return {
      zeroMs: Z,
      firstPictureMs: Z - 60_000,
      live: false,
      angles: angles.map(angle => ({
        label: angle.videoId,
        spans: [],
        source: 'sei',
        confidence: 'frame',
        live: false,
        throughMs: null,
        unplaceable: false,
        ...angle
      }))
    }
  }
  const twoAngles = clockOf([
    { videoId: 'a', spans: aSpans },
    { videoId: 'b', spans: bSpans }
  ])

  /**
   * The park tick, the game clock's poll and `performance.now`, run by hand:
   * `ticking` counts the park ticks set, and `poll` runs the polls due.
   */
  interface ClockHand {
    advance: (ms: number) => Promise<void>
    /** Time passes with no tick, then one comes. */
    skip: (ms: number) => Promise<void>
    ticking: () => number
    poll: () => Promise<void>
  }
  let clockHand: ClockHand | null = null
  let restore: (() => void) | null = null
  function fakeTimers(): ClockHand {
    let now = 1_000_000
    const realNow = Object.getOwnPropertyDescriptor(performance, 'now')
    Object.defineProperty(performance, 'now', {
      configurable: true,
      value: () => now
    })
    const realSet = globalThis.setInterval
    const realClear = globalThis.clearInterval
    const ticks = new Map<object, () => void>()
    globalThis.setInterval = ((run: () => void, ms?: number) => {
      if (ms !== PARK_TICK_MS) return realSet(run, ms)
      const id = {}
      ticks.set(id, run)
      return id
    }) as typeof setInterval
    globalThis.clearInterval = (id: unknown) => {
      if (id != null && typeof id === 'object' && ticks.has(id)) {
        ticks.delete(id)
        return
      }
      realClear(id as ReturnType<typeof setInterval>)
    }
    const realTimeout = globalThis.setTimeout
    const realClearTimeout = globalThis.clearTimeout
    const polls = new Map<object, () => void>()
    globalThis.setTimeout = ((run: () => void, ms?: number) => {
      if (ms !== WALL_POLL_MS) return realTimeout(run, ms)
      const id = {}
      polls.set(id, run)
      return id
    }) as typeof setTimeout
    globalThis.clearTimeout = (id: unknown) => {
      if (id != null && typeof id === 'object' && polls.has(id)) {
        polls.delete(id)
        return
      }
      realClearTimeout(id as ReturnType<typeof setTimeout>)
    }
    restore = () => {
      globalThis.setTimeout = realTimeout
      globalThis.clearTimeout = realClearTimeout
      globalThis.setInterval = realSet
      globalThis.clearInterval = realClear
      if (realNow != null) Object.defineProperty(performance, 'now', realNow)
      else delete (performance as { now?: unknown }).now
    }
    return {
      advance: async ms => {
        for (let run = 0; run < ms; run += PARK_TICK_MS) {
          now += PARK_TICK_MS
          await act(async () => {
            for (const tick of [...ticks.values()]) tick()
          })
        }
      },
      skip: async ms => {
        now += ms
        await act(async () => {
          for (const tick of [...ticks.values()]) tick()
        })
      },
      ticking: () => ticks.size,
      poll: async () => {
        const due = [...polls.values()]
        polls.clear()
        await act(async () => {
          for (const run of due) run()
        })
        await settle()
      }
    }
  }
  afterEach(function () {
    restore?.()
    restore = null
    clockHand = null
  })

  interface Card {
    video: ReturnType<typeof fakeVideo>
    handle: { current: CardHandle | null }
    left: () => string
    right: () => string
    head: () => number
    notice: () => string | null
    press: (x: number, y: number) => Promise<void>
    mouse: (type: string, x: number, y: number) => Promise<void>
    scrubTo: (fraction: number) => Promise<void>
    /** How many times the card said the viewer moved the picture. */
    moved: () => number
    select: (
      videoId: string,
      mapping: WallMapping,
      at: number,
      duration: number,
      holdWallMs?: number | null
    ) => Promise<void>
    /** The page covered beneath another screen, or shown again. */
    cover: (covered: boolean) => Promise<void>
  }

  async function gameCard(options: {
    clock: GameClock
    /** The clock's later answers, one per poll; the last stays. */
    later?: GameClock[]
    videoId: string
    mapping: WallMapping
    at: number
    duration: number
    sponsors?: GameSponsors
    timeline?: Array<[number, number]>
    steps?: boolean
    /** Whether the picture is still on its way in, as the card is drawn. */
    waits?: () => boolean
  }): Promise<Card> {
    const server = overlayServer()
    if (options.timeline != null)
      server.timelines.set(options.videoId, wallTimelineOf(options.timeline))
    if (options.steps === true)
      server.steps.set('g1', [boardStep(Z - 120_000, 1)])
    const client = new TeamStationClient({
      baseUrl: '/api/v1',
      fetch: server.fetch
    })
    const answers = [options.clock, ...(options.later ?? [])]
    client.gameClock = async () =>
      answers.length > 1 ? answers.shift()! : answers[0]
    let video = fakeVideo()
    video.currentTime = options.at
    Object.assign(video, { duration: options.duration })
    const ref = { current: video as VideoHandle }
    const handle: { current: CardHandle | null } = { current: null }
    let selected = { videoId: options.videoId, mapping: options.mapping }
    let hold: number | null = null
    let shown = true
    let moves = 0
    const view = (): React.ReactElement => (
      <SceneShownProvider value={shown}>
        <ThemeProvider>
          <GestureHandlerRootView>
            <PlayerSurface
              videoRef={ref}
              player={video}
              width={W}
              height={H}
              scoreboard={{
                client,
                gameId: 'g1',
                videoId: selected.videoId,
                live: false,
                durationSec: video.duration,
                picture: { x: 0, y: 0, w: W, h: H }
              }}
              sponsors={options.sponsors}
              gameId="g1"
              mapping={() => selected.mapping}
              handle={handle}
              seekWaits={options.waits?.()}
              onViewerSeek={() => {
                moves += 1
                return false
              }}
              holdWall={() => hold}
            >
              <div data-testid="picture" />
            </PlayerSurface>
          </GestureHandlerRootView>
        </ThemeProvider>
      </SceneShownProvider>
    )
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(view())
    })
    await settle()
    const line = (): HTMLElement =>
      document.querySelector<HTMLElement>('[data-testid="gameVideoScrubLine"]')!
    const leaves = (): string[] =>
      [...line().querySelectorAll<HTMLElement>('div')]
        .filter(node => node.childElementCount === 0)
        .map(node => node.textContent ?? '')
        .filter(text => text !== '')
    const mouse = async (type: string, x: number, y: number): Promise<void> => {
      const layer = document.querySelector('[data-testid="gameVideoZones"]')!
      await act(async () => {
        layer.dispatchEvent(
          new window.MouseEvent(type, {
            bubbles: true,
            clientX: x,
            clientY: y,
            button: 0,
            buttons: type === 'mouseup' ? 0 : 1
          })
        )
      })
    }
    const press = async (x: number, y: number): Promise<void> => {
      await mouse('mousedown', x, y)
      await mouse('mouseup', x, y)
    }
    const card: Card = {
      get video() {
        return video
      },
      handle,
      left: () =>
        document.querySelector('[data-testid="gameClockLabel"]')!.textContent ??
        '',
      right: () => leaves().at(-1) ?? '',
      head: () => {
        const track = line().children[1] as HTMLElement
        return Number.parseFloat(
          (track.lastElementChild as HTMLElement).style.left
        )
      },
      notice: () =>
        document.querySelector('[data-testid="parkedNotice"]')?.textContent ??
        null,
      press,
      mouse,
      moved: () => moves,
      scrubTo: async fraction => {
        // Up first, then the press on the bottom row.
        await press(W * 0.5, 10)
        await press(W * fraction, H * 0.9)
      },
      select: async (videoId, mapping, at, duration, holdWallMs = null) => {
        selected = { videoId, mapping }
        hold = holdWallMs
        video = fakeVideo()
        video.currentTime = at
        Object.assign(video, { duration })
        ref.current = video
        await act(async () => {
          root!.render(view())
        })
        await settle()
      },
      cover: async covered => {
        shown = !covered
        await act(async () => {
          root!.render(view())
        })
        await settle()
      }
    }
    return card
  }

  /** The fraction of the game window, 5:00 long from -1:00, at a wall time. */
  const along = (wallMs: number): number => (wallMs - (Z - 60_000)) / 300_000

  it('opens a recorded game at the earliest picture, with a negative label, and its end on the right', async function () {
    const card = await gameCard({
      clock: twoAngles,
      videoId: 'a',
      mapping: aClosed,
      at: 0,
      duration: 210
    })
    expect(card.left()).equals('-1:00')
    expect(card.head()).equals(0)
    // The right-hand time is the game window's end, in the bar's style.
    expect(card.right()).equals('0:04:00')
    expect(card.handle.current!.wallNow()).equals(Z - 60_000)
  })

  it('keeps its label across an angle switch', async function () {
    const card = await gameCard({
      clock: twoAngles,
      videoId: 'a',
      mapping: aClosed,
      at: 100,
      duration: 210
    })
    expect(card.left()).equals('0:00:40')
    const head = card.head()
    // `b` started 0:30 after zero: ten seconds into it is the same moment.
    await card.select('b', bMapping, 10, 210)
    expect(card.left()).equals('0:00:40')
    expect(card.head()).equals(head)
    expect(card.right()).equals('0:04:00')
  })

  it('holds its label at the moment an angle switch is taking it to while the new player still shows its first frame', async function () {
    const card = await gameCard({
      clock: twoAngles,
      videoId: 'a',
      mapping: aClosed,
      at: 100,
      duration: 210
    })
    expect(card.left()).equals('0:00:40')
    const head = card.head()
    // `b`'s player is mounted at its first frame, 0:30, before it is sent on.
    await card.select('b', bMapping, 0, 210, Z + 40_000)
    expect(card.left()).equals('0:00:40')
    expect(card.head()).equals(head)
    // Sent there, the switch lets go: the label is the player's again.
    await card.select('b', bMapping, 10, 210, null)
    expect(card.left()).equals('0:00:40')
    await card.select('b', bMapping, 0, 210, null)
    expect(card.left()).equals('0:00:30')
  })

  it('draws the selected angle’s hole as a gap in its row of the track', async function () {
    await gameCard({
      clock: twoAngles,
      videoId: 'a',
      mapping: aClosed,
      at: 0,
      duration: 210
    })
    const strips = [
      ...document.querySelectorAll<HTMLElement>('[data-testid="trackStrip-a"]')
    ]
    expect(strips).has.length(2)
    const [first, second] = strips.map(strip => ({
      left: Number.parseFloat(strip.style.left),
      width: Number.parseFloat(strip.style.width)
    }))
    expect(first.left).equals(0)
    expect(first.width).closeTo(40, 1e-9)
    // From 1:00 to 1:30 nothing: the second starts ten percent further on.
    expect(second.left).closeTo(50, 1e-9)
    expect(second.left - (first.left + first.width)).closeTo(10, 1e-9)
    expect(document.querySelector('[data-testid="trackStrip-b"]')).equals(null)
  })

  it('parks under the notice, over the picture and the logo and under the reel, the board and the scrub line', async function () {
    const card = await gameCard({
      clock: twoAngles,
      videoId: 'a',
      mapping: aClosed,
      at: 100,
      duration: 210,
      timeline: [
        [0, Z - 60_000],
        [120_000, Z + 90_000]
      ],
      steps: true,
      sponsors: {
        leagueId: 'lea_al',
        logo: {
          url: 'https://cdn.example.test/logo.png',
          width: 480,
          height: 120
        },
        // A reel at the moment parked at: drawn by the cursor's time.
        reels: [
          {
            id: 'srp_card',
            reelId: 'srl_card',
            url: 'https://cdn.example.test/reel.mp4',
            width: 640,
            height: 360,
            startMs: Z + 70_000,
            durationMs: 12_000
          }
        ],
        overlay: {
          logo: defaultSponsorSettings.logo,
          reel: {
            ...defaultSponsorSettings.reel,
            landscape1: { maxWidth: 0.3, maxHeight: 0.3 }
          }
        }
      }
    })
    await layOutBoards(607, 247)
    await card.scrubTo(along(Z + 75_000))
    // The reels read the cursor's time: a frame or two to find it.
    await settle()
    expect(card.notice()).equals(lstrings.angles_hole)
    expect(card.notice()).equals('No video from this angle at this moment')
    expect(card.video.paused).equals(true)
    expect(card.left()).equals('0:01:15')
    const surface = document.querySelector(
      '[data-testid="picture"]'
    )!.parentElement!
    const order = [...surface.children]
    const at = (selector: string): number =>
      order.findIndex(
        node => node.matches(selector) || node.querySelector(selector) != null
      )
    const notice = at('[data-testid="parkedNotice"]')
    expect(notice).greaterThan(at('[data-testid="picture"]'))
    expect(notice).greaterThan(at('[data-testid="sponsor-logo"]'))
    expect(at('[data-testid="sponsor-reel"]')).greaterThan(notice)
    expect(at('[data-testid="gameVideoScrubLine"]')).greaterThan(notice)
    const board = at('[data-testid="scoreboard-overlay"]')
    if (board >= 0) expect(board).greaterThan(notice)
    // No layer of its own: it sits where it is drawn.
    const drawn = document.querySelector<HTMLElement>(
      '[data-testid="parkedNotice"]'
    )!
    expect(drawn.style.zIndex).equals('')
    // Its words end above play or pause, a gap clear of it, so the controls
    // that show after every press never cover them.
    const toggle = document.querySelector<HTMLElement>(
      '[data-testid="zoneIcon-play_arrow"], [data-testid="zoneIcon-pause"]'
    )!
    const words = [...drawn.querySelectorAll<HTMLElement>('div')].find(
      node =>
        node.style.height !== '' && node.textContent === lstrings.angles_hole
    )!
    expect(getComputedStyle(words).top).equals('0px')
    expect(Number.parseFloat(words.style.height)).equals(
      Number.parseFloat(toggle.style.top) - 4
    )
    expect(getComputedStyle(words).justifyContent).equals('flex-end')
  })

  describe('with its motion', function () {
    normalMotion()

    it('fades the notice in from nothing as the card parks, and out before it goes at the hand-back', async function () {
      const card = await gameCard({
        clock: twoAngles,
        videoId: 'b',
        mapping: bMapping,
        at: 10,
        duration: 210
      })
      const arrival = watchArrival('[data-testid="parkedNotice"]')
      let frames: FrameClock | undefined
      try {
        // Before `b` starts: parked.
        await card.scrubTo(along(Z + 10_000))
        expect(card.notice()).equals(lstrings.angles_not_recording_yet)
        const notice = arrival.node()!
        expect(arrival.opacity(), 'as it arrives').equals(0)
        const rising = await opacityUntil(notice, 1, 2000)
        expectFadeToward([0, ...rising], 0, 1, false)
        expect(rising.at(-1)).equals(1)
        // Back into `b`'s picture: the notice is gone at once for what reads
        // it, and fades from the picture frame by frame.
        frames = installFrameClock()
        await card.scrubTo(along(Z + 60_000))
        expect(card.notice()).equals(null)
        expect(notice.isConnected).equals(true)
        expect(opacityOf(notice)).equals(1)
        expect(notice.textContent).equals(lstrings.angles_not_recording_yet)
        const { seen, gone } = await opacityByFrame(notice, frames, 14)
        expectFadeToward([1, ...seen], 1, 0)
        expect(gone).equals(true)
      } finally {
        arrival.stop()
        frames?.restore()
      }
    })
  })

  it('says “Not recording yet” before the angle starts, and “Stopped recording” after it ends', async function () {
    const card = await gameCard({
      clock: twoAngles,
      videoId: 'b',
      mapping: bMapping,
      at: 10,
      duration: 210
    })
    await card.scrubTo(along(Z + 10_000))
    expect(card.notice()).equals(lstrings.angles_not_recording_yet)
    expect(card.left()).equals('0:00:10')
    await card.select('a', aClosed, 100, 210)
    expect(card.notice()).equals(null)
    await card.scrubTo(along(Z + 210_000))
    expect(card.notice()).equals(lstrings.angles_stopped)
    // Back into a picture: the notice goes and the angle is sought there.
    await card.scrubTo(along(Z + 30_000))
    expect(card.notice()).equals(null)
    expect(card.video.currentTime).equals(90)
  })

  it('runs its clock on while parked by a switch to an angle before its start, the play button holding it, and hands back at its first picture', async function () {
    clockHand = fakeTimers()
    const card = await gameCard({
      clock: twoAngles,
      videoId: 'b',
      mapping: bMapping,
      at: 0,
      duration: 210
    })
    await act(async () => {
      expect(card.handle.current!.parkAt(Z + 20_000, true)).equals(true)
    })
    expect(card.notice()).equals(lstrings.angles_not_recording_yet)
    expect(card.left()).equals('0:00:20')
    const head = card.head()
    await clockHand.advance(5000)
    expect(card.left()).equals('0:00:25')
    expect(card.head() - head).closeTo((5000 / 300_000) * 100, 1e-6)
    expect(card.handle.current!.wallNow()).equals(Z + 25_000)
    expect(card.video.paused).equals(true)
    // The play button holds the cursor, and runs it again.
    await card.press(W * 0.5, 10)
    await card.press(W * 0.5, H * 0.5)
    expect(card.handle.current!.parked()).deep.equals({
      wallMs: Z + 25_000,
      playing: false
    })
    await clockHand.advance(2000)
    expect(card.left()).equals('0:00:25')
    await card.press(W * 0.5, H * 0.5)
    await clockHand.advance(4000)
    expect(card.left()).equals('0:00:29')
    expect(card.video.calls).not.includes('play')
    // At 0:30, `b`'s first picture: sought to its seconds there, playing.
    await clockHand.advance(1000)
    expect(card.notice()).equals(null)
    expect(card.video.currentTime).equals(0)
    expect(card.video.calls.at(-1)).equals('play')
    expect(card.handle.current!.parked()).equals(null)
  })

  it('runs its clock on while parked in a closed gap it was sought into, and hands back where the pictures start again', async function () {
    clockHand = fakeTimers()
    const card = await gameCard({
      clock: twoAngles,
      videoId: 'a',
      mapping: aClosed,
      at: 100,
      duration: 210
    })
    await card.press(W * 0.5, H * 0.5)
    expect(card.video.paused).equals(false)
    await card.scrubTo(along(Z + 75_000))
    expect(card.notice()).equals(lstrings.angles_hole)
    expect(card.video.paused).equals(true)
    await clockHand.advance(5000)
    expect(card.left()).equals('0:01:20')
    expect(card.handle.current!.wallNow()).equals(Z + 80_000)
    expect(card.video.paused).equals(true)
    await clockHand.advance(10_000)
    expect(card.notice()).equals(null)
    // `secondsAt` of 1:30 on `a`: where its media picks up after the gap.
    expect(card.video.currentTime).equals(120)
    expect(card.video.paused).equals(false)
  })

  it('takes no skip or scrub until the picture is in, and plays all the same', async function () {
    let waits = true
    const card = await gameCard({
      clock: twoAngles,
      videoId: 'a',
      mapping: aClosed,
      at: 100,
      duration: 210,
      waits: () => waits
    })
    const dimmed = (): boolean[] =>
      [
        document.querySelector<HTMLElement>(
          '[data-testid="zoneIcon-replay_10"]'
        )!,
        document.querySelector<HTMLElement>(
          '[data-testid="zoneIcon-forward_10"]'
        )!,
        document.querySelector('[data-testid="gameVideoScrubLine"]')!
          .parentElement!
      ].map(node => Number.parseFloat(node.style.opacity) < 1)
    expect(dimmed()).deep.equals([true, true, true])
    await card.press(W * 0.5, H * 0.5)
    expect(card.video.paused).equals(false)
    await card.scrubTo(along(Z + 75_000))
    await card.press(W * 0.85, H * 0.5)
    await card.press(W * 0.15, H * 0.5)
    expect(card.moved()).equals(0)
    expect(card.notice()).equals(null)
    expect(card.video.currentTime).equals(100)
    waits = false
    await card.cover(false)
    // The fade back to lit runs on the real clock.
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 400))
    })
    expect(dimmed()).deep.equals([false, false, false])
    await card.press(W * 0.85, H * 0.5)
    expect(card.moved()).equals(1)
    expect(card.video.currentTime).equals(110)
  })

  it('lets the line go back to a picture that loads afresh under a drag', async function () {
    clockHand = fakeTimers()
    let waits = false
    const card = await gameCard({
      clock: twoAngles,
      videoId: 'a',
      mapping: aClosed,
      at: 30,
      duration: 210,
      waits: () => waits
    })
    const before = card.left()
    await card.press(W * 0.5, 10)
    await card.mouse('mousedown', W * 0.4, H * 0.9)
    await card.mouse('mousemove', W * 0.7, H * 0.9)
    expect(card.left()).not.equals(before)
    waits = true
    await card.cover(false)
    await card.mouse('mouseup', W * 0.7, H * 0.9)
    card.video.currentTime = 30
    await card.cover(false)
    expect(card.left()).equals(before)
  })

  it('hands back at the clock’s own moment when its timer comes late', async function () {
    clockHand = fakeTimers()
    const card = await gameCard({
      clock: twoAngles,
      videoId: 'a',
      mapping: aClosed,
      at: 100,
      duration: 210
    })
    await card.press(W * 0.5, H * 0.5)
    expect(card.moved()).equals(0)
    await card.scrubTo(along(Z + 75_000))
    expect(card.moved()).greaterThan(0)
    expect(card.notice()).equals(lstrings.angles_hole)
    // The tab was in the background: one tick, 20 s on, 5 s into the span.
    await clockHand.skip(20_000)
    expect(card.notice()).equals(null)
    expect(card.video.currentTime).equals(125)
    expect(card.video.paused).equals(false)
  })

  it('parks on reaching a filled hole while playing, its filler paused under the notice, and hands back after it', async function () {
    clockHand = fakeTimers()
    const card = await gameCard({
      clock: twoAngles,
      videoId: 'a',
      mapping: aFilled,
      at: 118,
      duration: 240
    })
    await card.press(W * 0.5, 10)
    await card.press(W * 0.5, H * 0.5)
    expect(card.notice()).equals(null)
    // Into the filler: 125 s in is 1:05, inside the hole.
    card.video.currentTime = 125
    await act(async () => {
      card.video.emit('timeupdate')
    })
    expect(card.notice()).equals(lstrings.angles_hole)
    expect(card.video.paused).equals(true)
    expect(card.left()).equals('0:01:05')
    await clockHand.advance(5000)
    expect(card.left()).equals('0:01:10')
    expect(card.handle.current!.wallNow()).equals(Z + 70_000)
    await clockHand.advance(20_000)
    expect(card.notice()).equals(null)
    expect(card.video.currentTime).equals(150)
    expect(card.video.paused).equals(false)
  })

  it('stops at the window’s end with no later picture to hand back to', async function () {
    clockHand = fakeTimers()
    const card = await gameCard({
      clock: twoAngles,
      videoId: 'a',
      mapping: aClosed,
      at: 100,
      duration: 210
    })
    await act(async () => {
      card.handle.current!.parkAt(Z + 230_000, true)
    })
    expect(card.notice()).equals(lstrings.angles_stopped)
    await clockHand.advance(15_000)
    expect(card.left()).equals('0:04:00')
    expect(card.handle.current!.parked()).deep.equals({
      wallMs: Z + 240_000,
      playing: false
    })
    // Stopped, nothing ticks.
    expect(clockHand.ticking()).equals(0)
    // Play at the end runs nothing on.
    await card.press(W * 0.5, 10)
    await card.press(W * 0.5, H * 0.5)
    await clockHand.advance(1000)
    expect(card.handle.current!.parked()!.playing).equals(false)
    expect(card.left()).equals('0:04:00')
  })

  it('ticks only while its cursor runs: not while paused under the notice, nor stopped at the end', async function () {
    clockHand = fakeTimers()
    const card = await gameCard({
      clock: twoAngles,
      videoId: 'b',
      mapping: bMapping,
      at: 0,
      duration: 210
    })
    await act(async () => {
      card.handle.current!.parkAt(Z + 20_000, false)
    })
    expect(card.notice()).equals(lstrings.angles_not_recording_yet)
    expect(clockHand.ticking()).equals(0)
    await card.press(W * 0.5, 10)
    await card.press(W * 0.5, H * 0.5)
    expect(clockHand.ticking()).equals(1)
    await clockHand.advance(2000)
    expect(card.left()).equals('0:00:22')
    await card.press(W * 0.5, H * 0.5)
    expect(clockHand.ticking()).equals(0)
    expect(card.left()).equals('0:00:22')
  })

  it('runs its cursor on as a live game’s window grows, rather than stopping at the end it parked with', async function () {
    clockHand = fakeTimers()
    const live = (toMs: number): GameClock => ({
      ...clockOf([
        { videoId: 'a', spans: aSpans },
        {
          videoId: 'b',
          spans: [[Z + 30_000, toMs]],
          live: true,
          throughMs: toMs - Z
        }
      ]),
      live: true
    })
    const card = await gameCard({
      clock: live(Z + 240_000),
      later: [live(Z + 260_000)],
      videoId: 'a',
      mapping: aClosed,
      at: 100,
      duration: 210
    })
    // After `a`'s last picture, `b` still sending: parked, the clock running.
    await act(async () => {
      card.handle.current!.parkAt(Z + 230_000, true)
    })
    expect(card.notice()).equals(lstrings.angles_stopped)
    await clockHand.advance(15_000)
    // At the live edge it waits, still playing, for the window to grow.
    expect(card.left()).equals('0:04:00')
    expect(card.handle.current!.parked()).deep.equals({
      wallMs: Z + 240_000,
      playing: true
    })
    await clockHand.poll()
    await clockHand.advance(5000)
    expect(card.left()).equals('0:04:05')
    expect(card.handle.current!.parked()!.playing).equals(true)
  })

  it('gives its park up to a screen pushed over the page, nothing ticking behind it, and keeps its clock', async function () {
    clockHand = fakeTimers()
    const card = await gameCard({
      clock: twoAngles,
      videoId: 'b',
      mapping: bMapping,
      at: 0,
      duration: 210
    })
    await act(async () => {
      card.handle.current!.parkAt(Z + 20_000, true)
    })
    expect(clockHand.ticking()).equals(1)
    await card.cover(true)
    // The page reads the cursor's moment before the cover takes it (its
    // resume parks the card there again); behind the cover nothing ticks.
    expect(card.handle.current!.parked()).equals(null)
    expect(clockHand.ticking()).equals(0)
    await card.cover(false)
    // Its clock kept: it parks again where the page's resume says.
    await act(async () => {
      expect(card.handle.current!.parkAt(Z + 20_000, true)).equals(true)
    })
    expect(card.left()).equals('0:00:20')
  })

  it('parks at the end of an angle played to its end while another runs on, the clock stopping at the window’s end', async function () {
    clockHand = fakeTimers()
    const card = await gameCard({
      clock: twoAngles,
      videoId: 'a',
      mapping: aClosed,
      at: 205,
      duration: 210
    })
    await card.press(W * 0.5, 10)
    await card.press(W * 0.5, H * 0.5)
    card.video.currentTime = 210
    Object.assign(card.video, { paused: true })
    await act(async () => {
      card.video.emit('ended')
    })
    expect(card.notice()).equals(lstrings.angles_stopped)
    expect(card.left()).equals('0:03:00')
    const head = card.head()
    await clockHand.advance(5000)
    expect(card.left()).equals('0:03:05')
    expect(card.handle.current!.wallNow()).equals(Z + 185_000)
    expect(card.head()).greaterThan(head)
    await clockHand.advance(60_000)
    expect(card.left()).equals('0:04:00')
    expect(card.handle.current!.parked()).deep.equals({
      wallMs: Z + 240_000,
      playing: false
    })
  })

  it('parks an angle whose media reaches its length while the window runs on', async function () {
    const card = await gameCard({
      clock: twoAngles,
      videoId: 'a',
      mapping: aClosed,
      at: 205,
      duration: 210
    })
    await card.press(W * 0.5, 10)
    await card.press(W * 0.5, H * 0.5)
    card.video.currentTime = 210
    await act(async () => {
      card.video.emit('timeupdate')
    })
    expect(card.notice()).equals(lstrings.angles_stopped)
    // At the end of its last picture, the cursor a moment on from it.
    expect(card.handle.current!.parked()!.wallMs).closeTo(Z + 180_000, 50)
  })

  it('stops at the end of the angle that ends the window, as a player does', async function () {
    const card = await gameCard({
      clock: twoAngles,
      videoId: 'b',
      mapping: bMapping,
      at: 205,
      duration: 210
    })
    card.video.currentTime = 210
    await act(async () => {
      card.video.emit('ended')
    })
    expect(card.notice()).equals(null)
    expect(card.left()).equals('0:04:00')
  })

  it('plays straight across a closed gap, keeping its picture, the label jumping by the gap', async function () {
    const card = await gameCard({
      clock: twoAngles,
      videoId: 'a',
      mapping: aClosed,
      at: 119,
      duration: 210
    })
    await card.press(W * 0.5, 10)
    await card.press(W * 0.5, H * 0.5)
    expect(card.left()).equals('0:00:59')
    card.video.currentTime = 121
    await act(async () => {
      card.video.emit('timeupdate')
    })
    expect(card.left()).equals('0:01:31')
    expect(card.notice()).equals(null)
    expect(card.video.paused).equals(false)
  })

  it('steps ten seconds on the game clock, into a hole and back out of it', async function () {
    const card = await gameCard({
      clock: twoAngles,
      videoId: 'a',
      mapping: aClosed,
      at: 115,
      duration: 210
    })
    await card.press(W * 0.5, 10)
    // 0:00:55 on: 1:05, in the hole.
    await card.press(W * 0.9, H * 0.5)
    expect(card.notice()).equals(lstrings.angles_hole)
    expect(card.left()).equals('0:01:05')
    await card.press(W * 0.9, H * 0.5)
    await card.press(W * 0.9, H * 0.5)
    expect(card.notice()).equals(lstrings.angles_hole)
    // 1:25 is still in it; ten seconds on, 1:35, five seconds after it.
    await card.press(W * 0.9, H * 0.5)
    expect(card.notice()).equals(null)
    expect(card.video.currentTime).closeTo(125, 0.01)
    await card.press(W * 0.1, H * 0.5)
    expect(card.notice()).equals(lstrings.angles_hole)
    expect(card.left()).equals('0:01:25')
  })

  it('plays a selected recording with no start on its own media time, with clock labels, never parked', async function () {
    const card = await gameCard({
      clock: clockOf([
        { videoId: 'a', spans: aSpans },
        { videoId: 'u', unplaceable: true }
      ]),
      videoId: 'u',
      mapping: fromMedia(),
      at: 2,
      duration: 600
    })
    expect(card.left()).equals('0:02')
    expect(card.right()).equals('10:00')
    expect(card.handle.current!.wallNow()).equals(null)
    expect(card.handle.current!.parkAt(Z, true)).equals(false)
    await card.scrubTo(0.75)
    expect(card.video.currentTime).equals(450)
    expect(card.notice()).equals(null)
    card.video.currentTime = 600
    await act(async () => {
      card.video.emit('ended')
    })
    expect(card.notice()).equals(null)
  })
})

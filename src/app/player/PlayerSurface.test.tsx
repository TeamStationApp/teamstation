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
import { drawExits, preferMotion } from '../../test/gameFormDom'
import {
  boardStep,
  layOutBoards,
  OVERLAY_T0,
  overlayServer,
  settle,
  wallTimelineOf
} from '../../test/overlayFixtures'
import { LivePill } from '../components/LivePill'
import { lstrings } from '../locales/strings'
import { GameScreen } from '../screens/GameScreen'
import { ThemeProvider } from '../theme/ThemeContext'
import { NativeVideoHandle } from './nativeVideoHandle'
import { PlayerSurface } from './PlayerSurface'
import { boardPlaceSpace, logoRect, reelRect } from './sponsors/overlayRects'
import type { VideoHandle } from './videoHandle'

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

/** Longer than the controls take to fade in, or out. */
const FADED_MS = 220

/** How far a slow-motion badge's layer has moved it sideways. */
function steppedBy(badge: HTMLElement): number {
  for (
    let node = badge.parentElement;
    node != null;
    node = node.parentElement
  ) {
    const moved = /translateX\((-?[\d.]+)px\)/.exec(node.style.transform)
    if (moved != null) return Number(moved[1])
  }
  return 0
}

describe("the event card's press grid (U14)", function () {
  afterEach(unmount)
  const W = 400
  const H = 200

  async function card(
    live = false,
    onPlayPress?: (plays: boolean) => void
  ): Promise<{
    video: ReturnType<typeof fakeVideo>
    muted: boolean[]
    opened: () => number
    press: (x: number, y: number, holdMs?: number) => Promise<void>
    drag: (y: number, from: number, to: number) => Promise<void>
    /** Which show, once they have faded in or out. */
    shown: () => Promise<{ icons: boolean; line: boolean }>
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
        width={W}
        height={H}
        muted={mute}
        onMutedChange={next => muted.push(next)}
        onPlayPress={onPlayPress}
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
      shown: async () => {
        await wait(FADED_MS)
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
    expect(await c.shown()).deep.equals({ icons: true, line: true })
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
    expect(await c.shown()).deep.equals({ icons: true, line: true })
    await tap()
    expect(c.opened()).equals(1)
  })

  it('keeps hidden fullscreen reachable for accessible reveal and activation', async function () {
    const c = await card()
    const open = document.querySelector<HTMLElement>(
      '[data-testid="gameVideoOpen"]'
    )!
    expect(await c.shown()).deep.equals({ icons: false, line: false })
    expect(open.tabIndex).equals(0)
    expect(open.getAttribute('aria-hidden')).not.equals('true')
    await act(async () => {
      open.focus()
    })
    await act(async () => {
      open.click()
    })
    expect(c.opened()).equals(0)
    expect(await c.shown()).deep.equals({ icons: true, line: true })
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
    expect(await c.shown()).deep.equals({ icons: true, line: true })
  })

  for (const visibleAtStart of [false, true])
    it(`uses current visibility for a virtual click after a canceled ${visibleAtStart ? 'visible' : 'hidden'} fullscreen press`, async function () {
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
        expect((await c.shown()).icons).equals(false)
      }
      await act(async () => {
        open.click()
      })
      expect(c.opened()).equals(visibleAtStart ? 0 : 1)
      expect(await c.shown()).deep.equals({ icons: true, line: true })
    })

  it('consumes a hidden fullscreen pointer hold after its revealed controls expire', async function () {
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
    expect((await c.shown()).icons).equals(false)
    await act(async () => {
      open.dispatchEvent(
        new window.MouseEvent('mouseup', { bubbles: true, button: 0 })
      )
      open.dispatchEvent(
        new window.MouseEvent('click', { bubbles: true, detail: 1 })
      )
    })
    expect(c.opened()).equals(0)
    expect(await c.shown()).deep.equals({ icons: true, line: true })
  })

  it('clears keyboard permission when focus leaves before activation', async function () {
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
    expect((await c.shown()).icons).equals(false)
    await act(async () => {
      open.click()
    })
    expect(c.opened()).equals(0)
    expect(await c.shown()).deep.equals({ icons: true, line: true })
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
    expect(await c.shown()).deep.equals({ icons: true, line: true })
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

  it('omits jump to present on recorded video', async function () {
    await card()
    expect(document.querySelector('[data-testid="jumpToPresent"]')).equals(null)
  })

  it('runs each square, away from its icon, and shows the controls above the scrub line together', async function () {
    const c = await card()
    expect(await c.shown()).deep.equals({ icons: false, line: false })
    // Top left: the sound. Near the square's corner, not its icon.
    await c.press(5, 5)
    expect(c.muted).deep.equals([])
    await c.press(5, 5)
    expect(c.muted).deep.equals([false])
    expect(await c.shown()).deep.equals({ icons: true, line: true })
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
    expect(await c.shown()).deep.equals({ icons: true, line: true })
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
    expect((await c.shown()).icons).equals(true)
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 2100))
    })
    expect((await c.shown()).icons).equals(false)
  })

  it('seeks on the bottom row without pausing, with the scrub line and controls showing', async function () {
    const c = await card()
    await c.press(W * 0.5, H * 0.5)
    expect(c.video.paused).equals(false)
    await c.press(W * 0.75, H * 0.9)
    expect(c.video.currentTime).equals(450)
    expect(c.video.paused).equals(false)
    expect(await c.shown()).deep.equals({ icons: true, line: true })
    // A drag along it follows the finger, all controls showing.
    await c.drag(H * 0.95, W * 0.5, W * 0.25)
    expect(c.video.currentTime).equals(150)
    expect(await c.shown()).deep.equals({ icons: true, line: true })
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
    expect(await c.shown()).deep.equals({ icons: true, line: true })
    await hover(W * 0.5, H * 0.9, 1)
    expect(await c.shown()).deep.equals({ icons: true, line: true })
    await hover(W * 0.5, H * 0.9)
    expect(await c.shown()).deep.equals({ icons: true, line: true })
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
    expect((await c.shown()).line).equals(true)
  })

  it('gives its icons the same places as it plays, so they are not drawn again', async function () {
    const c = await card()
    /** The places last given to the icons, and those given before them. */
    const given = (): unknown[] => {
      const icon = document.querySelector(
        '[data-testid="zoneIcon-play_arrow"]'
      )!
      const key = Object.keys(icon).find(name =>
        name.startsWith('__reactFiber$')
      )!
      let fiber = (icon as unknown as Record<string, any>)[key]
      while (fiber.memoizedProps?.icons == null) fiber = fiber.return
      return [fiber, fiber.alternate].flatMap(each =>
        each == null ? [] : [each.memoizedProps.icons]
      )
    }
    const [first] = given()
    for (const sec of [3, 4, 5])
      await act(async () => {
        c.video.currentTime = sec
        c.video.emit('timeupdate')
      })
    expect(given().every(icons => icons === first)).equals(true)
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
    expect(
      W - Number.parseFloat(badge.style.right) + steppedBy(badge)
    ).lessThanOrEqual(Number.parseFloat(icon.style.left))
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

  it('keeps the slow motion badge in one place, beside the full-screen icon’s, with Reduce Motion on', async function () {
    this.timeout(5000)
    const restore = preferMotion(true)
    try {
      await card()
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
      const at = async (ms: number): Promise<number> => {
        await frames(ms)
        const words = [...document.querySelectorAll<HTMLElement>('div')].find(
          node =>
            node.childElementCount === 0 &&
            node.textContent === lstrings.player_slow_mo
        )
        return steppedBy(words!)
      }
      const first = await at(600)
      expect(first).lessThan(0)
      // The icons have gone, and the hold goes on.
      expect(await at(2600)).equals(first)
    } finally {
      restore()
    }
  })

  it('plays slow for as long as fast forward is held, and opens full screen from the top right', async function () {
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

  /** How far in the icons and the scrub line are. */
  const shades = (): [number, number] => [
    Number(
      document.querySelector<HTMLElement>('[data-testid="zoneIcon-replay_10"]')!
        .parentElement!.style.opacity
    ),
    Number(
      document.querySelector<HTMLElement>('[data-testid="gameVideoScrubLine"]')!
        .style.opacity
    )
  ]
  const frames = async (ms: number): Promise<void> => {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, ms))
    })
  }

  it('fades its icons and scrub line in and out together, turned round midway from where they stand', async function () {
    this.timeout(6000)
    const c = await card()
    expect(shades()).deep.equals([0, 0])
    await c.press(W * 0.5, 10)
    await frames(30)
    const [icons, line] = shades()
    expect(icons).greaterThan(0).and.lessThan(1)
    expect(line).equals(icons)
    await frames(FADED_MS)
    expect(shades()).deep.equals([1, 1])
    // Sampled as they go, and as a press midway brings them back.
    let low = 1
    const until = Date.now() + 3000
    while (Date.now() < until) {
      await frames(8)
      const [now, bar] = shades()
      expect(bar).equals(now)
      low = now
      if (now < 1) break
    }
    expect(low).greaterThan(0).and.lessThan(1)
    await c.press(W * 0.5, 10)
    const [turned] = shades()
    expect(turned).greaterThan(0)
    await frames(FADED_MS)
    expect(shades()).deep.equals([1, 1])
  })

  it('acts on a press as soon as the controls are asked for, however far in they are', async function () {
    const c = await card()
    await c.press(5, 5)
    await c.press(5, 5)
    expect(c.muted).deep.equals([false])
    expect(shades()[0]).lessThan(1)
  })

  it('says what a press is about to do before the video plays or pauses, and nothing for the other squares', async function () {
    const said: Array<[boolean, string[]]> = []
    const c = await card(false, plays => {
      said.push([plays, [...c.video.calls]])
    })
    await c.press(W * 0.3, H * 0.3)
    await c.press(W * 0.3, H * 0.3)
    expect(said).deep.equals([
      [true, []],
      [false, ['play']]
    ])
    expect(c.video.calls).deep.equals(['play', 'pause'])
    await c.press(5, 5)
    await c.press(5, H * 0.3)
    await c.press(W * 0.75, H * 0.9)
    await c.press(W * 0.5, 10)
    expect(said).length(2)
  })

  it('turns pause into play, and the sound off into on, in circles that stay', async function () {
    const c = await card()
    await c.press(W * 0.5, 10)
    const circle = (name: string): Element | null =>
      document.querySelector(`[data-testid="zoneIcon-${name}"]`)
    const play = circle('play_arrow')
    const off = circle('volume_off')
    const layers = (node: Element): number =>
      node.firstElementChild!.childElementCount
    await c.press(W * 0.3, H * 0.3)
    expect(circle('pause')).equals(play)
    expect(layers(play!)).equals(2)
    // Not by a press: the video stops by itself.
    await frames(FADED_MS)
    await act(async () => {
      c.video.pause()
    })
    expect(circle('play_arrow')).equals(play)
    expect(layers(play!)).equals(2)
    await c.rerender(false)
    expect(circle('volume_up')).equals(off)
    expect(layers(off!)).equals(2)
    await frames(FADED_MS)
    expect(layers(play!)).equals(1)
    expect(layers(off!)).equals(1)
  })

  it('fades the slow motion badge in as a hold starts, and out with its words still drawn as it lifts', async function () {
    this.timeout(5000)
    await card()
    const layer = document.querySelector('[data-testid="gameVideoZones"]')!
    const hold = async (type: string): Promise<void> => {
      await act(async () => {
        layer.dispatchEvent(
          new window.MouseEvent(type, {
            bubbles: true,
            clientX: W - 5,
            clientY: H * 0.5,
            button: 0,
            buttons: type === 'mouseup' ? 0 : 1
          })
        )
      })
    }
    const words = (): boolean =>
      document.body.textContent?.includes(lstrings.player_slow_mo) === true
    expect(words()).equals(false)
    await hold('mousedown')
    await frames(600)
    expect(words()).equals(true)
    const drawn = drawExits()
    try {
      await hold('mouseup')
      // Going: still there, in words, as it fades.
      expect(words()).equals(true)
    } finally {
      drawn()
    }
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

  it('U20 pauses with a game the app’s absence stopped, and plays on with it at the game’s moment', async function () {
    const server = overlayServer()
    server.timelines.set('v1', wallTimelineOf([[0, OVERLAY_T0]]))
    server.steps.set('g1', [boardStep(OVERLAY_T0 + 500, 1)])
    const client = new TeamStationClient({
      baseUrl: '/api/v1',
      fetch: server.fetch
    })
    const handle = new NativeVideoHandle(() => undefined)
    handle.source = 'https://media.example.test/v1/index.m3u8'
    await render(
      <PlayerSurface
        videoRef={{ current: handle }}
        player={handle}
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
          picture: { x: 0, y: 45, w: 640, h: 270 }
        }}
      >
        <div data-testid="picture" />
      </PlayerSurface>
    )
    await act(async () => {
      handle.handleLoad({
        currentTime: 4,
        duration: 600,
        naturalSize: { width: 1920, height: 1080, orientation: 'landscape' }
      } as unknown as Parameters<typeof handle.handleLoad>[0])
      handle.handleReadyForDisplay()
      await handle.play()
      handle.handlePlaybackState({ isPlaying: true, isSeeking: false })
      handle.handleProgress({
        currentTime: 4,
        playableDuration: 30,
        seekableDuration: 600
      })
    })
    await settle(80)
    await layOutBoards(607, 247)
    await settle(80)
    const played = drawnReel()!.querySelector('video')!
    let paused = false
    Object.defineProperties(played, {
      readyState: { configurable: true, get: () => 4 },
      paused: { configurable: true, get: () => paused }
    })
    played.play = async () => {
      paused = false
    }
    played.pause = () => {
      paused = true
    }
    await act(async () => {
      handle.appLeft(true)
      handle.handlePlaybackState({ isPlaying: false, isSeeking: false })
    })
    await settle(80)
    expect(paused, 'stopped with the game').equals(true)
    const stoppedAt = handle.currentTime
    // As if it had been carried on by the time away.
    played.currentTime = 9
    await act(async () => {
      handle.appReturned()
    })
    await settle(80)
    expect(paused, 'playing with it again').equals(false)
    expect(handle.currentTime).within(stoppedAt, stoppedAt + 1)
    // The reel starts a second into the game.
    expect(played.currentTime).closeTo(handle.currentTime - 1, 0.35)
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

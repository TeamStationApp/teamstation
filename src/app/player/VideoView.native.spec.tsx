import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { AppState, type AppStateStatus, Platform } from 'react-native'

import { drawnVideos } from '../../test/stubs/reactNativeVideo'
import type { NativeVideoHandle } from './nativeVideoHandle'
import { VideoView } from './VideoView.native'

let root: Root | undefined

afterEach(async function () {
  await act(async () => {
    root?.unmount()
  })
  root = undefined
  document.body.replaceChildren()
})

/** Renders `VideoView.native`, the same root each time, as a re-render. */
async function show(
  props: Partial<React.ComponentProps<typeof VideoView>>
): Promise<void> {
  if (root == null) {
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  }
  await act(async () => {
    root!.render(
      <VideoView
        source="https://media.example.test/v1/index.m3u8"
        onHandle={() => undefined}
        {...props}
      />
    )
  })
}

/** What `VideoView.native` handed the phone's player. */
async function handed(
  props: Partial<React.ComponentProps<typeof VideoView>>
): Promise<Record<string, unknown>> {
  await show(props)
  const node = document.querySelector('[data-video-props]')!
  return JSON.parse(node.getAttribute('data-video-props')!) as Record<
    string,
    unknown
  >
}

describe("the phone's picture and its audio session (U33a)", function () {
  it('requests direct transport updates only for iOS grid cameras', async function () {
    const original = Object.getOwnPropertyDescriptor(Platform, 'OS')!
    try {
      Object.defineProperty(Platform, 'OS', { ...original, value: 'ios' })
      expect(
        (await handed({ gridTransport: true })).teamstationGridCrawlRate
      ).equals(0.25)
      expect((await handed({})).teamstationGridCrawlRate).equals(undefined)
      Object.defineProperty(Platform, 'OS', { ...original, value: 'android' })
      expect(
        (await handed({ gridTransport: true })).teamstationGridCrawlRate
      ).equals(undefined)
    } finally {
      Object.defineProperty(Platform, 'OS', original)
    }
  })
  it('keeps the exact restored speed while a same-frame tap commits its pause', async function () {
    let tile: Parameters<
      React.ComponentProps<typeof VideoView>['onHandle']
    >[0] = null
    const onHandle: React.ComponentProps<
      typeof VideoView
    >['onHandle'] = next => {
      tile = next
    }
    await show({ onHandle, gridTransport: true })
    const handle = tile as NonNullable<Parameters<typeof onHandle>[0]> | null
    if (handle == null) throw new Error('missing tile handle')
    await act(async () => {
      handle.playbackRate = 1.02
      await handle.play()
    })
    const holding = await handed({
      onHandle,
      gridTransport: true,
      deferGridRelease: true
    })
    expect(holding.rate).equals(0.25)
    expect(holding.muted).equals(true)
    expect(handle.playbackRate).equals(1.02)
    await act(async () => {
      handle.pause()
    })
    const paused = await handed({
      onHandle,
      gridTransport: true,
      deferGridRelease: true
    })
    expect(paused.paused).equals(true)
    expect(paused.rate).equals(0.25)
    const settled = await handed({
      onHandle,
      gridTransport: true,
      deferGridRelease: false
    })
    expect(settled.paused).equals(true)
    expect(settled.rate).equals(1.02)
  })
  it('takes the session through the silent switch when primary, with no controls', async function () {
    const props = await handed({ controls: false, primary: true })
    expect(props.controls).equals(false)
    expect(props.disableFocus).equals(false)
    expect(props.ignoreSilentSwitch).equals('ignore')
    // The app's own live pill, never ExoPlayer's badge as well.
    expect(props.controlsStyles).deep.equals({ hideLiveBadge: true })
  })

  it('leaves the session alone, obeying the switch, when not', async function () {
    const props = await handed({ controls: false, primary: false })
    expect(props.disableFocus).equals(true)
    expect(props.ignoreSilentSwitch).equals('obey')
    // A card's preview, which says neither, is not primary.
    const preview = await handed({})
    expect(preview.disableFocus).equals(true)
  })
})

describe("the phone's picture with no source (issue 317)", function () {
  it('releases the player for no source and keeps the handle, then takes the address again', async function () {
    const handles: unknown[] = []
    const onHandle = (handle: unknown): void => {
      handles.push(handle)
    }
    const first = await handed({ onHandle })
    expect(first.source).deep.include({
      uri: 'https://media.example.test/v1/index.m3u8'
    })
    const kept = handles.at(-1)
    expect(kept).not.equals(null)

    await show({ onHandle, source: null })
    expect(document.querySelector('[data-video-props]')).equals(null)
    expect(handles).not.includes(null)

    const again = await handed({ onHandle })
    expect(again.source).deep.equals(first.source)
    expect(handles.at(-1)).equals(kept)
  })
})

describe("the phone's picture and its buffer (U33a)", function () {
  it('loads half a minute ahead, alone or as a tile', async function () {
    expect((await handed({})).preferredForwardBufferDuration).equals(30)
    const tile = await handed({
      buffer: { aheadSec: 30, startSec: 5, behindSec: 20, heapShare: 0.15 }
    })
    expect(tile.preferredForwardBufferDuration).equals(30)
    expect(tile.bufferingStrategy).equals('DependingOnMemory')
  })
})

describe("the phone's picture and its volume (U27)", function () {
  it('hands the handle’s volume to the player, full until one is set', async function () {
    let handle: { volume: number } | undefined
    const onHandle = (given: unknown): void => {
      handle = given as { volume: number }
    }
    expect((await handed({ onHandle })).volume).equals(1)
    expect(handle?.volume).equals(1)
    await act(async () => {
      handle!.volume = 0.2
    })
    expect((await handed({ onHandle })).volume).equals(0.2)
  })
})

describe("the phone's picture opened at a moment", function () {
  const V1 = 'https://media.example.test/v1/index.m3u8'
  const V2 = 'https://media.example.test/v2/index.m3u8'
  const V3 = 'https://media.example.test/v3/index.m3u8'

  /** Renders on `os`, putting `Platform.OS` back after. */
  async function on<T>(os: string, run: () => Promise<T>): Promise<T> {
    const original = Object.getOwnPropertyDescriptor(Platform, 'OS')!
    try {
      Object.defineProperty(Platform, 'OS', { ...original, value: os })
      return await run()
    } finally {
      Object.defineProperty(Platform, 'OS', original)
    }
  }

  /** The source object the last drawn player was handed. */
  function drawnSource(): Record<string, unknown> {
    return drawnVideos.at(-1)!.props.source as Record<string, unknown>
  }

  it('on Android, opens each address at the moment it came with, kept for that address', async function () {
    let handle: NativeVideoHandle | null = null
    const onHandle = (given: unknown): void => {
      handle = given as NativeVideoHandle | null
    }
    await on('android', async () => {
      await show({ onHandle, source: V1, openAtSec: 30 })
      const first = drawnSource()
      expect(first.startPosition).equals(30_000)
      expect(handle!.opening).equals(30)
      expect(handle!.currentTime).equals(30)

      // The caller clears its resume once restored: the same object, so
      // ExoPlayer is not handed a new source.
      await show({ onHandle, source: V1, openAtSec: undefined })
      expect(drawnSource()).equals(first)
      expect(drawnSource().startPosition).equals(30_000)
      expect(handle!.opening).equals(30)

      await show({ onHandle, source: V2, openAtSec: 45 })
      expect(drawnSource().startPosition).equals(45_000)
      expect(handle!.opening).equals(45)
      expect(handle!.currentTime).equals(45)

      await show({ onHandle, source: V3 })
      expect(drawnSource()).not.have.property('startPosition')
      expect(handle!.opening).equals(null)
      expect(handle!.currentTime).equals(0)
    })
  })

  it('on iOS, opens at the start and leaves the restore to seek', async function () {
    let handle: NativeVideoHandle | null = null
    const onHandle = (given: unknown): void => {
      handle = given as NativeVideoHandle | null
    }
    await on('ios', async () => {
      await show({ onHandle, source: V1, openAtSec: 30 })
      expect(drawnSource()).not.have.property('startPosition')
      expect(handle!.opening).equals(null)
      expect(handle!.currentTime).equals(0)
    })
  })
})

describe("the phone's picture and the app's absence (U13)", function () {
  // Saved for restoration; it is never called unbound.
  // eslint-disable-next-line @typescript-eslint/unbound-method
  const addEventListener = AppState.addEventListener
  const currentState = Object.getOwnPropertyDescriptor(AppState, 'currentState')
  let listeners: Array<(state: AppStateStatus) => void> = []

  const appIs = (value: AppStateStatus): void => {
    Object.defineProperty(AppState, 'currentState', {
      configurable: true,
      value
    })
  }
  const becomes = async (value: AppStateStatus): Promise<void> => {
    appIs(value)
    await act(async () => {
      for (const listener of [...listeners]) listener(value)
    })
  }

  beforeEach(function () {
    listeners = []
    appIs('active')
    AppState.addEventListener = ((
      kind: string,
      listener: (state: AppStateStatus) => void
    ) => {
      expect(kind).equals('change')
      listeners.push(listener)
      return {
        remove: () => {
          listeners = listeners.filter(held => held !== listener)
        }
      }
    }) as typeof AppState.addEventListener
  })
  afterEach(function () {
    AppState.addEventListener = addEventListener
    if (currentState != null)
      Object.defineProperty(AppState, 'currentState', currentState)
    else Reflect.deleteProperty(AppState, 'currentState')
  })

  let handle: NativeVideoHandle | null = null
  const onHandle = (given: unknown): void => {
    handle = given as NativeVideoHandle | null
  }

  it('hands the player its play again on the return, after a stop reported while away', async function () {
    await show({ onHandle })
    await act(async () => {
      await handle!.play()
    })
    expect(listeners).has.length(1)
    await becomes('inactive')
    expect(handle!.interrupted).equals(true)
    await becomes('background')
    await act(async () => {
      handle!.handlePlaybackState({ isPlaying: false, isSeeking: false })
    })
    expect((await handed({ onHandle })).paused).equals(true)
    await becomes('active')
    expect((await handed({ onHandle })).paused).equals(false)
    expect(drawnVideos.at(-1)!.calls.map(call => call.name)).deep.equals([
      'resume'
    ])
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    expect(listeners).has.length(0)
  })

  it('tells a handle mounted while away that the app has left, before it is played', async function () {
    appIs('background')
    await show({ onHandle })
    await act(async () => {
      await handle!.play()
    })
    expect(handle!.paused).equals(true)
    expect(handle!.interrupted).equals(true)
    await becomes('active')
    expect(handle!.paused).equals(false)
  })

  it('leaves only a grid’s tile to its grid', async function () {
    await show({ onHandle })
    expect(handle!.playsOnReturn).equals(true)
    await show({ onHandle, gridTransport: true })
    expect(handle!.playsOnReturn).equals(false)
  })

  it('tells the handle when the picture goes to another screen and back', async function () {
    await show({ onHandle })
    const change = drawnVideos.at(-1)!.props
      .onExternalPlaybackChange as (event: {
      isExternalPlaybackActive: boolean
    }) => void
    change({ isExternalPlaybackActive: true })
    expect(handle!.external).equals(true)
    change({ isExternalPlaybackActive: false })
    expect(handle!.external).equals(false)
  })

  it('tells the handle of a lost audio route, and whether AVPlayer has a picture', async function () {
    await show({ onHandle })
    await act(async () => {
      await handle!.play()
    })
    const pictures: string[] = []
    handle!.addEventListener('canplay', () => pictures.push('canplay'))
    const player = drawnVideos.at(-1)!.props as {
      onAudioBecomingNoisy: () => void
      onReadyForDisplay: (data?: { isReadyForDisplay: boolean }) => void
    }
    player.onReadyForDisplay({ isReadyForDisplay: false })
    expect(pictures).deep.equals([])
    player.onReadyForDisplay({ isReadyForDisplay: true })
    expect(pictures).deep.equals(['canplay'])

    await becomes('inactive')
    await act(async () => {
      player.onAudioBecomingNoisy()
      handle!.handlePlaybackState({ isPlaying: false, isSeeking: false })
    })
    await becomes('active')
    expect(handle!.paused).equals(true)
  })
})

describe("the phone tile's start, restart and refill", function () {
  const TILE = {
    aheadSec: 30,
    startSec: 2,
    rebufferSec: 5,
    behindSec: 20,
    heapShare: 0.15
  }

  /** Renders on `os`, putting `Platform.OS` back after. */
  async function on<T>(os: string, run: () => Promise<T>): Promise<T> {
    const original = Object.getOwnPropertyDescriptor(Platform, 'OS')!
    try {
      Object.defineProperty(Platform, 'OS', { ...original, value: os })
      return await run()
    } finally {
      Object.defineProperty(Platform, 'OS', original)
    }
  }

  /** The source object the last drawn player was handed. */
  function drawnSource(): Record<string, unknown> {
    return drawnVideos.at(-1)!.props.source as Record<string, unknown>
  }

  function drawnConfig(): Record<string, unknown> {
    return drawnSource().bufferConfig as Record<string, unknown>
  }

  it('on Android, tells the player both numbers and the handle the difference', async function () {
    let handle: NativeVideoHandle | null = null
    const onHandle = (given: unknown): void => {
      handle = given as NativeVideoHandle | null
    }
    await on('android', async () => {
      await show({ onHandle, buffer: TILE })
      expect(drawnConfig()).deep.include({
        bufferForPlaybackMs: 2000,
        bufferForPlaybackAfterRebufferMs: 5000
      })
      expect(handle!.refillSec).equals(3)
      const first = drawnSource()

      // The same numbers keep the same source; a new restart is a new one.
      await show({ onHandle, buffer: { ...TILE } })
      expect(drawnSource()).equals(first)
      await show({ onHandle, buffer: { ...TILE, rebufferSec: 6 } })
      expect(drawnSource()).not.equals(first)
      expect(drawnConfig().bufferForPlaybackAfterRebufferMs).equals(6000)
      expect(handle!.refillSec).equals(4)

      // With no buffer the player keeps its own and nothing is refilled.
      await show({ onHandle })
      expect(handle!.refillSec).equals(0)
      expect(drawnConfig()).not.have.property('bufferForPlaybackMs')
      expect(drawnConfig()).not.have.property(
        'bufferForPlaybackAfterRebufferMs'
      )
    })
  })

  it('on iOS, refills nothing', async function () {
    let handle: NativeVideoHandle | null = null
    const onHandle = (given: unknown): void => {
      handle = given as NativeVideoHandle | null
    }
    await on('ios', async () => {
      await show({ onHandle, buffer: TILE })
      expect(handle!.refillSec).equals(0)
    })
  })
})

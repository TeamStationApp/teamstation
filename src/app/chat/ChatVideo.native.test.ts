import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act, useImperativeHandle } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import type { ChatPlayer, ChatVideoProps } from './chatVideoProps'

/**
 * The phone's video twin, as a phone loads it: `react-native-video`, the
 * theme and what surrounds it are replaced in the module cache, so what it
 * asks the player for is read as the player is given it.
 */
const video = require.resolve('react-native-video')
const native = require.resolve('react-native')
const sceneModule = require.resolve('../components/sceneShown')
const heldModule = require.resolve('./HeldContent')
const twin = require.resolve('./ChatVideo.native')
const replaced = [video, native, sceneModule, heldModule, twin]

interface PlayerProps {
  accessibilityLabel: string
  source: { uri: string; startPosition?: number }
  controls: boolean
  paused: boolean
  resizeMode: string
  style: Record<string, unknown>
  onProgress: (event: { currentTime: number }) => void
  onPlaybackStateChanged: (event: { isPlaying: boolean }) => void
  onFullscreenPlayerWillPresent: () => void
  onFullscreenPlayerDidDismiss: () => void
  onPictureInPictureStatusChanged: (event: { isActive: boolean }) => void
  onReadyForDisplay: () => void
  onLoad: (event: {
    naturalSize: { width: number; height: number; orientation: string }
  }) => void
  onError: () => void
}

function cached(path: string, exports: unknown): void {
  require.cache[path] = {
    id: path,
    filename: path,
    loaded: true,
    exports
  } as unknown as NodeJS.Module
}
const later = async (ms: number): Promise<void> => {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, ms))
  })
}

describe('an opened chat video on a phone', function () {
  const saved = new Map<string, NodeJS.Module | undefined>()
  let root: Root | undefined
  let scene = true
  let held = false
  /** The player on show; none while there is none. */
  let player: PlayerProps | undefined
  let calls: string[] = []
  let states: Array<(state: string) => void> = []
  const app = {
    currentState: 'active',
    addEventListener: (_name: string, hear: (state: string) => void) => {
      states.push(hear)
      return {
        remove: () => {
          states = states.filter(each => each !== hear)
        }
      }
    }
  }

  beforeEach(function () {
    for (const path of replaced) saved.set(path, require.cache[path])
    Reflect.deleteProperty(require.cache, twin)
    scene = true
    held = false
    player = undefined
    calls = []
    states = []
    app.currentState = 'active'
  })
  afterEach(async function () {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    for (const [path, module] of saved)
      if (module == null) Reflect.deleteProperty(require.cache, path)
      else require.cache[path] = module
  })

  function Video(
    props: PlayerProps & { ref: React.Ref<Record<string, () => void>> }
  ): null {
    const { ref, ...given } = props
    player = given
    useImperativeHandle(ref, () => ({
      pause: () => calls.push('pause'),
      resume: () => calls.push('resume'),
      dismissFullscreenPlayer: () => calls.push('leave full screen'),
      exitPictureInPicture: () => calls.push('leave window')
    }))
    React.useEffect(
      () => () => {
        player = undefined
        calls.push('gone')
      },
      []
    )
    return null
  }
  let draw: (props?: Partial<ChatVideoProps>) => Promise<void>
  async function shown(os: 'ios' | 'android'): Promise<void> {
    cached(video, { __esModule: true, default: Video })
    cached(native, { AppState: app, Platform: { OS: os } })
    cached(sceneModule, { useSceneShown: () => scene })
    cached(heldModule, { useHeldShown: () => !held })
    const { ChatVideo } = require('./ChatVideo.native') as {
      ChatVideo: (props: ChatVideoProps) => React.ReactElement
    }
    root = createRoot(document.createElement('div'))
    draw = async (props = {}) => {
      await act(async () => {
        root!.render(
          React.createElement(ChatVideo, {
            uri: 'file:///cache/chat/att_1.mp4',
            width: 320,
            height: 180,
            label: 'Video from Blair B',
            ...props
          })
        )
      })
    }
    await draw()
  }
  const report = async (isPlaying: boolean, at = 0): Promise<void> => {
    await act(async () => {
      player!.onProgress({ currentTime: at })
      player!.onPlaybackStateChanged({ isPlaying })
    })
  }
  const go = async (state: 'active' | 'background'): Promise<void> => {
    await act(async () => {
      app.currentState = state
      for (const hear of states) hear(state)
    })
  }
  const hide = async (
    now: boolean,
    props?: Partial<ChatVideoProps>
  ): Promise<void> => {
    held = now
    await draw(props)
  }

  it('plays the decrypted cache file in the platform player, contained in its box', async function () {
    await shown('ios')
    expect(player).deep.include({
      accessibilityLabel: 'Video from Blair B',
      source: { uri: 'file:///cache/chat/att_1.mp4' },
      controls: true,
      paused: false,
      resizeMode: 'contain',
      style: { width: 320, height: 180 }
    })
  })

  it('pauses while a screen covers the chat', async function () {
    await shown('ios')
    await report(true)
    scene = false
    await draw()
    expect(player!.paused).equals(true)
    // The pause that brings is not the person's.
    await report(false)
    await later(320)
    scene = true
    await draw()
    expect(player!.paused).equals(false)
  })

  for (const how of ['hidden', 'stopped'] as const)
    it(`is paused and gone in the commit that finds it ${how}, on an iPhone`, async function () {
      await shown('ios')
      await report(true, 9)
      if (how === 'hidden') await hide(true)
      else await draw({ stopped: true })
      expect(calls).deep.equals(['pause', 'leave window', 'gone'])
      expect(player).equals(undefined)
      await hide(false)
      expect(player!.source.startPosition).equals(9000)
      expect(player!.paused).equals(false)
    })

  it('stays paused when the person had paused it', async function () {
    await shown('ios')
    await report(true, 4)
    await report(false, 5)
    await later(320)
    await hide(true)
    await hide(false)
    expect(player!.paused).equals(true)
    // The person's own Play reaches it again.
    await report(true)
    expect(player!.paused).equals(false)
  })

  it('makes no player while hidden, and plays once it shows', async function () {
    held = true
    await shown('android')
    expect(player).equals(undefined)
    await hide(false)
    expect(player!.paused).equals(false)
  })

  it('waits for Android’s full screen to close, a moment at most', async function () {
    await shown('android')
    await report(true)
    await hide(true)
    expect(calls, 'not in full screen').deep.equals([
      'pause',
      'leave window',
      'gone'
    ])
    for (const answers of [true, false]) {
      await hide(false)
      calls = []
      await act(async () => {
        player!.onFullscreenPlayerWillPresent()
      })
      await hide(true)
      expect(calls).deep.equals(['pause', 'leave window', 'leave full screen'])
      if (answers)
        await act(async () => {
          player!.onFullscreenPlayerDidDismiss()
        })
      else {
        await later(150)
        expect(calls).not.includes('gone')
        await later(200)
      }
      expect(calls.at(-1)).equals('gone')
    }
    // On show again before it had gone, it is made anew.
    await hide(false)
    await act(async () => {
      player!.onFullscreenPlayerWillPresent()
    })
    await hide(true)
    await hide(false)
    calls = []
    await later(350)
    expect(calls).deep.equals(['gone'])
    expect(player).not.equals(undefined)
  })

  it('stays paused after the background when the person had paused it, on Android', async function () {
    await shown('android')
    await report(true, 3)
    await report(false, 3)
    await later(320)
    await go('background')
    expect(calls).deep.equals(['pause'])
    await go('active')
    expect(calls).deep.equals(['pause'])
    // What the library reports on the way back is not the person's either.
    await hide(true)
    await hide(false)
    expect(player!.paused).equals(true)
  })

  it('plays on after the background, though the library had stopped it just before', async function () {
    await shown('android')
    await report(true, 3)
    await report(false, 3)
    await go('background')
    await report(false, 3)
    await go('active')
    expect(calls).deep.equals(['pause', 'resume'])
  })

  it('plays after a hold that began in the background', async function () {
    await shown('android')
    await report(true, 3)
    await go('background')
    await hide(true)
    await go('active')
    expect(calls).not.includes('resume')
    await hide(false)
    expect(player!.paused).equals(false)
    expect(player!.source.startPosition).equals(3000)
  })

  it('waits for the return when the hold ends in the background', async function () {
    await shown('android')
    await report(true, 3)
    await go('background')
    await hide(true)
    await hide(false)
    expect(player!.paused).equals(true)
    await go('active')
    expect(calls.at(-1)).equals('resume')
  })

  it('leaves a video in a window of its own alone', async function () {
    await shown('android')
    await report(true, 3)
    await act(async () => {
      player!.onPictureInPictureStatusChanged({ isActive: true })
    })
    await go('background')
    await go('active')
    expect(calls).deep.equals([])
    // Told of the window only after the app had left.
    await act(async () => {
      player!.onPictureInPictureStatusChanged({ isActive: false })
    })
    await go('background')
    await act(async () => {
      player!.onPictureInPictureStatusChanged({ isActive: true })
    })
    expect(calls).deep.equals(['pause', 'resume'])
  })

  it('tells of its first frame, of a failure and of its own full screen', async function () {
    await shown('android')
    const told: unknown[] = []
    await draw({
      onShows: () => told.push('shows'),
      onError: () => told.push('error'),
      onFullscreen: full => told.push(full)
    })
    player!.onReadyForDisplay()
    player!.onError()
    player!.onFullscreenPlayerWillPresent()
    player!.onFullscreenPlayerDidDismiss()
    expect(told).deep.equals(['shows', 'error', true, false])
  })

  it('tells the size of its picture, the way it stands', async function () {
    await shown('ios')
    const told: unknown[] = []
    await draw({ onSize: size => told.push(size) })
    for (const [width, height, orientation] of [
      [640, 360, 'landscape'],
      [1920, 1080, 'portrait'],
      [1080, 1920, 'portrait'],
      [0, 0, 'landscape']
    ] as const)
      player!.onLoad({ naturalSize: { width, height, orientation } })
    expect(told).deep.equals([
      { width: 640, height: 360 },
      { width: 1080, height: 1920 },
      { width: 1080, height: 1920 }
    ])
  })

  describe('as the viewer stops it', function () {
    const own = React.createRef<ChatPlayer>()
    async function playing(os: 'ios' | 'android'): Promise<void> {
      await shown(os)
      await draw({ player: own })
      await report(true, 3)
      calls = []
    }
    const closed = async (plays: boolean): Promise<void> => {
      await act(async () => {
        own.current!.sheetClosed(plays)
      })
    }

    it('is told to pause before every sheet, and plays on after it only if it was playing', async function () {
      await playing('android')
      await report(false, 4)
      await later(320)
      own.current!.pauseForSheet()
      await closed(true)
      expect(calls, 'paused by its own controls').deep.equals(['pause'])
      // Played by its controls since, it is told again.
      await report(true, 4)
      own.current!.pauseForSheet()
      await report(false, 4)
      await later(320)
      // The app is behind the sheet, or behind another one chosen in it.
      await go('background')
      await go('active')
      expect(calls).deep.equals(['pause', 'pause'])
      await closed(true)
      expect(calls).deep.equals(['pause', 'pause', 'resume'])
      await closed(true)
      expect(calls, 'one sheet, one end').has.length(3)
    })

    it('stays stopped when it may not play on', async function () {
      await playing('ios')
      own.current!.pauseForSheet()
      await closed(false)
      await hide(true, { player: own })
      await hide(false, { player: own })
      expect(calls).not.includes('resume')
      expect(player!.paused).equals(true)
    })

    it('counts as playing through a hold under the sheet', async function () {
      for (const over of ['the hold first', 'the sheet first']) {
        await playing('ios')
        own.current!.pauseForSheet()
        await hide(true, { player: own })
        expect(player).equals(undefined)
        if (over === 'the hold first') {
          await hide(false, { player: own })
          expect(player!.paused, over).equals(true)
          await closed(true)
        } else {
          await closed(true)
          expect(player, over).equals(undefined)
          await hide(false, { player: own })
        }
        expect(player!.paused, over).equals(false)
        expect(player!.source.startPosition).equals(3000)
        await act(async () => {
          root?.unmount()
        })
      }
    })

    it('is told to pause each time its page is left', async function () {
      await playing('ios')
      own.current!.pause()
      await report(false)
      await report(true)
      own.current!.pause()
      expect(calls).deep.equals(['pause', 'pause'])
      await hide(true, { player: own })
      await hide(false, { player: own })
      expect(player!.paused).equals(true)
    })
  })

  it('asks nothing of an iPhone’s player as the app leaves', async function () {
    await shown('ios')
    await report(true)
    await go('background')
    await go('active')
    expect(calls).deep.equals([])
  })
})

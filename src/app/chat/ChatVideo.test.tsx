import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { CoverableScene, coverAndReveal } from '../../test/coverableScene'
import { ThemeProvider } from '../theme/ThemeContext'
import { chatHold } from './chatHold'
import { ChatVideo } from './ChatVideo'
import type { ChatPlayer } from './chatVideoProps'
import { HeldContent } from './HeldContent'

describe('an opened chat video under a pushed screen', function () {
  let root: Root | undefined
  const proto = window.HTMLMediaElement.prototype
  const pause = Object.getOwnPropertyDescriptor(proto, 'pause')!
  const play = Object.getOwnPropertyDescriptor(proto, 'play')!
  const paused = Object.getOwnPropertyDescriptor(proto, 'paused')!
  afterEach(async function () {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    Object.defineProperty(proto, 'pause', pause)
    Object.defineProperty(proto, 'play', play)
    Object.defineProperty(proto, 'paused', paused)
  })

  async function drawn(playing: boolean): Promise<string[]> {
    const calls: string[] = []
    Object.defineProperty(proto, 'paused', {
      configurable: true,
      get: () => !playing
    })
    Object.defineProperty(proto, 'pause', {
      configurable: true,
      value: () => {
        calls.push('pause')
      }
    })
    Object.defineProperty(proto, 'play', {
      configurable: true,
      value: async () => {
        calls.push('play')
      }
    })
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <CoverableScene>
            <ChatVideo uri="blob:clip" label="Clip" width={320} height={180} />
          </CoverableScene>
        </ThemeProvider>
      )
    })
    return calls
  }

  it('pauses while covered, and plays again on coming back', async function () {
    const calls = await drawn(true)
    calls.length = 0
    await coverAndReveal()
    expect(calls).deep.equals(['pause', 'play'])
  })

  it('leaves a video the person had paused paused', async function () {
    const calls = await drawn(false)
    calls.length = 0
    await coverAndReveal()
    expect(calls).deep.equals(['pause'])
  })
})

describe('an opened chat video that is hidden or closed', function () {
  let root: Root | undefined
  let undo: Array<() => void> = []
  const put = (
    target: object,
    key: string,
    descriptor: PropertyDescriptor
  ): void => {
    const before = Object.getOwnPropertyDescriptor(target, key)
    Object.defineProperty(target, key, { configurable: true, ...descriptor })
    undo.push(() => {
      if (before == null) Reflect.deleteProperty(target, key)
      else Object.defineProperty(target, key, before)
    })
  }
  afterEach(async function () {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    for (const each of undo.reverse()) each()
    undo = []
  })

  /** A page whose videos play and pause as they are told. */
  function player(): {
    calls: string[]
    show: (shown: boolean, stopped?: boolean) => Promise<void>
    node: () => HTMLVideoElement | null
  } {
    const calls: string[] = []
    const proto = window.HTMLMediaElement.prototype
    const playing = new WeakSet<object>()
    put(proto, 'paused', {
      get(this: object) {
        return !playing.has(this)
      }
    })
    put(proto, 'play', {
      async value(this: HTMLVideoElement) {
        calls.push(`play ${this.currentTime}`)
        playing.add(this)
        this.dispatchEvent(new window.Event('play'))
      }
    })
    put(proto, 'pause', {
      value(this: object) {
        calls.push('pause')
        playing.delete(this)
      }
    })
    put(proto, 'load', {
      value(this: HTMLVideoElement) {
        calls.push(`load ${this.getAttribute('src') ?? 'nothing'}`)
      }
    })
    let doubt: number | undefined = 1
    let hear = (): void => {}
    const hold = chatHold(
      {
        doubtOf: () => doubt,
        subscribe: listener => {
          hear = () => {
            listener({ type: 'conversations' })
          }
          return () => {}
        }
      },
      'cnv_1',
      () => true
    )
    const host = document.createElement('div')
    document.body.appendChild(host)
    undo.push(() => {
      host.remove()
    })
    return {
      calls,
      node: () => host.querySelector('video'),
      show: async (shown, stopped = false) => {
        doubt = shown ? 1 : undefined
        root ??= createRoot(host)
        await act(async () => {
          hear()
          root!.render(
            <ThemeProvider>
              <HeldContent hold={hold} from={1}>
                <ChatVideo
                  uri="blob:clip"
                  label="Clip"
                  width={320}
                  height={180}
                  stopped={stopped}
                />
              </HeldContent>
            </ThemeProvider>
          )
        })
      }
    }
  }
  const begin = async (node: HTMLVideoElement, at = 0): Promise<void> => {
    await act(async () => {
      await node.play()
    })
    node.currentTime = at
  }

  for (const how of ['hidden', 'stopped'] as const)
    for (const where of ['the page', 'full screen', 'a window'] as const)
      it(`is out at once when ${how}, also from ${where}`, async function () {
        const page = player()
        await page.show(true)
        const node = page.node()!
        await begin(node, 12)
        put(node, 'currentTime', { value: 12, writable: true })
        const left: string[] = []
        if (where === 'full screen') {
          put(document, 'fullscreenElement', { get: () => node })
          // The browser may refuse, or never answer: nothing waits for it.
          put(document, 'exitFullscreen', {
            value: async () => {
              left.push(page.calls.join())
              if (how === 'hidden') throw new Error('Not in full screen')
              await new Promise(() => {})
            }
          })
        }
        if (where === 'a window') {
          put(document, 'pictureInPictureElement', { get: () => node })
          put(document, 'exitPictureInPicture', {
            value: async () => {
              left.push(page.calls.join())
            }
          })
        }
        page.calls.length = 0
        await page.show(how !== 'hidden', how === 'stopped')
        expect(page.calls).deep.equals(['pause', 'load nothing'])
        if (where !== 'the page') expect(left).deep.equals(['pause'])
        expect(page.node()).equals(null)
        // On show again, it goes on from where it was, in the element that the
        // tap has unlocked.
        page.calls.length = 0
        await page.show(true)
        expect(page.node()).equals(node)
        expect(page.calls).deep.equals(['play 12'])
      })

  it('leaves an iPhone’s own full screen and window', async function () {
    const page = player()
    await page.show(true)
    const node = page.node()!
    const left: string[] = []
    Object.assign(node, {
      webkitDisplayingFullscreen: true,
      webkitExitFullscreen: () => left.push('full screen'),
      webkitPresentationMode: 'picture-in-picture',
      webkitSetPresentationMode: (mode: string) => left.push(mode)
    })
    await page.show(false)
    expect(left).deep.equals(['full screen', 'inline'])
  })

  it('stays paused when the person had paused it', async function () {
    const page = player()
    await page.show(true)
    const node = page.node()!
    await begin(node)
    node.pause()
    await page.show(false)
    page.calls.length = 0
    await page.show(true)
    expect(page.node()).not.equals(null)
    expect(page.calls).deep.equals([])
  })

  it('makes no player while hidden, and plays one that had not begun', async function () {
    const page = player()
    await page.show(false)
    expect(page.node()).equals(null)
    await page.show(true)
    expect(page.calls).deep.equals(['play 0'])
  })

  it('plays in the element the tap made, tells of its first frame, and of a browser that will not play it', async function () {
    const page = player()
    await page.show(true)
    const told: string[] = []
    const made = document.createElement('video')
    const show = async (uri: string): Promise<void> => {
      await act(async () => {
        root!.render(
          <ThemeProvider>
            <ChatVideo
              key={uri}
              uri={uri}
              label="Clip"
              width={320}
              height={180}
              element={made}
              onShows={() => told.push('shows')}
              onError={() => told.push('error')}
            />
          </ThemeProvider>
        )
      })
    }
    await show('blob:one')
    expect(page.node()).equals(made)
    expect(made.getAttribute('src')).equals('blob:one')
    expect(made.controls).equals(true)
    made.dispatchEvent(new window.Event('loadeddata'))
    expect(told).deep.equals(['shows'])
    made.dispatchEvent(new window.Event('error'))
    expect(told).deep.equals(['shows', 'error'])
    for (const [name, heard] of [
      ['NotAllowedError', ['error']],
      // Stopped before it began, which is no failure.
      ['AbortError', []]
    ] as const) {
      told.length = 0
      put(window.HTMLMediaElement.prototype, 'play', {
        value: async () => {
          throw Object.assign(new Error('refused'), { name })
        }
      })
      await show('blob:' + name)
      expect(told, name).deep.equals(heard)
    }
  })

  it('stays where it is once its page is left', async function () {
    const page = player()
    const own = React.createRef<ChatPlayer>()
    await page.show(true)
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <ChatVideo uri="b" label="C" width={1} height={1} player={own} />
        </ThemeProvider>
      )
    })
    page.calls.length = 0
    own.current!.pause()
    own.current!.pauseForSheet()
    own.current!.sheetClosed(true)
    expect(page.calls).deep.equals(['pause'])
  })
})

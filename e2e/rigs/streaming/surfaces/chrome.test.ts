import { expect } from 'chai'
import { describe, it } from 'mocha'
import { PNG } from 'pngjs'
import { runInNewContext } from 'vm'

import { BlockedError } from '../../../core/result'
import { drawnPicture } from '../clockReader.test'
import {
  BROWSER_HEVC_GAP,
  ChromeSurface,
  clocksFromFrames,
  compareReads,
  FRAME_SCRIPT,
  pageBlock,
  type PageRead,
  parsePageRead,
  PLAYBACK_SCRIPT,
  type PlaybackRead,
  READ_SCRIPT,
  topControlScript
} from './chrome'
import { type Call, fakeDevice, noSleep } from './fakes.test'

function read(
  overrides: Partial<Record<string, Partial<PageRead['tiles'][number]>>> = {},
  extra: Partial<PageRead> = {}
): PageRead {
  const tile = (
    angle: string,
    currentTime: number,
    frames: number
  ): PageRead['tiles'][number] => ({
    angle,
    currentTime,
    paused: false,
    readyState: 4,
    seeking: false,
    frames,
    notice: null as string | null,
    rect: {
      x: angle === 'PhoneB' ? 720 : 0,
      y: angle === 'Synthetic' ? 405 : 0,
      width: 720,
      height: 405
    },
    ...overrides[angle]
  })
  return {
    tiles: [
      tile('PhoneA', 10, 300),
      tile('PhoneB', 10, 300),
      tile('Synthetic', 10, 300)
    ],
    viewport: { width: 1440, height: 900 },
    bar: {
      now: 30,
      max: 120,
      rect: { x: 100, y: 600, width: 1000, height: 24 }
    },
    visible: true,
    signIn: false,
    ...extra
  }
}

describe('the Chrome surface', function () {
  it('reads advancing from currentTime and decoded frames two seconds apart', function () {
    const before = read()
    const after = read({
      PhoneA: { currentTime: 12, frames: 360 },
      PhoneB: { currentTime: 12, frames: 300 },
      Synthetic: {
        currentTime: 10.2,
        frames: 306,
        notice: 'Camera catching up…'
      }
    })
    expect(compareReads(before, after, 2000)).deep.equals([
      { angle: 'PhoneA', advancing: true, notice: null },
      { angle: 'PhoneB', advancing: false, notice: null },
      { angle: 'Synthetic', advancing: false, notice: 'Camera catching up…' }
    ])
    const paused = read({
      PhoneA: {
        currentTime: 12,
        frames: 360,
        paused: true,
        notice: 'PhoneA'
      }
    })
    expect(compareReads(before, paused, 2000)[0]).deep.equals({
      angle: 'PhoneA',
      advancing: false,
      notice: null
    })
    const unknown = read({ PhoneA: { currentTime: null } })
    expect(compareReads(before, unknown, 2000)[0].advancing).equals(null)
    const noFrames = read({
      PhoneA: { currentTime: 12, frames: null, readyState: null }
    })
    expect(compareReads(before, noFrames, 2000)[0].advancing).equals(false)
    expect(
      compareReads({ ...before, tiles: [] }, after, 2000)[0].advancing
    ).equals(null)
  })

  it('parses what the page script returns, as a string or an object', function () {
    expect(parsePageRead(JSON.stringify(read())).tiles).length(3)
    expect(parsePageRead(JSON.stringify(read())).viewport).deep.equals({
      width: 1440,
      height: 900
    })
    expect(parsePageRead({ visible: false, signIn: true })).deep.equals({
      tiles: [],
      bar: null,
      visible: false,
      signIn: true
    })
    expect(READ_SCRIPT).contains('aria-label="Position in the game"')
  })

  function chrome(reads: PageRead[] | (() => unknown)): {
    surface: ChromeSurface
    calls: Call[]
  } {
    const { device, calls } = fakeDevice()
    let index = 0
    const page = {
      evaluate: async (script: string) => {
        expect(script).equals(READ_SCRIPT)
        if (typeof reads === 'function') return reads()
        return JSON.stringify(reads[Math.min(index++, reads.length - 1)])
      }
    }
    return {
      surface: new ChromeSurface({
        device,
        page,
        gameUrl: 'https://app.example.test/games/game_0000',
        sleep: noSleep
      }),
      calls
    }
  }

  it('probes the page without acting on it', async function () {
    const { surface, calls } = chrome([
      read(),
      read({ PhoneA: { currentTime: 12, frames: 360 } })
    ])
    const probe = await surface.probe()
    expect(probe.tiles![0].advancing).equals(true)
    expect(probe.bar).equals(0.25)
    expect(probe.foreground).equals(true)
    expect(probe.sessionLost).equals(false)
    expect(calls).deep.equals([])
    const noBar = chrome([read({}, { bar: null })])
    expect((await noBar.surface.probe()).bar).equals(null)
    const failing = chrome(() => {
      throw new Error('target closed')
    })
    expect(await failing.surface.probe()).deep.equals({
      tiles: null,
      bar: null,
      foreground: null,
      reason: 'chrome: target closed'
    })
  })

  it('acts through maestro-d: join, cut, scrubs, skips, slow key, jump, exit and reload', async function () {
    const { surface, calls } = chrome([read()])
    await surface.join()
    expect(calls[0]).deep.equals([
      'openLink',
      { link: 'https://app.example.test/games/game_0000' }
    ])
    calls.length = 0
    await surface.scrub(0.5)
    expect(calls).deep.equals([
      [
        'swipe',
        { startX: 350, startY: 612, endX: 600, endY: 612, duration: 800 }
      ]
    ])
    calls.length = 0
    await surface.rapidScrub([0.1, 0.9])
    expect(calls).length(2)
    calls.length = 0
    await surface.skip()
    // The grid's back and forward squares over the 1440 × 810 block of videos.
    const back = { point: '180,304' }
    const forward = { point: '1260,304' }
    expect(calls.map(call => call[1])).deep.equals([
      back,
      back,
      back,
      forward,
      forward
    ])
    calls.length = 0
    await surface.slowMotion(8000)
    expect(
      calls.map(call => (call[1] as { script: string }).script)
    ).deep.equals([
      "window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }))",
      "window.dispatchEvent(new KeyboardEvent('keyup', { key: 'ArrowUp', bubbles: true }))"
    ])
    calls.length = 0
    await surface.cut('Synthetic')
    await surface.jumpToPresent()
    await surface.exitAndReenter(1)
    await surface.relaunch()
    // Controls that take a tap get it with no press on the grid.
    expect(
      calls
        .filter(call => call[0] !== 'assertVisible')
        .map(call =>
          call[0] === 'tapOnPoint'
            ? call[1]
            : [call[0], (call[1] as { text?: string }).text]
        )
    ).deep.equals([
      ['tapOn', 'Synthetic angle'],
      ['tapOn', 'Jump to present'],
      ['tapOn', 'Close'],
      ['tapOn', 'All angles'],
      ['tapOn', 'Watch'],
      ['openLink', undefined],
      ['tapOn', 'All angles'],
      ['tapOn', 'Watch']
    ])
    expect(surface.takeNotes()).deep.equals([])
    const flat = chrome([
      read(
        {},
        {
          bar: { now: 0, max: 0, rect: { x: 0, y: 0, width: 100, height: 10 } }
        }
      )
    ])
    await flat.surface.scrub(1)
    expect((flat.calls[0][1] as { startX: number }).startX).equals(50)
    const none = chrome([read({}, { bar: null })])
    expect(
      await none.surface.scrub(1).then(
        () => '',
        (e: unknown) => (e as Error).message
      )
    ).match(/no bar/)
  })

  it('brings hidden controls up with the grid only when a control takes no pointer', async function () {
    let refusals = 1
    const { device, calls } = fakeDevice({
      tapOn: () => {
        if (refusals-- > 0)
          throw new Error(
            'tapOn: text="Jump to present": Element not actionable (last rejection: pointer-events-none)'
          )
        return { status: 'passed' }
      }
    })
    const surface = new ChromeSurface({
      device,
      page: { evaluate: async () => JSON.stringify(read()) },
      gameUrl: 'https://app.example.test/games/game_0000',
      sleep: noSleep
    })
    await surface.jumpToPresent()
    expect(calls.map(call => call[0])).deep.equals([
      'tapOn',
      'tapOnPoint',
      'tapOn'
    ])
    expect(calls[1][1]).deep.equals({ point: '540,101' })
    // Still down after the press: Tab shows them.
    calls.length = 0
    refusals = 2
    await surface.jumpToPresent()
    expect(calls.map(call => call[0])).deep.equals([
      'tapOn',
      'tapOnPoint',
      'tapOn',
      'evalBrowserScript',
      'tapOn'
    ])
    refusals = 5
    expect(
      await surface.jumpToPresent().then(
        () => '',
        (e: unknown) => (e as Error).message
      )
    ).match(/not actionable/)
    const missing = new ChromeSurface({
      device: fakeDevice({
        tapOn: () => {
          throw new Error('Element not found')
        }
      }).device,
      page: { evaluate: async () => JSON.stringify(read()) },
      gameUrl: 'https://app.example.test/games/game_0000',
      sleep: noSleep
    })
    expect(
      await missing.jumpToPresent().then(
        () => '',
        (e: unknown) => (e as Error).message
      )
    ).equals('Element not found')
  })

  it("taps the full-screen player's control, not the page's hidden one of the same name", async function () {
    const { device, calls } = fakeDevice({
      tapOn: () => {
        throw new Error(
          'tapOn: text="Jump to present": Element not actionable (last rejection: pointer-events-none)'
        )
      }
    })
    const surface = new ChromeSurface({
      device,
      page: {
        evaluate: async (script: string) =>
          script === topControlScript('Jump to present')
            ? JSON.stringify({ x: 1180.4, y: 700 })
            : JSON.stringify(read())
      },
      gameUrl: 'https://app.example.test/games/game_0000',
      sleep: noSleep
    })
    await surface.jumpToPresent()
    expect(calls.map(call => call[0])).deep.equals([
      'tapOn',
      'tapOnPoint',
      'tapOnPoint'
    ])
    expect(calls[2][1]).deep.equals({ point: '1180,700' })
  })

  it('finds only a control a pointer reaches', function () {
    const under = { name: 'under' }
    const button = (over: unknown): unknown => ({
      getAttribute: () => 'Jump to present',
      getBoundingClientRect: () => ({
        left: 10,
        top: 20,
        width: 40,
        height: 20
      }),
      contains: (other: unknown) => other === over
    })
    const run = (elements: unknown[], hit: unknown): unknown =>
      JSON.parse(
        runInNewContext(topControlScript('Jump to present'), {
          document: {
            querySelectorAll: () => elements,
            elementFromPoint: () => hit
          },
          JSON
        }) as string
      )
    const top = { name: 'top' }
    expect(run([button(under), button(top)], top)).deep.equals({ x: 30, y: 30 })
    expect(run([button(under)], top)).equals(null)
    expect(run([], null)).equals(null)
  })

  describe('a join whose page never plays', function () {
    // Every tile still loading: no frame decoded, and no timeline for the bar.
    const loading = read(
      Object.fromEntries(
        ['PhoneA', 'PhoneB', 'Synthetic'].map(angle => [
          angle,
          {
            currentTime: 0,
            readyState: 0,
            frames: 0,
            notice: 'Camera loading…'
          }
        ])
      ),
      { bar: null }
    )
    function stuck(
      playback: PlaybackRead | (() => never),
      later: PageRead[] = []
    ): { surface: ChromeSurface; slept: number[] } {
      const slept: number[] = []
      let reads = 0
      const surface = new ChromeSurface({
        device: fakeDevice().device,
        page: {
          evaluate: async (script: string) => {
            if (script === PLAYBACK_SCRIPT) {
              return typeof playback === 'function'
                ? playback()
                : JSON.stringify(playback)
            }
            expect(script).equals(READ_SCRIPT)
            return JSON.stringify(later[reads++] ?? loading)
          }
        },
        gameUrl: 'https://app.example.test/games/game_0000',
        sleep: async ms => {
          slept.push(ms)
        }
      })
      return { surface, slept }
    }
    const errors = (code: number | null): PlaybackRead['tiles'] =>
      ['PhoneA', 'PhoneB', 'Synthetic'].map(angle => ({
        angle,
        video: true,
        error: code
      }))
    const rejection = async (surface: ChromeSurface): Promise<Error> =>
      await surface.join().then(
        () => {
          throw new Error('the join resolved')
        },
        (error: unknown) => error as Error
      )

    it('is Blocked after a minute, naming the notices, the HEVC answer and each video error', async function () {
      const { surface, slept } = stuck({ hevc: true, tiles: errors(4) })
      const error = await rejection(surface)
      expect(error).instanceOf(BlockedError)
      expect(slept.reduce((sum, ms) => sum + ms, 0)).equals(60_000)
      expect(error.message).not.match(/^mason-gap:/)
      expect(error.message).equals(
        'chrome: no picture and no bar on the page 60 s after joining; ' +
          `MediaSource.isTypeSupported('video/mp4; codecs="hvc1.1.6.L120.90"') true; ` +
          'tiles: PhoneA: "Camera loading…", video error 4; ' +
          'PhoneB: "Camera loading…", video error 4; ' +
          'Synthetic: "Camera loading…", video error 4'
      )
    })

    it('is Blocked mason-gap:browser-hevc when the page cannot take HEVC', async function () {
      const { surface } = stuck({ hevc: false, tiles: errors(null) })
      const error = await rejection(surface)
      expect(error).instanceOf(BlockedError)
      expect(error.message.startsWith(`${BROWSER_HEVC_GAP}: chrome: `)).equals(
        true
      )
      expect(error.message).contains('no video error')
    })

    it('says so when the page could not be asked, or had no MediaSource', async function () {
      const unasked = await rejection(
        stuck(() => {
          throw new Error('target closed')
        }).surface
      )
      expect(unasked).instanceOf(BlockedError)
      expect(unasked.message).contains('unasked (target closed)')
      expect(unasked.message).contains('PhoneA: "Camera loading…", no video')
      const bare = await rejection(stuck({ hevc: null, tiles: [] }).surface)
      expect(bare.message).contains('unanswered (no MediaSource)')
    })

    it('goes on once a tile decodes its first frame, or the bar comes', async function () {
      const framed = read(
        { PhoneA: { frames: 1, readyState: 0 } },
        { bar: null }
      )
      const first = stuck({ hevc: true, tiles: [] }, [loading, loading, framed])
      await first.surface.join()
      expect(first.slept).deep.equals([2000, 2000])
      const barred = stuck({ hevc: true, tiles: [] }, [
        loading,
        { ...loading, bar: read().bar }
      ])
      await barred.surface.join()
      expect(barred.slept).deep.equals([2000])
    })
  })

  it("pauses and plays with a click on the grid's centre square", async function () {
    const { surface, calls } = chrome([read()])
    await surface.togglePause()
    // The second column of the second row over the 1440 × 810 block of videos.
    expect(calls).deep.equals([['tapOnPoint', { point: '540,304' }]])
  })

  it('rejoins a player it finds closed, notes it, and says when it stays closed', async function () {
    // The game page: no angle tiles, then the player once rejoined.
    const { surface, calls } = chrome([read({}, { tiles: [] }), read()])
    await surface.skip([10])
    expect(calls.map(call => call[0]).slice(0, 2)).deep.equals([
      'openLink',
      'tapOn'
    ])
    expect(calls.filter(call => call[0] === 'tapOnPoint')).length(1)
    expect(surface.takeNotes()).deep.equals([
      'rejoined: the full-screen player was not up'
    ])
    const closed = chrome([read({}, { tiles: [] })])
    expect(
      await closed.surface.jumpToPresent().then(
        () => '',
        (e: unknown) => (e as Error).message
      )
    ).equals('chrome: the full-screen player is not up')
  })

  it("reads each tile's clock from the frame the page drew of its video", async function () {
    const frame = drawnPicture('SYNTHB', 2)
    const image = new PNG({ width: frame.width, height: frame.height })
    image.data.set(frame.data)
    const dataUrl = `data:image/png;base64,${PNG.sync.write(image).toString('base64')}`
    const page = [
      { angle: 'SynthB', frame: dataUrl },
      { angle: 'SynthC', frame: null }
    ]
    const clocks = clocksFromFrames(JSON.stringify(page))
    expect(clocks[0].reading).deep.include({ label: 'SYNTHB', confidence: 1 })
    expect(clocks[1]).deep.equals({ angle: 'SynthC', reading: null })
    const { device } = fakeDevice()
    const surface = new ChromeSurface({
      device,
      page: {
        evaluate: async (script: string) => {
          expect(script).equals(FRAME_SCRIPT)
          return page
        }
      },
      gameUrl: 'https://app.example.test/games/game_0000',
      sleep: noSleep
    })
    expect((await surface.readClocks()).map(clock => clock.angle)).deep.equals([
      'SynthB',
      'SynthC'
    ])
    expect(FRAME_SCRIPT).contains("toDataURL('image/png')")
  })

  it('finds the block of videos only on a page that says its size', function () {
    expect(pageBlock(read())).deep.equals({
      x: 0,
      y: 0,
      width: 1440,
      height: 810
    })
    expect(pageBlock({ ...read(), viewport: undefined })).equals(null)
    expect(
      pageBlock(
        read({
          PhoneA: { rect: undefined },
          PhoneB: { rect: undefined },
          Synthetic: { rect: undefined }
        })
      )
    ).equals(null)
  })
})

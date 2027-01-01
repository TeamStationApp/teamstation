import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { after, describe, it } from 'mocha'
import { PNG } from 'pngjs'

import type { Chat2UI } from '../../../../src/test/chat2Ui'
import type { Chat2Fixture } from '../../../fixtures/chat2Fixture'
import {
  ANDROID_COMPOSER_CURSOR,
  androidComposerPairStable,
  compareComposerFrames,
  compareIosComposerFrames,
  conversationGlass,
  IOS_COMPOSER_CURSOR,
  iosUnfocusedPairStable,
  observeComposerCaptureReady,
  Scenarios
} from './conversationScenarios'

const directory = mkdtempSync(join(tmpdir(), 'composer-frames-'))
let written = 0

/**
 * The Pixel 10's composer band in composition-capture, rows 1300 to 1459 of
 * two adjacent raw frames: the cursor's blink is their only difference, a
 * 5 x 53 stripe at x 206, y 1350 (y 50 here), beneath the placeholder's
 * first glyph.
 */
const PIXEL = {
  off: join(__dirname, 'fixtures', 'pixel10-composer-caret-off.png'),
  on: join(__dirname, 'fixtures', 'pixel10-composer-caret-on.png'),
  composer: { x: 170, y: 21, width: 866, height: 111 },
  viewport: { width: 1080, height: 160 }
}

/**
 * A white frame of `width` x `height` raster pixels; with `stripe`, its
 * `columns` x `rows` painted `rgb`, as a blinking cursor paints them.
 */
function frame(
  width: number,
  height: number,
  stripe?: {
    x: number
    y: number
    columns: number
    rows: number
    rgb: number[]
  }
): string {
  const png = new PNG({ width, height })
  png.data.fill(255)
  if (stripe != null)
    for (let row = stripe.y; row < stripe.y + stripe.rows; row++)
      for (let column = stripe.x; column < stripe.x + stripe.columns; column++)
        png.data.set([...stripe.rgb, 255], (row * width + column) * 4)
  const path = join(directory, String(++written) + '.png')
  writeFileSync(path, PNG.sync.write(png))
  return path
}

after(function () {
  rmSync(directory, { recursive: true, force: true })
})

describe("the composer's blinking cursor between two frames", function () {
  const android = {
    composer: { x: 170, y: 21, width: 866, height: 200 },
    viewport: { width: 1080, height: 240 },
    cursor: ANDROID_COMPOSER_CURSOR
  }
  const stripe = (
    x: number,
    y: number,
    columns: number,
    rows: number
  ): Record<string, unknown> =>
    compareComposerFrames({
      previous: frame(1080, 240),
      current: frame(1080, 240, { x, y, columns, rows, rgb: [128, 203, 196] }),
      ...android
    })

  it("accepts the Pixel 10's recorded cursor, drawn beneath the glyph's anti-aliasing", function () {
    for (const [previous, current] of [
      [PIXEL.off, PIXEL.on],
      [PIXEL.on, PIXEL.off]
    ]) {
      const comparison = compareComposerFrames({
        previous,
        current,
        composer: PIXEL.composer,
        viewport: PIXEL.viewport,
        cursor: ANDROID_COMPOSER_CURSOR
      })
      expect(comparison.accepted).equals(true)
      expect(comparison.reason).equals(
        'android cursor editable caret-sized stripe only'
      )
      expect(comparison.diffBounds).deep.equals([206, 50, 211, 103])
      expect(comparison.maximumStripeWidthPixels).equals(9)
      expect(comparison.maximumStripeHeightPixels).equals(81)
    }
  })

  it('accepts a stripe of any colour up to 9 x 81 pixels', function () {
    expect(stripe(206, 40, 9, 81).accepted).equals(true)
    expect(
      compareComposerFrames({
        previous: frame(1080, 240),
        current: frame(1080, 240, {
          x: 206,
          y: 40,
          columns: 5,
          rows: 53,
          rgb: [200, 40, 40]
        }),
        ...android
      }).accepted
    ).equals(true)
  })

  it('refuses a stripe wider than 9 pixels', function () {
    const comparison = stripe(206, 40, 10, 53)
    expect(comparison.accepted).equals(false)
    expect(comparison.reason).equals('non-caret whole-frame change')
  })

  it('refuses a stripe taller than one composer text line', function () {
    expect(stripe(206, 40, 5, 82).accepted).equals(false)
  })

  it("refuses a change outside the composer's frame", function () {
    expect(stripe(100, 40, 5, 53).accepted).equals(false)
    expect(stripe(206, 5, 5, 53).accepted).equals(false)
  })

  it('refuses a faint change outside the composer, which iOS calls glass shimmer', function () {
    const comparison = compareComposerFrames({
      previous: frame(1080, 240),
      current: frame(1080, 240, {
        x: 20,
        y: 230,
        columns: 50,
        rows: 4,
        rgb: [253, 253, 253]
      }),
      ...android
    })
    expect(comparison.accepted).equals(false)
    expect(comparison.glassShimmerPixels).equals(0)
  })

  it('keeps iOS on its blue cursor and two points plus one pixel', function () {
    const ios = {
      composer: { x: 60, y: 400, width: 280, height: 36 },
      viewport: { width: 393, height: 500 }
    }
    const blink = (columns: number, rgb: number[]): Record<string, unknown> =>
      compareComposerFrames({
        previous: frame(1179, 1500),
        current: frame(1179, 1500, {
          x: 300,
          y: 1210,
          columns,
          rows: 60,
          rgb
        }),
        ...ios,
        cursor: IOS_COMPOSER_CURSOR
      })
    expect(blink(6, [66, 107, 242]).accepted).equals(true)
    expect(blink(6, [66, 107, 242]).maximumStripeWidthPixels).equals(7)
    expect(blink(8, [66, 107, 242]).accepted).equals(false)
    expect(blink(6, [128, 203, 196]).accepted).equals(false)
    expect(
      compareIosComposerFrames({
        previous: frame(1179, 1500),
        current: frame(1179, 1500, {
          x: 300,
          y: 1210,
          columns: 6,
          rows: 60,
          rgb: [66, 107, 242]
        }),
        ...ios
      }).cursor
    ).equals('ios')
  })
})

describe('an adjacent pair of iPhone frames with no field focused', function () {
  // A 100 x 200 point screen at 3x, laid out as the conversation is.
  const nodes = [
    { id: 'app-header', bounds: { x: 0, y: 0, width: 100, height: 30 } },
    { id: 'chat-pinned-band', bounds: { x: 4, y: 30, width: 92, height: 20 } },
    { type: 'TabBar', bounds: { x: 0, y: 180, width: 100, height: 20 } },
    { id: 'chat-composer', bounds: { x: 10, y: 152, width: 80, height: 16 } },
    { id: 'app-header' }
  ]
  const screen = {
    glass: conversationGlass(nodes),
    band: { x: 4, y: 150, width: 92, height: 20 },
    viewport: { width: 100, height: 200 }
  }
  /** What the pair says when a patch at a point `y` differs by `levels`. */
  const changed = (
    y: number,
    levels: number,
    on = screen
  ): Record<string, unknown> => {
    const level = 255 - levels
    const current: Record<string, unknown> & { path: string } = {
      path: frame(300, 600, {
        x: 30,
        y: y * 3,
        columns: 60,
        rows: 9,
        rgb: [level, level, level]
      })
    }
    const accepted = iosUnfocusedPairStable(
      { path: frame(300, 600) },
      current,
      on
    )
    const comparison = current.comparison as Record<string, unknown>
    expect(comparison.accepted).equals(accepted)
    return comparison
  }

  it('is not settled by a change under the glass over the messages', function () {
    const over = ['chat-jump-latest', 'chat-history-notice'].map(id => ({
      id,
      bounds: { x: 4, y: 120, width: 90, height: 16 }
    }))
    const glass = conversationGlass([...nodes, ...over])
    expect(glass).deep.equals(screen.glass)
    expect(changed(125, 1, { ...screen, glass }).reason).equals(
      'a change outside the glass'
    )
  })

  it('knows the glass by its header, pinned message and tab bar', function () {
    expect(screen.glass).deep.equals([
      nodes[0].bounds,
      nodes[1].bounds,
      nodes[2].bounds
    ])
  })

  it('is settled when only the glass shimmers', function () {
    for (const y of [10, 40, 190])
      expect(changed(y, 16)).deep.equals({
        accepted: true,
        reason: 'glass shimmer only',
        glassShimmerPixels: 540,
        glassShimmerLevels: 16
      })
  })

  it('is not settled when the glass changes by more than its shimmer', function () {
    expect(changed(10, 17).reason).equals('more than a shimmer in the glass')
  })

  it("is not settled at the last, faintest step of the composer's fade", function () {
    for (const levels of [1, 5, 16])
      expect(changed(155, levels).reason).equals('the composer changed')
    const covered = {
      ...screen,
      glass: [{ x: 0, y: 0, width: 100, height: 200 }]
    }
    expect(changed(155, 1, covered).reason).equals('the composer changed')
  })

  it('is not settled when the messages change at all', function () {
    expect(changed(100, 1).reason).equals('a change outside the glass')
  })

  it('reads the glass from its drawn edge to its last row on a frame a pixel narrow', function () {
    // As an iPhone 15's is: 1178 px wide for 393 points at 3x, not 1179.
    const shimmer = (y: number): Record<string, unknown> => {
      const current: Record<string, unknown> & { path: string } = {
        path: frame(299, 600, {
          x: 60,
          y,
          columns: 9,
          rows: 1,
          rgb: [250, 250, 250]
        })
      }
      iosUnfocusedPairStable({ path: frame(299, 600) }, current, screen)
      return current.comparison as Record<string, unknown>
    }
    // The tab bar's box is rows 540 to 599, the composer's band 450 to 509.
    for (const row of [538, 539, 599])
      expect(shimmer(row).accepted).equals(true)
    expect(shimmer(537).reason).equals('a change outside the glass')
    for (const row of [450, 509])
      expect(shimmer(row).reason).equals('the composer changed')
  })

  it('is not settled by a frame that cannot be read, and says why', function () {
    const path = join(directory, 'cut.png')
    writeFileSync(path, readFileSync(frame(300, 600)).subarray(0, 60))
    const current: Record<string, unknown> & { path: string } = { path }
    expect(
      iosUnfocusedPairStable({ path: frame(300, 600) }, current, screen)
    ).equals(false)
    expect(current.comparison).deep.include({ accepted: false })
    expect(current.comparison).to.have.property('error').that.is.a('string')
  })

  it('is not settled between frames of two sizes', function () {
    const current: Record<string, unknown> & { path: string } = {
      path: frame(300, 599)
    }
    expect(
      iosUnfocusedPairStable({ path: frame(300, 600) }, current, screen)
    ).equals(false)
    expect((current.comparison as { reason: string }).reason).equals(
      'another size'
    )
  })
})

describe("the wait for an iPhone's unfocused composer to settle", function () {
  this.timeout(20000)
  const box = (
    y: number,
    height: number,
    x = 0,
    width = 100
  ): { x: number; y: number; width: number; height: number } => ({
    x,
    y,
    width,
    height
  })
  const parts = [
    { id: 'app-header', type: 'Other', bounds: box(0, 30) },
    { type: 'TabBar', bounds: box(180, 20) },
    { id: 'chat-composer-band', type: 'Other', bounds: box(150, 20, 4, 92) },
    { id: 'chat-composer', type: 'TextView', bounds: box(152, 16, 24, 70) },
    { text: 'Attach', type: 'Button', bounds: box(152, 16, 6, 16) }
  ]

  /** A phone on which each screenshot changes a patch at `y` by one level more or less. */
  const phone = (y: number): { ui: Chat2UI; steps: any[] } => {
    let shot = 0
    const steps: any[] = []
    const device = {
      hierarchy: async () => ({ nodes: parts }),
      platformInfo: async () => ({ screenWidth: 100, screenHeight: 200 }),
      assertNotVisible: async () => {},
      assertVisible: async (args: { id?: string; text?: string }) => {
        const element = parts.find(part =>
          args.id != null
            ? part.id != null && new RegExp(args.id).test(part.id)
            : part.text === args.text
        )
        return { element: { ...element, class: element?.type } }
      },
      screenshot: async () => {
        const level = 250 - (++shot % 5)
        return readFileSync(
          frame(300, 600, {
            x: 90,
            y: y * 3,
            columns: 60,
            rows: 9,
            rgb: [level, level, level]
          })
        )
      }
    }
    const ui = {
      device,
      steps,
      native: true,
      physical: true,
      surface: 'ios',
      runDir: directory
    } as unknown as Chat2UI
    return { ui, steps }
  }

  it('ends while the glass shimmers over a still conversation', async function () {
    const { ui, steps } = phone(10)
    const ready = await observeComposerCaptureReady(
      ui,
      { sendVisible: false },
      15000
    )
    expect(ready.composerCaptureReady).equals(true)
    expect(steps[0].outcome).equals('passed')
    expect(steps[0].samples).length(2)
    for (const sample of steps[0].samples)
      expect(sample.rawFrames[1].comparison.reason).equals('glass shimmer only')
  })

  it('goes on waiting while the composer fades by a level a frame', async function () {
    const { ui, steps } = phone(155)
    const error = await observeComposerCaptureReady(
      ui,
      { sendVisible: false },
      3000
    ).then(
      () => undefined,
      (thrown: unknown) => thrown as Error
    )
    expect(error?.message).equals(
      'Timed out waiting for settled composer presentation'
    )
    expect(steps[0].outcome).equals('failed')
    expect(steps[0].samples[0].rawPairStable).equals(false)
    expect(steps[0].samples[0].rawFrames[1].comparison.reason).equals(
      'the composer changed'
    )
  })
})

describe('an adjacent pair of raw Android frames', function () {
  const focused = {
    geometry: { composer: PIXEL.composer },
    viewport: PIXEL.viewport
  }
  const raw = (
    path: string,
    sha256: string
  ): { path: string } & Record<string, unknown> => ({
    path,
    sha256,
    width: 1080,
    height: 160
  })

  it('is settled when its bytes are the same', function () {
    expect(
      androidComposerPairStable(raw('a.raw.jpg', 'x'), raw('b.raw.jpg', 'x'))
    ).equals(true)
  })

  it("is settled when the focused composer's cursor is its only difference", function () {
    const current = raw(PIXEL.on, 'on')
    expect(
      androidComposerPairStable(raw(PIXEL.off, 'off'), current, focused)
    ).equals(true)
    expect(current.comparison).deep.include({ accepted: true })
  })

  it('is not settled, and keeps the reason, when the frames cannot be compared', function () {
    const current = raw(PIXEL.on, 'on')
    expect(
      androidComposerPairStable(raw(PIXEL.off, 'off'), current, {
        ...focused,
        viewport: { width: 999, height: 999 }
      })
    ).equals(false)
    expect(current.comparison).deep.include({ accepted: false })
    expect(
      String((current.comparison as { error?: unknown }).error)
    ).not.equals('undefined')
  })

  it('is not settled unfocused, or from a JPEG, when the bytes differ', function () {
    expect(
      androidComposerPairStable(raw(PIXEL.off, 'off'), raw(PIXEL.on, 'on'))
    ).equals(false)
    expect(
      androidComposerPairStable(
        raw('a.raw.jpg', 'off'),
        raw(PIXEL.on, 'on'),
        focused
      )
    ).equals(false)
  })
})

/** A one-viewer fixture: all the Scenarios constructor reads. */
const viewerFixture = {
  conversations: { group: { id: 'group-1' } },
  scenarioViewers: {},
  viewers: { web: 'viewer', ios: 'viewer' },
  actors: { viewer: { userId: 'user-1' } }
} as unknown as Chat2Fixture

describe('a tap the device driver acts on', function () {
  it('taps a pinch-zoomed control at its visual-viewport point', async function () {
    const taps: unknown[] = []
    const scripts: string[] = []
    const ui = {
      surface: 'web',
      scenario: 'zoomed',
      native: false,
      deadline: new AbortController().signal,
      async dom(script: string): Promise<Record<string, unknown>> {
        scripts.push(script)
        if (script.includes('visualViewport'))
          return { x: 120.4, y: 80.6, scale: 2, offsetLeft: 10, offsetTop: 20 }
        if (script.includes('listening:true')) return { listening: true }
        if (script.includes('seen:state.seen'))
          return { seen: [{ type: 'pointerdown', x: 120, y: 81 }] }
        return { focused: true }
      },
      device: {
        async tapOnPoint(args: unknown): Promise<void> {
          taps.push(args)
        }
      }
    } as unknown as Chat2UI
    const scenarios = new Scenarios(viewerFixture, ui)
    await scenarios.tapZoomedWebControl({
      name: 'composer',
      css: '[data-testid="composer"]'
    })
    expect(taps).deep.equals([{ point: '120,81' }])
    expect(scripts.some(s => s.includes('removeEventListener'))).equals(true)
    expect(scenarios.observations.at(-1)).include({
      zoomedWebTap: 'composer',
      focused: true
    })
  })

  it("touches an iPhone's status bar to reach the history's start", async function () {
    this.timeout(10000)
    const taps: unknown[] = []
    const history = {
      id: 'chat-message-history',
      bounds: { x: 0, y: 100, width: 400, height: 500 }
    }
    const ui = {
      surface: 'ios',
      scenario: 'oldest',
      native: true,
      physical: true,
      async nodes(): Promise<unknown[]> {
        return taps.length === 0
          ? [history, { id: 'chat-bubble-late', bounds: { y: 300 } }]
          : [history, { id: 'chat-bubble-first', bounds: { y: 150 } }]
      },
      device: {
        async tapOnPoint(args: unknown): Promise<void> {
          taps.push(args)
        }
      }
    } as unknown as Chat2UI
    const scenarios = new Scenarios(viewerFixture, ui)
    const found = await scenarios.nativeLoadedTarget(
      { id: 'first' } as unknown as Parameters<
        Scenarios['nativeLoadedTarget']
      >[0],
      new AbortController().signal,
      'older'
    )
    expect(found).equals(true)
    expect(taps).deep.equals([{ point: '60,20' }])
    expect(scenarios.observations.at(-1)).include({ statusBarStart: 1 })
  })

  it("taps iOS's Cancel reply at its centre and sees the context row go", async function () {
    const runDir = mkdtempSync(join(tmpdir(), 'cancel-reply-'))
    const taps: unknown[] = []
    let tapped = false
    const band = (): Record<string, unknown> => ({
      id: 'chat-composer-band',
      bounds: tapped
        ? { x: 0, y: 570, width: 400, height: 80 }
        : { x: 0, y: 500, width: 400, height: 150 }
    })
    const png = PNG.sync.write(new PNG({ width: 2, height: 2 }))
    const ui = {
      surface: 'ios',
      scenario: 'reply',
      native: true,
      runDir,
      async iosRead(query: { id?: string }): Promise<Record<string, unknown>> {
        if (query.id === 'chat-composer-band') return band()
        if (query.id === 'chat-composer')
          return {
            id: 'chat-composer',
            type: 'TextView',
            enabled: true,
            text: 'draft',
            bounds: { x: 10, y: 580, width: 380, height: 60 }
          }
        return {
          type: 'Button',
          label: 'Cancel reply',
          enabled: true,
          bounds: { x: 300, y: 510, width: 80, height: 40 }
        }
      },
      device: {
        async tapOnPoint(args: unknown): Promise<void> {
          taps.push(args)
          tapped = true
        },
        async screenshot(): Promise<Uint8Array> {
          return png
        }
      }
    } as unknown as Chat2UI
    try {
      const scenarios = new Scenarios(viewerFixture, ui)
      await scenarios.cancelReply(5000)
      expect(taps).deep.equals([{ point: '340,530' }])
      expect(scenarios.observations.at(-1)).include({ outcome: 'passed' })
    } finally {
      rmSync(runDir, { recursive: true, force: true })
    }
  })

  it('signs in before the cold page opens, and never while its request is held', async function () {
    const order: string[] = []
    const held = new Error('the page opened')
    const client = {
      chatReads: async () => {
        order.push('reads')
        return [{ userId: 'usr_other', seq: 9 }]
      }
    }
    const ui = {
      surface: 'web-touch',
      scenario: 'E11',
      native: false,
      steps: [],
      step: async (_name: string, action: () => Promise<void>) => {
        await action()
      },
      coldOpen: async () => {
        order.push('open')
        throw held
      }
    } as unknown as Chat2UI
    const scenarios = new Scenarios(
      {
        ...viewerFixture,
        viewers: { 'web-touch': 'V' },
        scenarioViewers: {},
        actors: { V: { userId: 'usr_v' } },
        historyStress: { viewer: 'V' },
        conversations: {
          ...viewerFixture.conversations,
          attentionStress: { id: 'cnv_stress' }
        }
      } as unknown as Chat2Fixture,
      ui
    )
    scenarios.ownAccess = {
      afterArchive: () => undefined,
      client: async () => {
        order.push('sign in')
        return client
      }
    } as unknown as NonNullable<Scenarios['ownAccess']>
    const error = await scenarios.E11().catch((caught: unknown) => caught)
    expect(error).equals(held)
    expect(order).deep.equals(['sign in', 'open'])
    expect(await scenarios.stableReads(client, 'cnv_stress')).deep.equals([])
    expect(order.slice(2)).deep.equals(['reads', 'reads', 'reads', 'reads'])
  })
})

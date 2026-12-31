import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { describe, it } from 'mocha'
import { PNG } from 'pngjs'

import {
  drawnTop,
  keepScreen,
  OutOfPlace,
  pictureInPlace,
  pinToPixel
} from './pinnedPage'

interface Bounds {
  x: number
  y: number
  width: number
  height: number
}

/** A picture of `width` by `height`, white, with `paint`ed boxes in pixels. */
function picture(
  width: number,
  height: number,
  paint: Array<Bounds & { color: number }>
): PNG {
  const image = new PNG({ width, height })
  image.data.fill(255)
  for (const box of paint)
    for (
      let y = Math.max(0, box.y);
      y < Math.min(height, box.y + box.height);
      y++
    )
      for (let x = box.x; x < box.x + box.width; x++)
        image.data.fill(box.color, (y * width + x) * 4, (y * width + x) * 4 + 3)
  return image
}

/** How the phone's page answers a drag. */
interface Physics {
  /** Units a drag loses before the page moves. */
  slop?: number
  /** The page's offset at the start, in pixels. */
  offset: number
  /** The furthest it scrolls, in pixels. */
  end?: number
  /** Pixels a drag is off by, drag by drag, over whole units. */
  strays?: number[]
  /** Pixels each drag up the screen falls short by, in turn, for ever. */
  lags?: number[]
  /** Slow drags up the screen that leave the tab bar full size all the same. */
  wide?: number
  /** Pixels the page is off by after each flick. */
  flings?: number[]
  /** Pixels it still moves between the first pictures. */
  drifts?: number[]
  /** Pixels it moves between a read of the tree and its picture. */
  slips?: number[]
  /** Whether the tree lists the anchor before it is scrolled to. */
  listed?: boolean
  /** Whether the anchor draws anything. */
  blank?: boolean
}

const SCREEN = { width: 100, height: 400 }
/** The anchor's top on the page, in units, and its text's inside it. */
const ANCHOR = 560
/** Pixels a unit; the picture is a pixel narrower, as an iPhone's is. */
const SCALE = 3
const TEXT = 6

/**
 * A phone with one page: a header down to 40, a tab bar at 360 and an anchor
 * on the page, whose tree gives bounds in whole units, rounded down as an
 * iPhone's are.
 */
function phone(physics: Physics): {
  m: any
  swipes: any[]
  offset: () => number
  small: () => boolean
} {
  const { end = Infinity, blank = false, listed = true, slop = 3 } = physics
  let shown = listed
  let { wide = 0 } = physics
  // An iPhone's floating tab bar is small once the page has gone down.
  let small = false
  /** The pictures by what they show: one that comes back is not redrawn. */
  const drawn = new Map<string, Buffer>()
  let { offset } = physics
  const strays = [...(physics.strays ?? [])]
  const flings = [...(physics.flings ?? [])]
  const drifts = [...(physics.drifts ?? [])]
  const slips = [...(physics.slips ?? [])]
  const swipes: any[] = []
  const lags = physics.lags ?? [0]
  let lag = 0
  let reads = 0
  const m = {
    scrollUntilVisible: async () => {
      shown = true
    },
    waitForAnimationToEnd: async () => undefined,
    hierarchy: async () => ({
      bounds: { x: 0, y: 0, ...SCREEN },
      children: [
        // The page itself, taller than the screen.
        { bounds: { x: 0, y: -offset / SCALE, width: 100, height: 2000 } },
        // Its bottom comes a unit lower on every other read.
        {
          text: 'Back',
          bounds: { x: 0, y: 20, width: 20, height: 20 + (reads++ % 2) }
        },
        {
          text: 'Tab Bar',
          bounds: small
            ? { x: 15, y: 365, width: 70, height: 35 }
            : { x: 0, y: 360, width: 100, height: 40 }
        },
        {
          text: shown ? 'Throws' : 'Jersey',
          bounds: {
            x: 10,
            y: Math.floor(ANCHOR - offset / SCALE),
            width: 80,
            height: 20
          }
        }
      ]
    }),
    screenshot: async () => {
      offset += slips.shift() ?? 0
      const at = offset
      offset += drifts.shift() ?? 0
      const view = `${at} ${String(small)}`
      const before = drawn.get(view)
      if (before != null) return before
      const top = ANCHOR * SCALE - at
      const image = picture(
        SCREEN.width * SCALE - 1,
        SCREEN.height * SCALE,
        blank
          ? []
          : [
              {
                x: (small ? 30 : 5) * SCALE,
                y: 365 * SCALE,
                width: (small ? 40 : 90) * SCALE,
                height: 20 * SCALE,
                color: 60
              },
              // The pill, on white: its round ends show the ground.
              ...[
                { x: 20, width: 60, y: 0, height: 20 },
                { x: 10, width: 80, y: 6, height: 8 }
              ].map(box => ({
                x: box.x * SCALE,
                y: top + box.y * SCALE,
                width: box.width * SCALE,
                height: box.height * SCALE,
                color: 200
              })),
              {
                x: 45 * SCALE,
                y: top + TEXT * SCALE,
                width: 10 * SCALE,
                height: 6 * SCALE,
                color: 0
              }
            ]
      )
      // Unfiltered and unpacked, which is many times quicker to write.
      const png = PNG.sync.write(image, { filterType: 0, deflateLevel: 0 })
      drawn.set(view, png)
      return png
    },
    swipe: async (swipe: any) => {
      swipes.push(swipe)
      const units = swipe.startY - swipe.endY
      const far = Math.max(0, Math.abs(units) - slop) * Math.sign(units) * SCALE
      const flick = swipe.duration < 500
      small = units > 0 && (flick || wide-- <= 0)
      const own = units > 0 ? -lags[lag++ % lags.length] : 0
      const off = flick ? flings.shift() : (strays.shift() ?? own)
      offset = Math.min(end, offset + far + (far === 0 ? 0 : (off ?? 0)))
    }
  }
  return { m, swipes, offset: () => offset, small: () => small }
}

const quick = (swipes: any[]): any[] =>
  swipes.filter(swipe => swipe.duration < 500)

async function failure(run: Promise<unknown>): Promise<string> {
  try {
    await run
  } catch (error) {
    return String(error)
  }
  return 'it did not fail'
}

describe('a pinned page', function () {
  describe('drawnTop', function () {
    const box = { x: 10, y: 20, width: 60, height: 20 }

    it('finds the first row drawn, at each fraction of a unit', function () {
      for (const extra of [0, 1, 2]) {
        const image = picture(300, 200, [
          { x: 110, y: 80 + extra, width: 20, height: 10, color: 0 }
        ])
        expect(drawnTop(image, box, 3)).equals(80 + extra)
      }
    })

    it("passes over a line along the box's edge and a round end's ground", function () {
      const image = picture(300, 200, [
        { x: 30, y: 60, width: 180, height: 3, color: 120 },
        { x: 30, y: 60, width: 10, height: 60, color: 120 },
        { x: 110, y: 90, width: 20, height: 10, color: 0 }
      ])
      expect(drawnTop(image, box, 3)).equals(90)
    })

    it('finds nothing in one flat colour, or off the picture', function () {
      const image = picture(300, 200, [])
      expect(drawnTop(image, box, 3)).equals(undefined)
      expect(drawnTop(image, { ...box, y: 500 }, 3)).equals(undefined)
      expect(drawnTop(image, { ...box, height: 4 }, 3)).equals(undefined)
    })
  })

  // The text's place, 140 down the screen, in pixels of the page.
  const PLACE = (ANCHOR + TEXT - 140) * SCALE
  const pin = async (m: any): Promise<void> => {
    await pinToPixel(m, 'Throws', { header: ['Back'], drawnAt: 140 })
  }
  const pairs = (...rests: number[]): number[] =>
    rests.flatMap(rest => [30, rest - 30])

  it('rests on the wanted pixel from the top of a page, with the tab bar small', async function () {
    const { m, swipes, offset, small } = phone({ offset: 0 })
    await pin(m)
    expect(offset()).equals(PLACE)
    expect(small()).equals(true)
    expect(quick(swipes)).to.have.length(2)
  })

  it('never drags so short that it taps, wherever it starts', async function () {
    for (const start of [0, PLACE - 81, PLACE - 45, PLACE, PLACE + 45, 1500]) {
      const { m, swipes, offset } = phone({ offset: start })
      await pin(m)
      expect(offset()).equals(PLACE)
      for (const { startY, endY } of swipes)
        expect(Math.abs(startY - endY)).least(28)
    }
  })

  it('tries again from another fraction where one misses', async function () {
    for (const extra of [1, 2]) {
      const { m, swipes, offset, small } = phone({
        offset: 900,
        flings: pairs(extra, 3 - extra)
      })
      await pin(m)
      expect(offset()).equals(PLACE)
      expect(small()).equals(true)
      expect(quick(swipes)).to.have.length(4)
    }
  })

  it('goes on when flicks leave the wrong fraction many times over', async function () {
    const { m, swipes, offset } = phone({
      offset: 900,
      flings: pairs(1, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 2)
    })
    await pin(m)
    expect(offset()).equals(PLACE)
    expect(quick(swipes)).to.have.length(24)
  })

  it('rests on the wanted pixel where drags change the fraction', async function () {
    const { m, offset } = phone({
      offset: 901,
      strays: [1, -1, 2, 1, -1, 1, 1, -2, 1, 1, 1, -1],
      flings: pairs(...Array.from({ length: 20 }, () => 1))
    })
    await pin(m)
    expect(offset()).equals(PLACE)
  })

  it('rests on the wanted pixel where drags up the screen fall short', async function () {
    // As iPhones measured: a pixel or none, and up to 3 at a quicker pace.
    for (const lags of [[0, 1, 1, 0], [1], [2], [2, 1, 1, 3]]) {
      const { m, swipes, offset, small } = phone({
        offset: 0,
        lags,
        // Uneven, as a phone's flicks are.
        flings: pairs(...[1, 2, 2, 1, 3, 1, 3, 2, 1, 1, 3, 2, 2, 3, 1, 2])
      })
      await pin(m)
      expect(offset()).equals(PLACE)
      expect(small()).equals(true)
      const last = swipes[swipes.length - 1]
      expect(last.endY).below(last.startY)
      expect(last.duration).least(1000)
    }
  })

  it('learns what a drag loses before the page moves', async function () {
    for (const slop of [0, 5, 9]) {
      const { m, offset, swipes } = phone({ offset: 900, slop })
      await pin(m)
      expect(offset()).equals(PLACE)
      expect(quick(swipes)).to.have.length(4)
    }
  })

  it('tries again where the tab bar is back to its full size', async function () {
    const { m, swipes, offset, small } = phone({ offset: 900, wide: 2 })
    await pin(m)
    expect(offset()).equals(PLACE)
    expect(small()).equals(true)
    expect(quick(swipes).length).above(2)
  })

  it('draws the same picture from any start', async function () {
    const pictures: Buffer[] = []
    for (const start of [0, 904, 1500]) {
      const { m } = phone({ offset: start, flings: pairs(1, 1, 1) })
      await pin(m)
      pictures.push(await m.screenshot())
    }
    expect(pictures[1].equals(pictures[0])).equals(true)
    expect(pictures[2].equals(pictures[0])).equals(true)
  })

  it("rests there whatever the header's bottom reads", async function () {
    for (const before of [0, 1]) {
      const { m, offset } = phone({ offset: 0 })
      for (let read = 0; read < before; read++) await m.hierarchy()
      await pin(m)
      expect(offset()).equals(PLACE)
    }
  })

  it('measures by the largest window where the root has no bounds', async function () {
    const { m, swipes, offset } = phone({ offset: 0 })
    const screen = m.hierarchy
    m.hierarchy = async () => ({
      children: [
        { bounds: { x: 0, y: 0, width: 100, height: 10 } },
        await screen()
      ]
    })
    await pin(m)
    expect(offset()).equals(PLACE)
    // The page is 2000 units tall, and no finger leaves the screen.
    for (const { startY, endY } of swipes)
      expect(Math.max(startY, endY)).most(SCREEN.height)
    m.hierarchy = async () => ({ children: [{ children: [await screen()] }] })
    expect(await failure(pin(m))).includes('No screen size to pin Throws by')
  })

  it('scrolls to an anchor the tree does not list yet', async function () {
    const { m, offset } = phone({ offset: 900, listed: false })
    await pin(m)
    expect(offset()).equals(PLACE)
  })

  it('waits for a page that is still moving, and fails on one that never stops', async function () {
    const { m, offset } = phone({ offset: 900, drifts: [6, 3] })
    await pin(m)
    expect(offset()).equals(PLACE)
    const moving = phone({
      offset: 900,
      drifts: Array.from({ length: 400 }, (_, i) => (i % 2 === 0 ? 3 : -3))
    })
    expect(await failure(pin(moving.m))).includes(
      'The page would not stand still to pin Throws'
    )
  })

  it('reads again where the page moved the anchor out of the box its tree gave', async function () {
    for (const slip of [90, -90]) {
      const { m, offset } = phone({ offset: 900, slips: [slip] })
      await pin(m)
      expect(offset()).equals(PLACE)
    }
  })

  it('fails with how far off a page is that never gets there', async function () {
    const lost = phone({
      offset: 900,
      flings: pairs(1, ...Array.from({ length: 48 }, () => 3))
    })
    expect(await failure(pin(lost.m))).includes(
      'Throws rests -1 pixels from its place, the tab bar 70 by 35 where 70 by 35 is wanted, after 48 moves'
    )
    const ended = phone({ offset: 900, end: PLACE - 9 })
    expect(await failure(pin(ended.m))).includes(
      'Throws rests 9 pixels from its place, the tab bar 70 by 35 where 70 by 35 is wanted, after 3 moves'
    )
  })

  it('says how far short a page ends', async function () {
    const five = phone({ offset: 900, end: PLACE - 15 })
    expect(await failure(pin(five.m))).includes(
      'Throws rests 15 pixels from its place, the tab bar 70 by 35 where 70 by 35 is wanted, after 3 moves'
    )
    // Its middle, 10 under its top, is wanted at 140; it all shows.
    const twenty = await failure(pin(phone({ offset: 900, end: PLACE - 60 }).m))
    expect(twenty).includes(
      'Throws came no nearer than 24 units to where 6 drags were to bring it: it was at 154'
    )
    expect(twenty).not.includes('between')
  })

  it("takes back what a drag stopped by the page's end taught", async function () {
    const { m, swipes } = phone({ offset: 900, end: PLACE - 15 })
    await failure(pin(m))
    // Each drag to the place is the last before a pair of flicks, or of all.
    const slow = swipes.filter(
      ({ duration }, at) =>
        duration >= 500 && (swipes[at + 1]?.duration ?? 0) < 500
    )
    // Past the first, which `near` made: 36 or so and the slop, 3, 8, 3.
    expect(slow.slice(1).map(({ startY, endY }) => startY - endY)).deep.equals([
      39, 49, 39
    ])
  })

  it('learns from each drag that falls short on another row', async function () {
    // In turn: near, flick, drag, flick, drag, flick, drag. The drags lose 6,
    // then 7 and 7 units.
    const { m, swipes, offset } = phone({
      offset: 900,
      lags: [0, 0, 9, 0, 12, 0, 12]
    })
    await pin(m)
    expect(offset()).equals(PLACE)
    expect(quick(swipes)).to.have.length(6)
  })

  it('fails with where the last drag ended, not where a try left out parked the page', async function () {
    const threes = Array.from({ length: 47 }, () => 3)
    const parked = phone({ offset: 900, flings: pairs(1, 1, ...threes) })
    expect(await failure(pin(parked.m))).includes(
      'Throws rests -1 pixels from its place, the tab bar 70 by 35 where 70 by 35 is wanted, after 48 moves'
    )
    const never = phone({ offset: 900, flings: pairs(2, ...threes) })
    expect(await failure(pin(never.m))).includes(
      'Throws was never dragged to its place in 48 moves'
    )
  })

  it('fails with the size of a tab bar that never gets small', async function () {
    const { m } = phone({ offset: 900, wide: Infinity })
    expect(await failure(pin(m))).includes(
      'Throws rests 0 pixels from its place, the tab bar 100 by 40 where 70 by 35 is wanted, after 48 moves'
    )
  })

  it('names what is missing', async function () {
    const { m } = phone({ offset: 900 })
    expect(
      await failure(pinToPixel(m, 'Bats', { header: ['Back'], drawnAt: 140 }))
    ).includes('No Bats on screen to pin under the header')
    expect(
      await failure(
        pinToPixel(m, 'Throws', { header: ['Teams'], drawnAt: 140 })
      )
    ).includes('No header (Teams) to pin Throws under')
    const blank = phone({ offset: 900, blank: true })
    expect(await failure(pin(blank.m))).includes('Nothing is drawn in Throws')
    const short = phone({ offset: 0, end: 300 })
    expect(await failure(pin(short.m))).includes(
      'Throws came no nearer than 330 units to where 6 drags were to bring it: it was at 460, not all of it between 40 and 360'
    )
  })

  describe("on an Android phone, whose tree counts in the picture's pixels", function () {
    /**
     * A page with the anchor's text 10 under its box's top, 1000 down the
     * page. Slow drags up the screen lose `losses` pixels, in turn.
     */
    const android = (
      losses: number[],
      end = Infinity
    ): { m: any; swipes: any[]; textAt: () => number } => {
      const screen = { x: 0, y: 0, width: 1080, height: 2340 }
      const swipes: any[] = []
      const drawn = new Map<number, Buffer>()
      let offset = 0
      let drag = 0
      const m = {
        waitForAnimationToEnd: async () => undefined,
        hierarchy: async () => ({
          bounds: screen,
          children: [
            { text: 'Back', bounds: { x: 36, y: 97, width: 144, height: 144 } },
            {
              text: 'Throws',
              bounds: { x: 100, y: 990 - offset, width: 800, height: 70 }
            }
          ]
        }),
        screenshot: async () => {
          const before = drawn.get(offset)
          if (before != null) return before
          const png = PNG.sync.write(
            picture(1080, 2340, [
              { x: 400, y: 1000 - offset, width: 90, height: 40, color: 0 }
            ]),
            { filterType: 0, deflateLevel: 0 }
          )
          drawn.set(offset, png)
          return png
        },
        swipe: async (swipe: any) => {
          swipes.push(swipe)
          const far = swipe.startY - swipe.endY
          const slow = swipe.duration >= 500
          const lost = slow && far > 0 ? losses[drag++ % losses.length] : 27
          offset = Math.min(
            end,
            offset + Math.sign(far) * Math.max(0, Math.abs(far) - lost)
          )
        }
      }
      return { m, swipes, textAt: () => 1000 - offset }
    }
    const place = { header: ['Back'], drawnAt: 578 }

    it('goes on past drags a pixel or two off, at the pace of an iPhone', async function () {
      // The first brings it near. Each after that is off by what it loses
      // more or fewer than the one before.
      const { m, swipes, textAt } = android([27, 28, 27, 29, 28, 30, 30])
      await pinToPixel(m, 'Throws', place)
      expect(textAt()).equals(578)
      expect(quick(swipes)).to.have.length(12)
      const { startY, endY, duration } = swipes[swipes.length - 1]
      expect(duration).equals((startY - endY) * 20)
    })

    it('fails where the page ends points short', async function () {
      const { m } = android([27], 1000 - 578 - 9)
      expect(await failure(pinToPixel(m, 'Throws', place))).includes(
        'Throws rests 9 pixels from its place, the tab bar none where none is wanted, after 3 moves'
      )
    })
  })

  it("keeps the screen's picture and tree under the name it is given", async function () {
    const dir = mkdtempSync(join(tmpdir(), 'pinned-page-'))
    try {
      const tree = { text: 'Throws', children: [] }
      await keepScreen(
        {
          screenshot: async () => new Uint8Array([7]),
          hierarchy: async () => tree
        },
        join(dir, 'page')
      )
      expect(readdirSync(dir).sort()).deep.equals(['page.json', 'page.png'])
      expect([...readFileSync(join(dir, 'page.png'))]).deep.equals([7])
      expect(
        JSON.parse(readFileSync(join(dir, 'page.json'), 'utf8'))
      ).deep.equals(tree)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  describe('pictureInPlace', function () {
    /** Runs the steps, each failing with what it is given; answers what ran. */
    const steps = async (
      fails: { pin?: Error; compare?: Error; keep?: Error; rest?: Error } = {}
    ): Promise<{ ran: string[]; error?: any }> => {
      const ran: string[] = []
      const step = async (name: string, error?: Error): Promise<void> => {
        ran.push(name)
        if (error != null) throw error
      }
      try {
        await pictureInPlace({
          pin: async () => {
            await step('pin', fails.pin)
          },
          compare: async () => {
            await step('compare', fails.compare)
          },
          keep: async () => {
            await step('keep', fails.keep)
          },
          rest: async placed => {
            await step(`rest ${String(placed)}`, fails.rest)
          }
        })
      } catch (error) {
        return { ran, error }
      }
      return { ran }
    }
    const astray = new OutOfPlace('Throws rests 9 pixels from its place')

    it('compares the picture of a page in its place, and goes on', async function () {
      expect(await steps()).deep.equals({
        ran: ['pin', 'compare', 'rest true']
      })
      const error = new Error('Not saved')
      expect((await steps({ rest: error })).error).equals(error)
      expect(await steps({ compare: error })).deep.equals({
        ran: ['pin', 'compare'],
        error
      })
    })

    it('keeps a page out of its place, compares none, and fails once the rest has run', async function () {
      const { ran, error } = await steps({ pin: astray })
      expect(ran).deep.equals(['pin', 'keep', 'rest false'])
      expect(error).equals(astray)
    })

    it('runs the rest and fails with the placement where the page cannot be kept', async function () {
      const keep = new Error('No space left')
      const { ran, error } = await steps({ pin: astray, keep })
      expect(ran).deep.equals(['pin', 'keep', 'rest false'])
      expect(error).equals(astray)
    })

    it('keeps both errors where the rest fails too', async function () {
      const rest = new Error('Not saved')
      const { error } = await steps({ pin: astray, rest })
      expect(error.message).equals(
        'Throws rests 9 pixels from its place. The steps after it failed too: Not saved'
      )
      expect(error.errors).deep.equals([astray, rest])
    })

    it('ends at once on any other error, as a phone that is gone', async function () {
      const error = new Error('No such device')
      expect(await steps({ pin: error })).deep.equals({ ran: ['pin'], error })
    })

    it("takes a page's own failure for one out of its place", async function () {
      const ended = phone({ offset: 900, end: PLACE - 9 })
      let rested = false
      const run = pictureInPlace({
        pin: async () => {
          await pin(ended.m)
        },
        compare: async () => {
          throw new Error('compared')
        },
        keep: async () => {},
        rest: async () => {
          rested = true
        }
      })
      expect(await failure(run)).includes('Throws rests 9 pixels')
      expect(rested).equals(true)
    })
  })
})

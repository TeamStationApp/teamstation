import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, it } from 'mocha'

import {
  barTotal,
  centre,
  chipFor,
  chipRowClip,
  chipRowOf,
  chromePageBottom,
  clockSeconds,
  dragAlong,
  findExact,
  findWebView,
  flatten,
  type Found,
  type HierarchyNode,
  knobFraction,
  passwordField,
  playerRect,
  playerZones,
  pngHeight,
  pngWidth,
  sampleScreens,
  screenshotWidth,
  scrollToFit,
  statusBarBottomOf,
  takeLength,
  toPixels
} from './device'

/**
 * An iPhone's game page from a real run, the inline player playing: the
 * app's raw tree, with every text and id but the player's own replaced by
 * invented strings.
 */
function gamePage(): HierarchyNode {
  return JSON.parse(
    readFileSync(join(__dirname, 'fixtures', 'gamePageIos.json'), 'utf8')
  ) as HierarchyNode
}

/** A copy of `node` with the player's picture layer no longer named, as Safari's tree has it. */
function withoutZones(node: HierarchyNode): HierarchyNode {
  return {
    ...node,
    ...(node.id === 'gameVideoZones' ? { id: 'node 0' } : {}),
    ...(node.children == null
      ? {}
      : { children: node.children.map(withoutZones) })
  }
}

/** The first 24 bytes of a PNG of this width. */
function png(width: number): Uint8Array {
  const bytes = new Uint8Array(24)
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0)
  bytes.set(
    [
      (width >>> 24) & 255,
      (width >>> 16) & 255,
      (width >>> 8) & 255,
      width & 255
    ],
    16
  )
  return bytes
}

const TREE = {
  type: 'Application',
  text: 'Safari',
  bounds: { x: 0, y: 0, width: 393, height: 852 },
  children: [
    {
      type: 'StaticText',
      text: 'Sign in to TeamStation',
      bounds: { x: 47, y: 214, width: 299, height: 38 }
    },
    {
      type: 'Button',
      text: 'Sign in',
      bounds: { x: 33, y: 483, width: 327, height: 48 }
    },
    {
      type: 'StaticText',
      text: 'Sign in',
      bounds: { x: 60, y: 70, width: 59, height: 25 }
    },
    {
      type: 'Other',
      text: 'Hidden',
      bounds: { x: 0, y: 0, width: 0, height: 0 }
    },
    {
      type: 'Other',
      children: [
        {
          type: 'Image',
          text: 'Home angle',
          bounds: { x: 0, y: 300, width: 393, height: 221 }
        }
      ]
    },
    { type: 'Other', text: 'no bounds' }
  ]
}

describe('playback probe: device', function () {
  it('flattens the tree to nodes with text and a place', function () {
    const nodes = flatten(TREE)
    assert.deepEqual(
      nodes.map(node => node.text),
      [
        'Safari',
        'Sign in to TeamStation',
        'Sign in',
        'Sign in',
        'Hidden',
        'Home angle'
      ]
    )
  })

  it('finds by exact text and type, never by substring, and skips what has no size', function () {
    const nodes = flatten(TREE)
    assert.deepEqual(
      findExact(nodes, 'Sign in', 'Button').map(node => node.rect),
      [{ x: 33, y: 483, w: 327, h: 48 }]
    )
    assert.equal(findExact(nodes, 'Sign in').length, 2)
    assert.equal(findExact(nodes, 'Hidden').length, 0)
    assert.deepEqual(
      findExact(nodes, / angle$/).map(node => node.text),
      ['Home angle']
    )
  })

  it('aims at a centre, and scales points to pixels', function () {
    assert.deepEqual(centre({ x: 33, y: 483, w: 327, h: 48 }), {
      x: 197,
      y: 507
    })
    // The last chip of a row running off a 393-wide screen: its visible part.
    assert.deepEqual(
      centre({ x: 334, y: 382, w: 101, h: 48 }, { width: 393, height: 852 }),
      { x: 364, y: 406 }
    )
    assert.deepEqual(toPixels({ x: 10, y: 20, w: 30, h: 40 }, 3), {
      x: 30,
      y: 60,
      w: 90,
      h: 120
    })
    assert.equal(pngWidth(png(1179)), 1179)
    assert.throws(() => pngWidth(new Uint8Array(10)), /not a PNG/)
  })

  it('reads a screenshot width from a PNG or a JPEG frame header', function () {
    assert.equal(screenshotWidth(png(1080)), 1080)
    // SOI, an APP0 segment, a DQT segment, then a baseline SOF0 of 2340x1080.
    const jpeg = new Uint8Array([
      0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x4a, 0x46, 0xff, 0xdb, 0x00, 0x03,
      0x00, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x09, 0x24, 0x04, 0x38, 0x03
    ])
    assert.equal(screenshotWidth(jpeg), 1080)
    assert.throws(
      () => screenshotWidth(new Uint8Array([0xff, 0xd8, 0xff, 0xd9])),
      /not a PNG or a JPEG/
    )
    assert.throws(() => screenshotWidth(new Uint8Array(10)), /not a PNG/)
  })

  it('drags along a track between fractions, kept on the track, in percentages of the screen', function () {
    const screen = { width: 1080, height: 2400 }
    assert.deepEqual(
      dragAlong({ x: 179, y: 2170, w: 723, h: 189 }, 0.0034, 0.25, screen),
      {
        start: '16.80%,94.35%',
        end: '33.31%,94.35%',
        duration: 600
      }
    )
    assert.deepEqual(
      dragAlong(
        { x: 0, y: 0, w: 100, h: 10 },
        -1,
        2,
        { width: 200, height: 100 },
        900
      ),
      {
        start: '0.00%,5.00%',
        end: '50.00%,5.00%',
        duration: 900
      }
    )
    // A landscape track measured against the portrait screen: refused before
    // Mason sees a percentage over 100.
    assert.throws(
      () =>
        dragAlong({ x: 160, y: 349, w: 450, h: 17 }, 0, 1, {
          width: 393,
          height: 852
        }),
      /drag point 610 is off a screen 393x852/
    )
    assert.throws(
      () =>
        dragAlong({ x: 0, y: 0, w: 10, h: 10 }, 0, 1, { width: 0, height: 0 }),
      /off a screen 0x0/
    )
  })

  it('finds the password field only under its label, secure on iOS or focused on Android', function () {
    const label = { x: 33, y: 390, w: 74, h: 17 }
    const ios = {
      children: [
        {
          type: 'TextField',
          text: 'E-mail address',
          bounds: { x: 33, y: 322, width: 327, height: 48 }
        },
        {
          type: 'SecureTextField',
          text: 'Password',
          bounds: { x: 33, y: 415, width: 327, height: 48 }
        }
      ]
    }
    assert.deepEqual(passwordField(ios, label), {
      x: 33,
      y: 415,
      w: 327,
      h: 48
    })
    const android = (focusedY: number): HierarchyNode => ({
      children: [
        {
          type: 'EditText',
          focused: focusedY === 1140,
          bounds: { x: 84, y: 1140, width: 910, height: 128 }
        },
        {
          type: 'EditText',
          focused: focusedY === 1400,
          bounds: { x: 84, y: 1400, width: 910, height: 128 }
        }
      ]
    })
    const androidLabel = { x: 84, y: 1330, w: 220, h: 47 }
    assert.deepEqual(passwordField(android(1400), androidLabel), {
      x: 84,
      y: 1400,
      w: 910,
      h: 128
    })
    // The e-mail field has the keyboard: refuse.
    assert.equal(passwordField(android(1140), androidLabel), null)
    assert.equal(passwordField({ children: [] }, androidLabel), null)
  })

  it('finds a chip in the Primary row, not the navigation button of the same name', function () {
    const nodes = flatten({
      children: [
        {
          type: 'View',
          text: 'Primary',
          bounds: { x: 65, y: 1368, width: 234, height: 129 }
        },
        {
          type: 'TextView',
          text: 'Home',
          bounds: { x: 364, y: 1407, width: 103, height: 50 }
        },
        {
          type: 'View',
          text: 'Home',
          bounds: { x: 317, y: 1368, width: 197, height: 129 }
        },
        {
          type: 'Button',
          text: 'Home',
          bounds: { x: 80, y: 2100, width: 53, height: 53 }
        }
      ]
    })
    assert.deepEqual(chipFor(nodes, 'Home')?.rect, {
      x: 317,
      y: 1368,
      w: 197,
      h: 129
    })
    assert.equal(chipFor(nodes, '3rd'), null)
    assert.equal(chipFor(nodes.slice(1), 'Home'), null)
    // The floating navigation's square Home button, level with the chips on a
    // short live page, is not the Home chip.
    const level = [
      ...nodes.filter(node => node.text === 'Primary'),
      {
        type: 'Button',
        text: 'Home',
        rect: { x: 80, y: 1380, w: 110, h: 110 }
      }
    ]
    assert.equal(chipFor(level, 'Home'), null)
  })

  it('finds a chip in a row recorded before a swipe carried Primary away', function () {
    const before = flatten({
      children: [
        {
          type: 'View',
          text: 'Primary',
          bounds: { x: 65, y: 1368, width: 234, height: 129 }
        }
      ]
    })
    const row = chipRowOf(before)
    assert.deepEqual(row, { rowY: 1432.5, rowH: 129 })
    assert.equal(chipRowOf([]), null)
    // Swiped: Primary has left the tree, All angles has come on.
    const after = flatten({
      children: [
        {
          type: 'View',
          text: 'All angles',
          bounds: { x: 700, y: 1368, width: 290, height: 129 }
        },
        {
          type: 'Button',
          text: 'All angles',
          bounds: { x: 700, y: 2100, width: 290, height: 129 }
        }
      ]
    })
    assert.deepEqual(chipFor(after, 'All angles', row ?? undefined)?.rect, {
      x: 700,
      y: 1368,
      w: 290,
      h: 129
    })
    // Without the recorded row, no Primary is no chip.
    assert.equal(chipFor(after, 'All angles'), null)
  })

  it('anchors the row on any angle chip, and sees which edge cuts it', function () {
    // The glass tab strip scrolled to Primary on a 1080-wide phone: 1st is
    // cut by the left edge, All angles fits on the right.
    const labels = ['Primary', 'Home', '1st', '3rd', 'All angles']
    const chip = (text: string, x: number, width: number): HierarchyNode => ({
      type: 'View',
      text,
      bounds: { x, y: 1056, width, height: 106 }
    })
    const nodes = flatten({
      children: [
        chip('1st', 0, 40),
        chip('Home', 130, 180),
        chip('3rd', 330, 120),
        chip('Primary', 460, 262),
        chip('All angles', 740, 230),
        // The floating navigation's Home: level with nothing, and square.
        {
          type: 'View',
          text: 'Home',
          bounds: { x: 240, y: 1990, width: 130, height: 130 }
        }
      ]
    })
    const row = chipRowOf(nodes, labels)
    assert.deepEqual(row, { rowY: 1109, rowH: 106 })
    assert.deepEqual(chipRowClip(nodes, row, labels, 1080), {
      left: true,
      right: false
    })
    // Primary scrolled off: another angle still marks the row.
    assert.deepEqual(
      chipRowOf(
        nodes.filter(n => n.text !== 'Primary'),
        labels
      ),
      row
    )
    assert.equal(chipRowOf(nodes.filter(n => n.text !== 'Primary')), null)
    // Cut on the right instead.
    const shifted = flatten({
      children: [chip('Primary', 600, 262), chip('All angles', 880, 200)]
    })
    assert.deepEqual(chipRowClip(shifted, row, labels, 1080), {
      left: false,
      right: true
    })
  })

  it('finds square and cut chips under the Camera angles strip', function () {
    // An S23 after a tap on Home: the strip is inset from the screen's
    // edges, 1st is a sliver its left edge cuts, 3rd is square.
    const chip = (text: string, x: number, width: number): HierarchyNode => ({
      type: 'View',
      text,
      bounds: { x, y: 1037, width, height: 144 },
      children: [
        { type: 'TextView', text, bounds: { x, y: 1079, width, height: 60 } }
      ]
    })
    const page = (...chips: HierarchyNode[]): Found[] =>
      flatten({
        children: [
          {
            type: 'View',
            text: 'Camera angles',
            bounds: { x: 66, y: 1025, width: 948, height: 168 },
            children: chips
          },
          // The floating navigation's Home, level with the strip but not in it.
          {
            type: 'View',
            text: 'Home',
            bounds: { x: 300, y: 1040, width: 130, height: 130 }
          }
        ]
      })
    const cut = page(
      chip('1st', 66, 55),
      chip('3rd', 121, 144),
      chip('Primary', 273, 240),
      chip('All angles', 712, 278)
    )
    const row = chipRowOf(cut, ['Primary'])
    assert.deepEqual(row, { rowY: 1109, rowH: 168, left: 66, right: 1014 })
    if (row == null) return
    assert.deepEqual(chipFor(cut, '3rd', row)?.rect, {
      x: 121,
      y: 1037,
      w: 144,
      h: 144
    })
    assert.deepEqual(chipFor(cut, '1st', row)?.rect.w, 55)
    assert.equal(chipFor(cut, 'Home', row), null)
    assert.deepEqual(chipRowClip(cut, row, ['1st', 'All angles'], 1080), {
      left: true,
      right: false
    })
    // A sliver too thin to hit is not tapped: the row is swiped instead.
    assert.equal(chipFor(page(chip('1st', 66, 12)), '1st', row), null)
    // iOS keeps a scrolled-off chip's whole frame: off the strip it is not
    // found, and one the edge cuts is tapped on the part that shows.
    assert.equal(chipFor(page(chip('1st', -150, 144)), '1st', row), null)
    assert.equal(chipFor(page(chip('1st', -100, 144)), '1st', row), null)
    assert.deepEqual(chipFor(page(chip('1st', -40, 144)), '1st', row)?.rect, {
      x: 66,
      y: 1037,
      w: 38,
      h: 144
    })
  })

  it("measures the inline player's picture, not its corner button", function () {
    const root = gamePage()
    const button = findExact(flatten(root), 'Watch full screen')[0]
    // The button is the picture's top-right quarter.
    assert.deepEqual(button.rect, { x: 288, y: 393, w: 92, h: 52 })
    // The app's tree names the picture's own layer.
    const zones = { x: 13, y: 393, w: 367, h: 206 }
    assert.deepEqual(playerZones(root), zones)
    assert.deepEqual(playerRect(root, button), zones)
    assert.deepEqual(playerRect(root, undefined), zones)
    // Safari's tree has no such layer: four times the button.
    const safari = withoutZones(root)
    assert.equal(playerZones(safari), null)
    assert.deepEqual(playerRect(safari, button), {
      x: 12,
      y: 393,
      w: 368,
      h: 208
    })
    // Chrome's page has no raw tree at all: the button alone.
    assert.deepEqual(playerRect(undefined, button), {
      x: 12,
      y: 393,
      w: 368,
      h: 208
    })
    // Neither the layer nor the button: no player.
    assert.equal(playerRect(safari, undefined), null)
    assert.equal(playerRect(undefined, undefined), null)
    // A layer with no size is not the picture.
    assert.equal(
      playerZones({
        id: 'gameVideoZones',
        bounds: { x: 0, y: 0, width: 0, height: 0 }
      }),
      null
    )
  })

  it('scrolls just enough to lift the chips clear without sticking the player', function () {
    // Pixel 8: player at 1444, chips end 2176, of 2400.
    assert.deepEqual(scrollToFit(1444, 2176, 2400), {
      start: '92%,60%',
      end: '92%,39%',
      duration: 300
    })
    assert.equal(scrollToFit(800, 1500, 2400), null)
    // Chips far down, player near the top: the player's limit wins.
    assert.deepEqual(scrollToFit(400, 2300, 2400), {
      start: '92%,60%',
      end: '92%,51%',
      duration: 300
    })
    // iPhone, a live game: the player covers 60 %, so the drag starts just
    // above it, where it moves the page and does not scrub.
    assert.deepEqual(scrollToFit(433, 700, 847, 638), {
      start: '92%,48%',
      end: '92%,35%',
      duration: 300
    })
    // Player tucked under the top, nothing above it: just below it.
    assert.deepEqual(scrollToFit(20, 600, 847, 500), {
      start: '92%,62%',
      end: '92%,68%',
      duration: 300
    })
    // Player above the screen: back down.
    assert.deepEqual(scrollToFit(-200, 400, 2400), {
      start: '92%,30%',
      end: '92%,46%',
      duration: 300
    })
  })

  it('reads the knob off the times either side of the track', function () {
    const track = { x: 68, y: 690, w: 257, h: 72 }
    const nodes = flatten({
      children: [
        {
          type: 'StaticText',
          text: '3:07',
          bounds: { x: 23, y: 730, width: 26, height: 16 }
        },
        {
          type: 'StaticText',
          text: '1:33:50',
          bounds: { x: 336, y: 730, width: 42, height: 16 }
        },
        {
          type: 'StaticText',
          text: '0:00',
          bounds: { x: 23, y: 100, width: 26, height: 16 }
        }
      ]
    })
    assert.equal(clockSeconds('1:33:50'), 5630)
    assert.equal(clockSeconds('3:07'), 187)
    assert.equal(clockSeconds('ready'), null)
    assert.ok(Math.abs((knobFraction(nodes, track) ?? 0) - 187 / 5630) < 1e-9)
    assert.equal(knobFraction(nodes.slice(0, 1), track), null)
    assert.equal(
      knobFraction(
        [...nodes.slice(0, 1), { ...nodes[1], text: '0:00' }],
        track
      ),
      null
    )
    // The take's length comes from the right-hand clock, and a missing or
    // 0:00 clock is a reason, never a length of 0.
    assert.deepEqual(barTotal(nodes, track), { seconds: 5630 })
    assert.deepEqual(barTotal(nodes.slice(0, 1), track), {
      reason: "no clock beside the scrub bar's right end"
    })
    assert.deepEqual(
      barTotal([...nodes.slice(0, 1), { ...nodes[1], text: '0:00' }], track),
      { reason: "the scrub bar's length reads 0:00" }
    )
    assert.deepEqual(barTotal([nodes[2]], track), {
      reason: "no clock beside the scrub bar's right end"
    })
    // Safari's bar can keep 0:00 while the take plays: the player's own
    // readout gives the length then, and with neither the reason names both.
    const zero = [...nodes.slice(0, 1), { ...nodes[1], text: '0:00' }]
    assert.deepEqual(takeLength(nodes, track), { seconds: 5630, from: 'bar' })
    assert.deepEqual(
      takeLength(
        [
          ...zero,
          {
            type: 'StaticText',
            text: 'Home  buf 55.5s  ready 4  at 142.5  to 142.5  end 5630.3  net 2  playing  ok',
            rect: { x: 0, y: 0, w: 10, h: 10 }
          }
        ],
        track
      ),
      { seconds: 5630.3, from: 'readout' }
    )
    assert.deepEqual(takeLength(zero, track), {
      reason:
        "the scrub bar's length reads 0:00, and no player readout gives an end"
    })
  })

  it('samples screenshots until the deadline, stamped halfway through each call', async function () {
    const dir = mkdtempSync(join(tmpdir(), 'pbr-device-'))
    try {
      let clock = 1000
      const slept: number[] = []
      const shots = await sampleScreens(
        {
          screenshot: async () => {
            clock += 200
            return png(1179)
          }
        },
        join(dir, 'shots'),
        2000,
        500,
        7,
        () => clock,
        async ms => {
          slept.push(ms)
          clock += ms
        }
      )
      assert.deepEqual(
        shots.map(shot => shot.atMs),
        [1100, 1600]
      )
      assert.deepEqual(
        shots.map(shot => [shot.askedMs, shot.returnedMs, shot.capturedMs]),
        [
          [1000, 1200, undefined],
          [1500, 1700, undefined]
        ]
      )
      assert.deepEqual(slept, [300, 300])
      assert.ok(existsSync(join(dir, 'shots', '000008.png')))
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("takes a driver's own capture time for a screenshot that reports one", async function () {
    const dir = mkdtempSync(join(tmpdir(), 'pbr-device-'))
    try {
      let clock = 1000
      const shots = await sampleScreens(
        {
          screenshot: async () => {
            const capturedAtMs = clock + 50
            clock += 3000
            return { png: png(1179), capturedAtMs }
          }
        },
        join(dir, 'shots'),
        1001,
        500,
        1,
        () => clock,
        async () => {}
      )
      assert.deepEqual(shots, [
        {
          atMs: 1050,
          file: join(dir, 'shots', '000001.png'),
          askedMs: 1000,
          returnedMs: 4000,
          capturedMs: 1050
        }
      ])
      assert.equal(pngWidth(readFileSync(shots[0].file)), 1179)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('reads a PNG height, the web view and the status bar from the tree', function () {
    const bytes = new Uint8Array(24)
    bytes.set([0x89, 0x50, 0x4e, 0x47], 0)
    bytes.set([0, 0, 0x04, 0x38], 16)
    bytes.set([0, 0, 0x09, 0x24], 20)
    assert.equal(pngWidth(bytes), 1080)
    assert.equal(pngHeight(bytes), 2340)
    assert.throws(() => pngHeight(new Uint8Array(4)), /not a PNG/)
    const root: HierarchyNode = {
      children: [
        {
          id: 'com.android.systemui:id/status_bar_container',
          bounds: { x: 0, y: 0, width: 1080, height: 128 }
        },
        {
          type: 'FrameLayout',
          children: [
            {
              type: 'WebView',
              bounds: { x: 0, y: 300, width: 1080, height: 1900 }
            }
          ]
        }
      ]
    }
    assert.deepEqual(findWebView(root), {
      x: 0,
      y: 300,
      width: 1080,
      height: 1900
    })
    assert.equal(findWebView({ type: 'WebView' }), null)
    assert.equal(chromePageBottom(root), 2200)
    assert.equal(chromePageBottom({ type: 'FrameLayout' }), null)
    // Chrome 158 on a Pixel 10: the page's view is a FrameLayout labelled
    // "Web View", with Chrome's bottom toolbar drawn over its foot.
    const pixel10: HierarchyNode = {
      type: 'FrameLayout',
      children: [
        {
          type: 'FrameLayout',
          id: 'com.android.chrome:id/compositor_view_holder',
          bounds: { x: 0, y: 173, width: 1080, height: 2251 },
          children: [
            {
              type: 'FrameLayout',
              text: 'Web View',
              bounds: { x: 0, y: 173, width: 1080, height: 2251 }
            }
          ]
        },
        {
          type: 'FrameLayout',
          id: 'com.android.chrome:id/bottom_container_slot',
          bounds: { x: 0, y: 2214, width: 1080, height: 147 }
        }
      ]
    }
    assert.deepEqual(findWebView(pixel10), {
      x: 0,
      y: 173,
      width: 1080,
      height: 2251
    })
    assert.equal(chromePageBottom(pixel10), 2214)
    assert.equal(statusBarBottomOf(root), 128)
    assert.equal(statusBarBottomOf({ children: [{ id: 'other' }] }), 0)
  })
})

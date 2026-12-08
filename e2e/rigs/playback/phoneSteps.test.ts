import assert from 'node:assert/strict'

import { describe, it } from 'mocha'

import type { Found } from './device'
import {
  anglesShown,
  CARD_SWIPE,
  checkLiveAngles,
  chipRowSwipe,
  CLOSE_TAPS,
  CLOSE_WITHIN_MS,
  closeAttempt,
  describeCameras,
  scrollForCard,
  SHEET_DRAG,
  tileAboveBar
} from './phoneSteps'
import { contentRect, counterBox, labelBox } from './testPattern'

const node = (text: string, x: number, y: number, w = 80, h = 40): Found => ({
  type: 'Other',
  text,
  rect: { x, y, w, h }
})

const inside = (
  box: { x: number; y: number; w: number; h: number },
  tile: { x: number; y: number; w: number; h: number }
): boolean =>
  box.x >= tile.x &&
  box.y >= tile.y &&
  box.x + box.w <= tile.x + tile.w &&
  box.y + box.h <= tile.y + tile.h

describe('playback probe: phone steps', function () {
  it('keeps the tile whole for the pattern and cuts motion short of the scrub line', function () {
    // The lowest of four stacked tiles on an iPhone, the bar across its foot.
    const tile = { x: 0, y: 560, w: 393, h: 221 }
    const track = { x: 60, y: 740, w: 270, h: 20 }
    const { picture, rect } = tileAboveBar(tile, track)
    assert.deepEqual(picture, tile)
    assert.deepEqual(rect, { x: 0, y: 560, w: 393, h: 160 })
    // The counter and the name, read from the whole tile, sit inside it and
    // above the bar.
    const counter = counterBox(contentRect(picture))
    assert.ok(inside(counter, tile))
    assert.ok(counter.y + counter.h <= track.y)
    assert.ok(inside(labelBox(contentRect(picture)), tile))
    // Read from the cut tile instead, the box shrank and moved off the counter.
    const cut = counterBox(contentRect(rect))
    assert.ok(cut.w < counter.w && cut.y < counter.y)
    // A tile wholly above the bar is not cut, and one below it keeps a pixel.
    assert.deepEqual(tileAboveBar({ x: 0, y: 0, w: 393, h: 221 }, track).rect, {
      x: 0,
      y: 0,
      w: 393,
      h: 221
    })
    assert.equal(tileAboveBar({ x: 0, y: 800, w: 393, h: 40 }, track).rect.h, 1)
  })

  it('taps three times for the ✕, then pulls the sheet down in the app', function () {
    const close = node('Close', 20, 70, 44, 44)
    const actions: string[] = []
    for (let taps = 0; taps <= CLOSE_TAPS; taps++) {
      actions.push(closeAttempt(undefined, taps, taps * 1500, true).action)
    }
    assert.deepEqual(actions, ['tap', 'tap', 'tap', 'drag'])
    assert.deepEqual(closeAttempt(undefined, 3, 4500, true), {
      action: 'drag',
      swipe: SHEET_DRAG
    })
    // Found on any read, it is tapped.
    assert.deepEqual(closeAttempt(close, 1, 1500, true), {
      action: 'close',
      node: close
    })
    assert.deepEqual(closeAttempt(close, 3, 9000, false), {
      action: 'close',
      node: close
    })
  })

  it('taps three times for the ✕, then fails in a browser, which has no sheet', function () {
    const actions: string[] = []
    for (let taps = 0; taps <= CLOSE_TAPS; taps++) {
      actions.push(closeAttempt(undefined, taps, taps * 1500, false).action)
    }
    assert.deepEqual(actions, ['tap', 'tap', 'tap', 'fail'])
    assert.deepEqual(closeAttempt(undefined, 3, 5600, false), {
      action: 'fail',
      reason: 'no Close on screen after 3 taps in 6 s'
    })
  })

  it('stops tapping for the ✕ once 6 s have gone', function () {
    // An iPhone's tree takes seconds a read: two taps can use the time up.
    assert.equal(
      closeAttempt(undefined, 2, CLOSE_WITHIN_MS - 1, true).action,
      'tap'
    )
    assert.equal(
      closeAttempt(undefined, 2, CLOSE_WITHIN_MS, true).action,
      'drag'
    )
    assert.deepEqual(closeAttempt(undefined, 2, 7200, false), {
      action: 'fail',
      reason: 'no Close on screen after 2 taps in 7 s'
    })
  })

  it('scrolls Home for its card up to three times', function () {
    const seen: string[] = []
    for (let swipes = 0; swipes <= 3; swipes++) {
      seen.push(scrollForCard(false, swipes))
    }
    assert.deepEqual(seen, ['swipe', 'swipe', 'swipe', 'missing'])
    assert.equal(scrollForCard(true, 0), 'found')
    assert.equal(scrollForCard(true, 3), 'found')
    // Upwards, a quick drag.
    assert.deepEqual(CARD_SWIPE, {
      start: '50%,70%',
      end: '50%,35%',
      duration: 300
    })
  })

  it('swipes the chip row leftwards at its own height', function () {
    assert.deepEqual(chipRowSwipe({ rowY: 426, rowH: 48 }, 852), {
      start: '85%,50.00%',
      end: '25%,50.00%',
      duration: 300
    })
  })

  it('lists the angles the game page has a chip for', function () {
    const nodes = [
      node('Primary', 20, 400, 90, 48),
      node('Home', 120, 400, 80, 48),
      node('3rd', 210, 400, 60, 48),
      // The navigation's Home is not a chip, nor a 1st elsewhere on the page.
      node('1st', 20, 700, 60, 48)
    ]
    assert.deepEqual(anglesShown(nodes, ['Primary', 'Home', '1st', '3rd']), [
      'Primary',
      'Home',
      '3rd'
    ])
    // One camera alone has no chips at all.
    assert.deepEqual(anglesShown([], ['Primary', 'Home']), [])
  })

  it("names extra chips and the live game's cameras, asking the server only then", async function () {
    let asked = 0
    const cameras = async (): Promise<unknown> => {
      asked++
      return {
        mine: [
          { id: 'ls_a', label: 'Primary', state: 'live' },
          { id: 'ls_b', label: 'Home', state: 'live' }
        ],
        others: [{ id: 'ls_c', label: '3rd', state: 'live' }]
      }
    }
    assert.equal(
      await checkLiveAngles(['Primary', 'Home'], ['Primary', 'Home'], cameras),
      null
    )
    assert.equal(await checkLiveAngles([], ['Primary'], cameras), null)
    assert.equal(asked, 0)
    assert.equal(
      await checkLiveAngles(
        ['Primary', 'Home', '3rd'],
        ['Primary', 'Home'],
        cameras
      ),
      "the game page shows 3rd, which this run did not send (it sent Primary, Home); the live game's cameras: Primary (ls_a, live), Home (ls_b, live), 3rd (ls_c, live)"
    )
    assert.equal(asked, 1)
  })

  it('says so when the camera list is not one', function () {
    assert.equal(
      describeCameras({ status: 403, body: 'no' }),
      'none listed ({"status":403,"body":"no"})'
    )
    assert.equal(describeCameras(null), 'none listed (null)')
    assert.equal(
      describeCameras({ mine: [], others: [{ id: 'ls_x', label: 'Home' }] }),
      'Home (ls_x, undefined)'
    )
  })
})

import assert from 'node:assert/strict'

import { describe, it } from 'mocha'

import { CARD_HIDE_MS } from '../../../src/app/player/cardScrub'
import type { Found } from './device'
import {
  anglesShown,
  angleTour,
  CARD_RECHECK_MS,
  CARD_SWIPE,
  checkLiveAngles,
  chipRowSwipe,
  CLOSE_TAPS,
  CLOSE_WITHIN_MS,
  closeAttempt,
  counterCovered,
  describeCameras,
  FILM_SLACK_MS,
  filmStart,
  listsGame,
  LIVE_LISTED_WITHIN_MS,
  LIVE_POLL_MS,
  liveCardNotes,
  type LiveListing,
  openingAngle,
  openingTile,
  READOUT_PADDING,
  readoutOverlay,
  readoutSource,
  REVEAL_THEN_OPEN_MS,
  revealThenOpen,
  scrollForCard,
  SHEET_DRAG,
  tileAboveBar,
  waitListedLive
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

  it('reads the readout beside the pictures on Chrome, between batches in a browser, and never in the app', function () {
    assert.equal(readoutSource('web-chrome-android', true), 'page')
    assert.equal(readoutSource('web-safari-ios', false), 'tree')
    assert.equal(readoutSource('ios-app', false), 'none')
    assert.equal(readoutSource('android-app', false), 'none')
  })

  it('taps full screen twice with only a short wait between, well inside the controls showing', async function () {
    const calls: string[] = []
    await revealThenOpen(
      async () => {
        calls.push('tap')
      },
      async ms => {
        calls.push(`wait ${ms}`)
      }
    )
    assert.deepEqual(calls, ['tap', `wait ${REVEAL_THEN_OPEN_MS}`, 'tap'])
    // Even with a slow tap either side, the second lands before they hide.
    assert.ok(REVEAL_THEN_OPEN_MS * 3 < CARD_HIDE_MS)
  })

  it('takes the opening angle from the leftmost chip, whatever its name', function () {
    const nodes = [
      node('Home', 10, 500),
      node('Primary', 100, 500),
      node('1st', 190, 500),
      node('3rd', 280, 500),
      node('All angles', 370, 500),
      // The floating navigation's Home, square and below the row.
      node('Home', 0, 800, 40, 40)
    ]
    const angles = ['Primary', 'Home', '1st', '3rd']
    assert.equal(openingAngle(nodes, angles), 'Home')
    assert.equal(openingAngle([], angles), null)
    assert.deepEqual(openingTile(nodes, angles), { tile: 'Home', named: true })
    // No chip on screen: not guessed.
    assert.deepEqual(openingTile([], angles), {
      tile: 'Primary',
      named: false
    })
    // One angle alone has no chips, and is the picture.
    assert.deepEqual(openingTile([], ['Primary']), {
      tile: 'Primary',
      named: true
    })
  })

  it('tours every other angle, then back to the one it opened on', function () {
    const angles = ['Primary', 'Home', '1st', '3rd']
    assert.deepEqual(angleTour(angles, 'Home'), [
      'Primary',
      '1st',
      '3rd',
      'Home'
    ])
    assert.deepEqual(angleTour(angles, null), ['Home', '1st', '3rd', 'Primary'])
    assert.deepEqual(angleTour(angles, 'Elsewhere'), [
      'Home',
      '1st',
      '3rd',
      'Primary'
    ])
    assert.deepEqual(angleTour(['Primary'], 'Primary'), [])
  })

  it("skips the counter only where the single player's readout covers its box", function () {
    // The inline player on an iPhone, 393 wide, the picture filling it.
    const player = { x: 0, y: 120, w: 393, h: 221 }
    const counter = counterBox(contentRect(player))
    // Three short lines along the bottom: clear of the counter.
    const short = [
      node(
        'playing ready 4 net 2 at 12.3 seekable 0.0–5630.3 buf 10.0–20.0',
        8,
        300,
        377,
        12
      ),
      node('recovering false wants true suspended false', 8, 312, 377, 12),
      node('play@0 playing@1', 8, 324, 377, 12),
      node('Watch full screen', 295, 120, 98, 55)
    ]
    const low = readoutOverlay(short, player)
    assert.deepEqual(low, {
      x: 8 - READOUT_PADDING,
      y: 300 - READOUT_PADDING,
      w: 377 + 2 * READOUT_PADDING,
      h: 36 + 2 * READOUT_PADDING
    })
    assert.equal(counterCovered(counter, low), false)
    // The lines wrapped, Safari's events running to several lines: the
    // overlay climbs over the counter.
    const wrapped = [
      node(
        'paused ready 2 net 2 seeking at 12.3 seekable 0.0–5630.3 buf —',
        8,
        236,
        377,
        24
      ),
      node('recovering true wants true suspended false', 8, 260, 377, 24),
      node(
        'waiting×3@4–9 seeking@9 seeked@10 canplay@10 playing@11 stalled×6@12–40',
        8,
        284,
        377,
        48
      )
    ]
    assert.equal(counterCovered(counter, readoutOverlay(wrapped, player)), true)
    // No readout on screen, or lines elsewhere (the grid's, off this player).
    assert.equal(readoutOverlay([node('Primary', 10, 360)], player), null)
    assert.equal(counterCovered(counter, null), false)
    assert.equal(
      readoutOverlay(
        [
          node(
            'Home      buf 3.2s  ready 4  at 1.0  to 1.0  end —  playing  ok',
            8,
            600,
            377,
            12
          ),
          node('clock 1.0s  playing  ahead ≤ 30s', 8, 612, 377, 12),
          node('', 8, 300, 0, 0)
        ],
        player
      ),
      null
    )
  })

  it("finds the game in the server's live list, and nothing in anything else", function () {
    assert.equal(listsGame([{ gameId: 'g1' }, { gameId: 'g2' }], 'g2'), true)
    assert.equal(listsGame([{ gameId: 'g1' }, null], 'g2'), false)
    assert.equal(listsGame({ status: 401 }, 'g2'), false)
  })

  it('asks the live list until the game shows, and says when', async function () {
    let clock = 1_000_000
    const answers: unknown[] = [
      [],
      new Error('fetch failed'),
      [{ gameId: 'g' }]
    ]
    let asks = 0
    const listing = await waitListedLive(
      async () => {
        const answer = answers[asks++]
        if (answer instanceof Error) throw answer
        return answer
      },
      'g',
      LIVE_LISTED_WITHIN_MS,
      LIVE_POLL_MS,
      () => clock,
      async ms => {
        clock += ms
      }
    )
    assert.equal(listing.listedAfterMs, 2 * LIVE_POLL_MS)
    assert.equal(listing.listedAt, new Date(1_000_000 + 4000).toISOString())
    assert.equal(listing.polls, 3)
  })

  it('gives up on the live list after its bound, keeping the last answer', async function () {
    let clock = 0
    const listing = await waitListedLive(
      async () => [{ gameId: 'other' }],
      'g',
      10_000,
      2000,
      () => clock,
      async ms => {
        clock += ms
      }
    )
    assert.equal(listing.listedAfterMs, null)
    assert.equal(listing.listedAt, null)
    assert.equal(listing.polls, 6)
    assert.equal(listing.last, '[{"gameId":"other"}]')
    // The real clock and wait, for a game listed at once.
    const now = await waitListedLive(async () => [{ gameId: 'g' }], 'g')
    assert.equal(now.polls, 1)
  })

  it("says whose a missing Live now card is, from the server's list and Home", function () {
    const listed: LiveListing = {
      listedAfterMs: 4200,
      listedAt: '2026-12-10T22:43:27.000Z',
      polls: 3,
      last: '[]'
    }
    const never: LiveListing = {
      listedAfterMs: null,
      listedAt: null,
      polls: 31,
      last: '[]'
    }
    const atLoad = liveCardNotes(listed, { atLoad: true, later: null })
    assert.equal(atLoad.length, 2)
    assert.match(atLoad[0], /listed the game 4200 ms after the cameras started/)
    assert.match(atLoad[1], /showed the Live now card at load/)
    const late = liveCardNotes(listed, { atLoad: false, later: true })
    assert.match(
      late[1],
      new RegExp(
        `no Live now card at load, and did ${CARD_RECHECK_MS / 1000} s later`
      )
    )
    assert.match(late[2], /the app .*missed the server notice/)
    const missing = liveCardNotes(listed, { atLoad: false, later: false })
    assert.match(missing[1], /still did not/)
    assert.match(
      missing[2],
      /the app \(the game was listed, but Home did not show it\)/
    )
    const stack = liveCardNotes(never, { atLoad: false, later: false })
    assert.match(stack[0], /did not list the game within 60 s \(31 asks/)
    assert.match(stack[2], /the stack/)
  })

  it('times filmed pictures from when the recording was asked for, noting a slow answer', function () {
    const quick = filmStart({
      askedMs: 1000,
      answeredMs: 1200,
      stopAskedMs: 16_000,
      videoSec: 15
    })
    assert.deepEqual(quick, { fromMs: 1000, note: null })
    // The iPhone's filmed scrub: the answer took 1.7 s.
    const slow = filmStart({
      askedMs: 1000,
      answeredMs: 2700,
      stopAskedMs: 21_000,
      videoSec: 19.7
    })
    assert.equal(slow.fromMs, 1000)
    assert.match(slow.note ?? '', /answered after 1700 ms/)
    assert.match(slow.note ?? '', /put its start 300 ms from then/)
    const long = filmStart({
      askedMs: 1000,
      answeredMs: 1100,
      stopAskedMs: 21_000,
      videoSec: 21
    })
    assert.match(long.note ?? '', /start -1000 ms/)
    assert.ok(FILM_SLACK_MS < 1000)
  })
})

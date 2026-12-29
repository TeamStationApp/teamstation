import assert from 'node:assert/strict'

import { describe, it } from 'mocha'

import { CARD_HIDE_MS } from '../../../src/app/player/cardScrub'
import type { Found } from './device'
import {
  anglesShown,
  angleTour,
  BAR_HIDDEN_MARGIN_MS,
  BAR_TRIES,
  barAttempt,
  barNote,
  type BarTry,
  CARD_RECHECK_MS,
  CARD_SWIPE,
  checkLiveAngles,
  chipRowSwipe,
  chipSearch,
  CLOSE_TAPS,
  CLOSE_WITHIN_MS,
  closeAttempt,
  counterCovered,
  describeCameras,
  FILM_SLACK_MS,
  filmStart,
  latestTouchMs,
  listsGame,
  LIVE_LISTED_WITHIN_MS,
  LIVE_POLL_MS,
  liveCardNotes,
  type LiveListing,
  onlyMissedLanding,
  openingAngle,
  openingTile,
  READOUT_PADDING,
  readoutOverlay,
  readoutSource,
  REVEAL_THEN_OPEN_MS,
  revealThenOpen,
  scrollForCard,
  SCRUB_TRIES,
  scrubAttempt,
  scrubNote,
  SHEET_DRAG,
  tileAboveBar,
  waitListedLive
} from './phoneSteps'
import { contentRect, counterBox, labelBox } from './testPattern'
import { judgeStep } from './verdict'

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
  it('makes a scrub again only when its drag may have come after the controls hid', function () {
    // Measured on an iPhone 15: a drag at most 2.1 s after its reveal landed,
    // and those at 3.9 s only showed the controls again.
    assert.equal(scrubAttempt([2100], false, CARD_HIDE_MS), 'done')
    assert.equal(scrubAttempt([3900], true, CARD_HIDE_MS), 'again')
    // In time and still elsewhere: the app's miss, which fails.
    assert.equal(scrubAttempt([1500], true, CARD_HIDE_MS), 'done')
    assert.equal(scrubAttempt([3900, 1500], true, CARD_HIDE_MS), 'done')
    assert.equal(scrubAttempt([3900, 3700], false, CARD_HIDE_MS), 'done')
    // Late every time: not measured, never a pass.
    const late = Array(SCRUB_TRIES).fill(3900)
    assert.equal(scrubAttempt(late, true, CARD_HIDE_MS), 'late')
    assert.equal(
      scrubNote([3900.4, 1500], 2000),
      'dragged on try 2, at most 3900, 1500 ms after the reveal (the controls stay up 2000 ms)'
    )
  })

  it('knows a missed landing alone from a step with any other reason', function () {
    const miss = judgeStep({
      step: 'scrub',
      content: 'tp+',
      tiles: [],
      landing: { wantSec: 3941, gotSec: 1427, toleranceSec: 112 }
    }).reasons
    assert.equal(miss.length, 1)
    assert.equal(onlyMissedLanding(miss), true)
    // A stalled tile is the app's, however late the drag was.
    assert.equal(
      onlyMissedLanding([...miss, 'Home started after 4081 ms']),
      false
    )
    assert.equal(onlyMissedLanding([]), false)
  })

  it('dates a drag from its lift on iOS, and from the answer on Android', function () {
    assert.equal(latestTouchMs(2900, 'ios'), 2300)
    // Android's swipe may answer 100 ms after a finger down at 2.3 s.
    assert.equal(latestTouchMs(2400, 'android'), 2400)
    assert.equal(
      scrubAttempt([latestTouchMs(2400, 'android')], true, CARD_HIDE_MS),
      'again'
    )
  })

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

  it('taps for the scrub bar before every read, up to four times', function () {
    const missed = { readMs: 900, sinceTapMs: 1000, found: false }
    const steps: string[] = []
    for (let n = 1; n <= BAR_TRIES; n++) {
      steps.push(barAttempt(Array(n).fill(missed), CARD_HIDE_MS, 'ios').action)
    }
    assert.deepEqual(steps, ['tap', 'tap', 'tap', 'fail'])
    assert.deepEqual(
      barAttempt(
        [missed, { readMs: 1200, sinceTapMs: 1300, found: true }],
        CARD_HIDE_MS,
        'ios'
      ),
      { action: 'found' }
    )
  })

  it('taps again after a fast miss only once the bar has surely hidden', function () {
    // A fast read that missed a bar not yet drawn: the controls may be up,
    // and a tap on the scrub row then would seek.
    assert.deepEqual(
      barAttempt(
        [{ readMs: 300, sinceTapMs: 400, found: false }],
        CARD_HIDE_MS,
        'android'
      ),
      { action: 'tap', waitMs: CARD_HIDE_MS + BAR_HIDDEN_MARGIN_MS - 400 }
    )
    // A slow read has already outlasted the bar: tap at once.
    assert.deepEqual(
      barAttempt(
        [{ readMs: 2900, sinceTapMs: 3000, found: false }],
        CARD_HIDE_MS,
        'ios'
      ),
      { action: 'tap', waitMs: 0 }
    )
  })

  const misses = (...reads: number[]): BarTry[] =>
    reads.map(readMs => ({ readMs, sinceTapMs: readMs + 100, found: false }))
  const finds = (...reads: number[]): BarTry[] =>
    reads.map(readMs => ({ readMs, sinceTapMs: readMs + 100, found: true }))

  it('fails a bar a fast read never saw, naming every read', function () {
    assert.deepEqual(barAttempt(misses(2500, 900, 3100, 2400), 2000, 'ios'), {
      action: 'fail',
      reason:
        'no Position in the game on screen after 4 taps (tree reads 2500, 900, 3100, 2400 ms); no read found the bar earlier in the run'
    })
  })

  it('fails four slow misses when no read found the bar earlier in the run', function () {
    // The bar never showed: an app regression, not a slow phone.
    const tries = misses(2500, 2200.4, 3100, 2400)
    assert.deepEqual(barAttempt(tries, 2000, 'ios'), {
      action: 'fail',
      reason:
        'no Position in the game on screen after 4 taps (tree reads 2500, 2200, 3100, 2400 ms); no read found the bar earlier in the run'
    })
    // Earlier tries that only missed are no find either.
    assert.equal(
      barAttempt(tries, 2000, 'ios', misses(900, 1000)).action,
      'fail'
    )
  })

  it('blocks on Mason when every miss outlasted the bar and every earlier find', function () {
    // The phone has got slower than whenever it found the bar.
    assert.deepEqual(
      barAttempt(misses(7000, 7300, 7100, 7200), 2000, 'ios', [
        ...misses(2600),
        ...finds(900, 2100.4)
      ]),
      {
        action: 'blocked',
        reason:
          'mason-gap:ios-tree-read: the scrub bar shows for 2000 ms after a tap, and every tree read after one took longer than that and than any read that found it (misses 7000–7300 ms, slowest find 2100 ms; reads 7000, 7300, 7100, 7200 ms)'
      }
    )
    // Only fast reads found it: every slow miss is still slower than them.
    assert.equal(
      barAttempt(misses(2500, 2200, 3100, 2400), 2000, 'ios', finds(900))
        .action,
      'blocked'
    )
  })

  it('fails four slow misses when a read at least as slow found the bar', function () {
    const tries = misses(2500, 2200, 3100, 2400)
    assert.deepEqual(barAttempt(tries, 2000, 'ios', finds(900, 2800.6)), {
      action: 'fail',
      reason:
        'no Position in the game on screen after 4 taps (tree reads 2500, 2200, 3100, 2400 ms); misses 2200–3100 ms, slowest find 2801 ms, so slowness does not explain them'
    })
    // A find exactly as slow as the fastest miss is enough.
    assert.equal(barAttempt(tries, 2000, 'ios', finds(2200)).action, 'fail')
    // Misses slower than every find but inside the bar's time up are the app's.
    assert.equal(
      barAttempt(misses(1500, 1600, 1700, 1800), 2000, 'ios', finds(900))
        .action,
      'fail'
    )
  })

  it('notes which tap found the bar and how long each read took', function () {
    assert.equal(
      barNote(
        [
          { readMs: 2310.6, sinceTapMs: 2400, found: false },
          { readMs: 1840, sinceTapMs: 1900, found: true }
        ],
        2000
      ),
      'scrub bar found on tap 2; tree reads 2311, 1840 ms (the bar stays up 2000 ms)'
    )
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
      duration: 800
    })
    // And back rightwards, to bring Primary on again.
    assert.deepEqual(chipRowSwipe({ rowY: 426, rowH: 48 }, 852, true), {
      start: '25%,50.00%',
      end: '85%,50.00%',
      duration: 800
    })
  })

  it('searches the way the row is cut first, then the other way past where it began', function () {
    const back = [true, true, true]
    const on = [false, false, false]
    // Cut on the left (an earlier chip, as when the strip centres Primary).
    assert.deepEqual(chipSearch({ left: true, right: false }), [
      ...back,
      ...on,
      ...on
    ])
    // Cut on the right (a later chip, as All angles).
    assert.deepEqual(chipSearch({ left: false, right: true }), [
      ...on,
      ...back,
      ...back
    ])
    // Cut on both or neither: back first, the way the strip scrolls a chip off.
    assert.deepEqual(
      chipSearch({ left: true, right: true }),
      chipSearch({ left: true, right: false })
    )
    assert.deepEqual(
      chipSearch({ left: false, right: false }),
      chipSearch({ left: true, right: false })
    )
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

  it('skips the second tap when the first already opened the grid', async function () {
    for (const [open, taps] of [
      [true, 1],
      [false, 2]
    ] as const) {
      let tapped = 0
      await revealThenOpen(
        async () => {
          tapped++
        },
        async () => undefined,
        async () => open
      )
      assert.equal(tapped, taps)
    }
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
    // Asked at 0, 2, 4, 6 and 8 s; at 10 s too little is left to ask.
    assert.equal(listing.polls, 5)
    assert.equal(listing.last, '[{"gameId":"other"}]')
    // The real clock and wait, for a game listed at once.
    const now = await waitListedLive(async () => [{ gameId: 'g' }], 'g')
    assert.equal(now.polls, 1)
  })

  it('cuts an ask that never answers at the bound', async function () {
    const began = Date.now()
    const listing = await waitListedLive(
      async signal =>
        await new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => {
            reject(signal.reason)
          })
        }),
      'g',
      50,
      10
    )
    assert.equal(listing.listedAfterMs, null)
    assert.equal(listing.polls, 1)
    assert.match(listing.last, /TimeoutError|aborted/)
    assert.ok(Date.now() - began < 1000)
  })

  it("keeps the server's last answer when the bound comes, asking no more", async function () {
    // The server answers each ask after 20 ms, on the real clock; asks
    // 30 ms apart within 100 ms. None is begun with under 30 ms left, and
    // none is cut, so the last answer is the server's.
    let asks = 0
    const listing = await waitListedLive(
      async () => {
        asks++
        await new Promise(resolve => setTimeout(resolve, 20))
        return [{ gameId: 'other' }]
      },
      'g',
      100,
      30
    )
    assert.equal(listing.listedAfterMs, null)
    assert.equal(listing.last, '[{"gameId":"other"}]')
    assert.equal(listing.polls, asks)
  })

  it('keeps an earlier answer over an ask the bound cut', async function () {
    // The first ask answers; the second never does and is cut at the bound.
    let asks = 0
    const listing = await waitListedLive(
      async () => {
        asks++
        if (asks === 1) return [{ gameId: 'other' }]
        return await new Promise(() => {})
      },
      'g',
      200,
      10
    )
    assert.equal(listing.listedAfterMs, null)
    assert.equal(listing.polls, 2)
    assert.equal(listing.last, '[{"gameId":"other"}]')
  })

  it('cuts an ask whose first step ignores the signal at the bound', async function () {
    // The viewer's sign-in takes no signal: a stalled one still ends here.
    const began = Date.now()
    const listing = await waitListedLive(
      async () => await new Promise(() => {}),
      'g',
      50,
      10
    )
    assert.equal(listing.listedAfterMs, null)
    assert.equal(listing.polls, 1)
    assert.match(listing.last, /TimeoutError|aborted/)
    assert.ok(Date.now() - began < 1000)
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
      stopAnsweredMs: 16_100,
      videoSec: 15
    })
    assert.deepEqual(quick, { fromMs: 1000, spreadMs: 100, note: null })
    // The iPhone's filmed scrub: the answer took 1.7 s, and the recording's
    // length puts its start 300 ms after the ask, so its pictures are dated
    // from there, not early.
    const slow = filmStart({
      askedMs: 1000,
      answeredMs: 2700,
      stopAskedMs: 21_000,
      stopAnsweredMs: 21_200,
      videoSec: 19.7
    })
    assert.equal(slow.fromMs, 1300)
    assert.equal(slow.spreadMs, 200)
    assert.match(slow.note ?? '', /answered after 1700 ms/)
    assert.match(slow.note ?? '', /put its start 300 ms from the ask/)
    assert.match(slow.note ?? '', /filmed from 300 ms after it/)
    // Longer than the ask allows: held at the ask.
    const long = filmStart({
      askedMs: 1000,
      answeredMs: 1100,
      stopAskedMs: 21_000,
      stopAnsweredMs: 21_050,
      videoSec: 21
    })
    assert.equal(long.fromMs, 1000)
    // Both datings fall before the ask, so both are held there.
    assert.equal(long.spreadMs, 0)
    assert.match(long.note ?? '', /start -1000 ms/)
    // Shorter than the answer allows: held at the answer.
    const short = filmStart({
      askedMs: 1000,
      answeredMs: 2000,
      stopAskedMs: 21_000,
      stopAnsweredMs: 21_100,
      videoSec: 17
    })
    assert.equal(short.fromMs, 2000)
    assert.equal(short.spreadMs, 0)
    assert.ok(FILM_SLACK_MS < 1000)
  })

  it('dates filmed pictures as early as a slow stop allows, and says how much later they may be', function () {
    // The slow case with a stop that took 1 s to land: the recording began
    // between 1300 and 2300, so pictures are dated from 1300 and may be up
    // to 1 s later; the note says so.
    const slowStop = filmStart({
      askedMs: 1000,
      answeredMs: 2700,
      stopAskedMs: 21_000,
      stopAnsweredMs: 22_000,
      videoSec: 19.7
    })
    assert.equal(slowStop.fromMs, 1300)
    assert.equal(slowStop.spreadMs, 1000)
    assert.match(
      slowStop.note ?? '',
      /asked to stop and answered after 1000 ms/
    )
    assert.match(slowStop.note ?? '', /or up to 1000 ms later/)
    // A quick start with only the stop slow is noted too.
    const onlyStop = filmStart({
      askedMs: 1000,
      answeredMs: 1100,
      stopAskedMs: 16_000,
      stopAnsweredMs: 17_000,
      videoSec: 15
    })
    assert.equal(onlyStop.fromMs, 1000)
    assert.equal(onlyStop.spreadMs, 100)
    assert.match(onlyStop.note ?? '', /answered after 1000 ms/)
  })
})

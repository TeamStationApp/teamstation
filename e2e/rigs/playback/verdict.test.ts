import assert from 'node:assert/strict'

import { describe, it } from 'mocha'

import { judgeCounter } from './counter'
import { analyzeMotion, type MotionSample, type MotionVerdict } from './motion'
import { judgeReadout, parseReadout } from './readout'
import {
  judgeStep,
  recordingTimingGap,
  scenarioOutcome,
  screenshotCadenceGap,
  sparseCounter,
  type StepVerdict,
  type TileEvidence,
  unmeasuredBlock,
  unseenStart
} from './verdict'

function motion(startMs: number | null, freezeMs = 0): MotionVerdict {
  return {
    startMs,
    freezes: freezeMs > 0 ? [{ fromMs: 1000, toMs: 1000 + freezeMs }] : [],
    longestFreezeMs: freezeMs
  }
}

function tiles(...verdicts: MotionVerdict[]): TileEvidence[] {
  return verdicts.map((verdict, index) => ({
    tile: `angle ${index + 1}`,
    motion: verdict
  }))
}

const frozenReadout = judgeReadout(
  [100, 100, 100, 100, 100, 100, 100, 100].map((atSec, index) =>
    parseReadout(
      [`1st  buf 0.0s  ready 2  at ${atSec}  to ${atSec}  paused  ok`],
      index * 500
    )
  )
)

describe('playback probe: step verdict', function () {
  it('passes a 3.9 s start and fails a 4.1 s one, reporting the slowest tile', function () {
    const quick = judgeStep({
      step: 'Watch',
      content: 'tp',
      tiles: tiles(motion(1200), motion(3900))
    })
    assert.equal(quick.pass, true)
    assert.equal(quick.startMs, 3900)
    const late = judgeStep({
      step: 'Watch',
      content: 'tp',
      tiles: tiles(motion(4100))
    })
    assert.equal(late.pass, false)
    assert.deepEqual(late.reasons, ['angle 1 started after 4100 ms'])
  })

  it("judges a filmed start against both of the film's datings", function () {
    const filmed = (startMs: number, filmSpreadMs: number): StepVerdict =>
      judgeStep({
        step: 'filmed',
        content: 'tp',
        tiles: tiles(motion(startMs)),
        filmSpreadMs
      })
    // In time even a second later: passes.
    assert.equal(filmed(2500, 1000).pass, true)
    // Late as dated, the earliest the pictures can be: late.
    assert.deepEqual(filmed(4100, 1000).reasons, [
      'angle 1 started after 4100 ms'
    ])
    // A tile really 4.8 s late that a 1 s stop dates at 3.8 s: neither a
    // pass nor a failure, but not measured, by the recording.
    const either = filmed(3800, 1000)
    assert.equal(either.pass, false)
    assert.deepEqual(either.reasons, [])
    assert.equal(either.unmeasuredBy, 'recording')
    assert.equal(filmed(2500, 1000).unmeasuredBy, undefined)
    assert.deepEqual(either.unmeasured, [
      "angle 1 not measured: filmed, it started between 3800 and 4800 ms, either side of the 4.0 s start budget, by when the recording's stop landed"
    ])
  })

  it('fails a tile that dropped more than one frame in twenty, as a Pixel 10 grid of three did', function () {
    const verdict = judgeStep({
      step: '3: scrub 5',
      content: 'tp',
      tiles: tiles(motion(900)),
      frames: [
        { tile: 'Home', dropped: 120, total: 600 },
        { tile: 'Primary', dropped: 3, total: 600 },
        { tile: '3rd', dropped: 0, total: 0 }
      ]
    })
    assert.deepEqual(verdict.reasons, [
      'Home dropped 20 % of its frames (120 of 600)'
    ])
  })

  it('fails a picture that shows another angle than the one chosen, and notes one it could not read', function () {
    const wrong = judgeStep({
      step: '2: Watch',
      content: 'tp',
      tiles: [
        {
          tile: 'Primary',
          motion: motion(500),
          angle: { want: 'Primary', seen: [null, 'Home', 'Home'] }
        }
      ]
    })
    assert.deepEqual(wrong.reasons, ['Primary showed Home, not Primary'])
    const right = judgeStep({
      step: '2: angle Home',
      content: 'tp',
      tiles: [
        {
          tile: 'Home',
          motion: motion(500),
          angle: { want: 'Home', seen: ['Primary', 'Home', null] }
        }
      ]
    })
    assert.equal(right.pass, true)
    const unread = judgeStep({
      step: '2: angle 1st',
      content: 'tp',
      tiles: [
        {
          tile: '1st',
          motion: motion(500),
          angle: { want: '1st', seen: [null, null, null] }
        }
      ]
    })
    assert.equal(unread.pass, true)
    assert.deepEqual(unread.notes, [
      "1st: the picture's name could not be read"
    ])
  })

  it('fails a tile that never started', function () {
    const verdict = judgeStep({
      step: 'scrub 3',
      content: 'real',
      tiles: tiles(motion(800), motion(null))
    })
    assert.equal(verdict.startMs, null)
    assert.deepEqual(verdict.reasons, ['angle 2 never started moving'])
  })

  it('fails a screenshot freeze on the test pattern by itself', function () {
    const verdict = judgeStep({
      step: 'play',
      content: 'tp+',
      tiles: tiles(motion(500, 800))
    })
    assert.deepEqual(verdict.reasons, [
      'angle 1 picture stood still for 800 ms'
    ])
  })

  it('only notes an uncorroborated screenshot freeze on real footage', function () {
    const verdict = judgeStep({
      step: 'play',
      content: 'real',
      tiles: tiles(motion(500, 800))
    })
    assert.equal(verdict.pass, true)
    assert.match(verdict.notes.join(), /uncorroborated on real footage/)
  })

  it('fails a real-footage freeze the readout or the webcam saw too', function () {
    const byReadout = judgeStep({
      step: 'play',
      content: 'real',
      tiles: tiles(motion(500, 800)),
      readout: frozenReadout
    })
    assert.equal(byReadout.pass, false)
    assert.ok(
      byReadout.reasons.some(reason =>
        reason.startsWith('readout: 1st stood still')
      )
    )
    const byWebcam = judgeStep({
      step: 'play',
      content: 'real',
      tiles: tiles(motion(500, 800)),
      webcam: motion(400, 900)
    })
    assert.deepEqual(byWebcam.reasons, [
      'angle 1 picture stood still for 800 ms',
      'webcam: screen stood still for 900 ms'
    ])
  })

  it('fails on the counter, and notes when the webcam and screenshots disagree', function () {
    const counter = judgeCounter(
      [0, 30, 30, 60, 90].map((frame, index) => ({ atMs: index * 500, frame }))
    )
    const verdict = judgeStep({
      step: 'play',
      content: 'tp',
      tiles: [{ tile: 'Home', motion: motion(300), counter }],
      webcam: motion(300)
    })
    assert.equal(verdict.pass, false)
    assert.match(verdict.reasons.join(), /Home counter stood still at frame 30/)
    const disagree = judgeStep({
      step: 'play',
      content: 'tp',
      tiles: tiles(motion(300)),
      webcam: motion(300, 700)
    })
    assert.deepEqual(disagree.notes, [
      'webcam and screenshots disagree about a freeze'
    ])
  })

  it('starts when the player says it plays, if that is later than the pictures', function () {
    const later = judgeStep({
      step: 'full screen',
      content: 'tp',
      tiles: tiles(motion(1059)),
      readoutStartMs: 3600
    })
    assert.equal(later.startMs, 3600)
    assert.equal(later.pass, true)
    const late = judgeStep({
      step: 'full screen',
      content: 'tp',
      tiles: tiles(motion(1059)),
      readoutStartMs: 4700
    })
    assert.deepEqual(late.reasons, [
      'the player said it was playing only after 4700 ms'
    ])
    const never = judgeStep({
      step: 'full screen',
      content: 'tp',
      tiles: tiles(motion(1059)),
      readoutStartMs: null
    })
    assert.equal(never.startMs, null)
    assert.deepEqual(never.reasons, ['the player never said it was playing'])
    const earlier = judgeStep({
      step: 'x',
      content: 'tp',
      tiles: tiles(motion(2000)),
      readoutStartMs: 500
    })
    assert.equal(earlier.startMs, 2000)
  })

  it('fails a scrub that did not land where it was dragged', function () {
    const landed = judgeStep({
      step: 'scrub',
      content: 'real',
      tiles: tiles(motion(900)),
      landing: { wantSec: 1407, gotSec: 1406.3, toleranceSec: 60 }
    })
    assert.equal(landed.pass, true)
    const stayed = judgeStep({
      step: 'scrub',
      content: 'real',
      tiles: tiles(motion(900)),
      landing: { wantSec: 1407, gotSec: 74.2, toleranceSec: 60 }
    })
    assert.deepEqual(stayed.reasons, [
      'landed at 74.2 s, not within 60.0 s of 1407.0 s'
    ])
    // A live scrub's tighter tolerance, as the handoff's failing case.
    const live = judgeStep({
      step: 'scrub',
      content: 'real',
      tiles: tiles(motion(900)),
      landing: { wantSec: 374, gotSec: 306.44, toleranceSec: 6.18 }
    })
    assert.deepEqual(live.reasons, [
      'landed at 306.4 s, not within 6.2 s of 374.0 s'
    ])
    // Inside the tolerance, by its edge: no reason.
    const inside = judgeStep({
      step: 'scrub',
      content: 'real',
      tiles: tiles(motion(900)),
      landing: { wantSec: 374, gotSec: 368, toleranceSec: 6.2 }
    })
    assert.deepEqual(inside.reasons, [])
    const unknown = judgeStep({
      step: 'scrub',
      content: 'real',
      tiles: tiles(motion(900)),
      landing: { wantSec: 1407, gotSec: null, toleranceSec: 60 }
    })
    assert.deepEqual(unknown.reasons, [
      'no readout to say where the scrub landed'
    ])
  })

  it('says a start is not measured, not missing, where the screenshots came too far apart, as three Android scrubs showed', function () {
    // run-20261211-032026-99835, 8-2-scrub-1-to-25-: three shots, 6.8 s apart.
    const sparse: MotionVerdict = {
      ...motion(null),
      coverage: {
        shots: 3,
        shotsMs: [300, 7096, 10551],
        tooFew: true,
        gaps: [
          { afterMs: 300, tookMs: 6796 },
          { afterMs: 7096, tookMs: 3455 }
        ]
      }
    }
    assert.equal(unseenStart(sparse), 'not measured: screenshots took 6.8 s')
    const step = judgeStep({
      step: 'scrub 1',
      content: 'tp+',
      tiles: tiles(sparse)
    })
    assert.equal(step.pass, false)
    assert.deepEqual(step.reasons, [])
    assert.deepEqual(step.unmeasured, [
      'angle 1 not measured: screenshots took 6.8 s'
    ])
    assert.equal(step.startMs, null)
    // Too few, with no wide gap.
    assert.equal(
      unseenStart({
        ...motion(null),
        coverage: { shots: 2, shotsMs: [100, 200], tooFew: true, gaps: [] }
      }),
      'not measured: only 2 screenshots after the release'
    )
  })

  it('still fails a start the screenshots saw was late or missing', function () {
    const covered = {
      shots: 30,
      shotsMs: Array.from({ length: 30 }, (_, i) => i * 400),
      tooFew: false,
      gaps: []
    }
    assert.equal(unseenStart({ ...motion(null), coverage: covered }), null)
    // In time is measured, whatever the gaps after it.
    const gapAfter = {
      shots: 10,
      shotsMs: [500, 3000, 5600, 6000, 6400, 6800, 7200, 7600, 8000, 8400],
      tooFew: false,
      gaps: [{ afterMs: 3000, tookMs: 2600 }]
    }
    assert.equal(unseenStart({ ...motion(1200), coverage: gapAfter }), null)
    // Late, found at the picture that ended the gap: it may have started
    // anywhere inside it.
    assert.equal(
      unseenStart({ ...motion(5600), coverage: gapAfter }),
      'not measured: screenshots took 2.6 s'
    )
    // Late, found at a picture after the one that ended the gap: that
    // picture saw no start, so the start is provably late.
    assert.equal(unseenStart({ ...motion(6000), coverage: gapAfter }), null)
    // Late, with every gap after the budget: provably late.
    const late = {
      shots: 10,
      shotsMs: [500, 1000, 1500, 2000, 2500, 3000, 3500, 4000, 4500, 7100],
      tooFew: false,
      gaps: [{ afterMs: 4500, tookMs: 2600 }]
    }
    const step = judgeStep({
      step: 'angle 3rd',
      content: 'tp+',
      tiles: tiles({ ...motion(7100), coverage: late })
    })
    assert.deepEqual(step.reasons, ['angle 1 started after 7100 ms'])
    assert.deepEqual(step.unmeasured, [])
    // No coverage said: judged as ever.
    assert.equal(unseenStart(motion(null)), null)
  })

  it('fails a scrub to the take end that did not stop there', function () {
    const stopped = judgeStep({
      step: 'scrub 1',
      content: 'tp+',
      tiles: tiles(motion(1500)),
      takeEnds: [{ tile: 'Primary', problem: null }]
    })
    assert.equal(stopped.pass, true)
    const looped = judgeStep({
      step: 'scrub 1',
      content: 'tp+',
      tiles: tiles(motion(1500)),
      takeEnds: [{ tile: 'Primary', problem: 'did not stop at the take end' }]
    })
    assert.deepEqual(looped.reasons, ['Primary did not stop at the take end'])
    // Each tile's own end, none overwritten by the next.
    const both = judgeStep({
      step: 'scrub 1',
      content: 'tp+',
      tiles: tiles(motion(1500), motion(1500)),
      takeEnds: [
        { tile: 'Primary', problem: 'did not stop at the take end' },
        { tile: '3rd', problem: null },
        { tile: 'Home', problem: 'played past the take end' }
      ]
    })
    assert.deepEqual(both.reasons, [
      'Primary did not stop at the take end',
      'Home played past the take end'
    ])
  })

  it('fails a scenario on any failed step, and blocks it on an unmeasured one', function () {
    const pass = {
      step: 'Watch',
      pass: true,
      startMs: 900,
      reasons: [],
      notes: []
    }
    const unmeasured = {
      step: 'scrub 1',
      pass: false,
      startMs: null,
      reasons: [],
      notes: [],
      unmeasured: ['Home not measured: screenshots took 6.8 s']
    }
    const failed = {
      step: 'angle 3rd',
      pass: false,
      startMs: 6513,
      reasons: ['3rd started after 6513 ms'],
      notes: []
    }
    assert.deepEqual(scenarioOutcome([pass, unmeasured, failed]), {
      failed: ['angle 3rd: 3rd started after 6513 ms'],
      unmeasured: ['scrub 1: Home not measured: screenshots took 6.8 s'],
      cause: 'screenshots'
    })
    assert.deepEqual(scenarioOutcome([pass]), {
      failed: [],
      unmeasured: [],
      cause: 'screenshots'
    })
    assert.deepEqual(
      scenarioOutcome([{ ...unmeasured, unmeasured: undefined }]).unmeasured,
      ['scrub 1: not measured']
    )
  })

  it("blocks unmeasured steps on their platform's screenshot cadence gap", function () {
    assert.equal(
      screenshotCadenceGap('ios'),
      'mason-gap:ios-screenshot-cadence'
    )
    assert.equal(
      screenshotCadenceGap('android'),
      'mason-gap:android-screenshot-cadence'
    )
    const steps = [
      '2: home card: card not measured: screenshots took 5.1 s',
      'scrub 1: Primary not measured: only 3 readable counter samples, screenshots took 2.4 s'
    ]
    assert.equal(
      unmeasuredBlock('ios', steps),
      `mason-gap:ios-screenshot-cadence: ${steps[0]} | ${steps[1]}`
    )
    assert.equal(
      unmeasuredBlock('android', steps.slice(0, 1)),
      `mason-gap:android-screenshot-cadence: ${steps[0]}`
    )
    // The runner reads the tag off the reason as a shortfall.
    assert.match(unmeasuredBlock('ios', steps), /^mason-gap:[a-z0-9-]+: /)
  })

  it('blocks a filmed step its recording could not date under the recording gap, not the screenshot cadence', function () {
    const filmed = judgeStep({
      step: 'scrub 1',
      content: 'tp',
      tiles: tiles(motion(3800)),
      filmSpreadMs: 1000
    })
    const outcome = scenarioOutcome([filmed])
    assert.equal(outcome.cause, 'recording')
    assert.equal(recordingTimingGap('ios'), 'mason-gap:ios-recording-timing')
    assert.match(
      unmeasuredBlock('ios', outcome.unmeasured, outcome.cause),
      /^mason-gap:ios-recording-timing: scrub 1: angle 1 not measured: filmed/
    )
    // With a step the screenshots could not see too, theirs is the gap.
    const screenshots: StepVerdict = {
      step: 'scrub 2',
      pass: false,
      startMs: null,
      reasons: [],
      notes: [],
      unmeasured: ['Home not measured: screenshots took 6.8 s'],
      unmeasuredBy: 'screenshots'
    }
    assert.equal(scenarioOutcome([filmed, screenshots]).cause, 'screenshots')
    // A verdict that names no cause is the screenshots'.
    assert.equal(
      scenarioOutcome([{ ...filmed, unmeasuredBy: undefined }]).cause,
      'screenshots'
    )
  })

  it('counts too few counter samples as not measured only when the screenshots came seconds apart', function () {
    const few = judgeCounter([
      { atMs: 0, frame: 600 },
      { atMs: 2500, frame: 750 },
      { atMs: 5000, frame: 900 }
    ])
    assert.equal(few.pass, false)
    const sparse = {
      ...motion(1000),
      coverage: {
        shots: 3,
        shotsMs: [2500, 5100, 7600],
        tooFew: false,
        gaps: [
          { afterMs: 0, tookMs: 2500 },
          { afterMs: 2500, tookMs: 2600 }
        ]
      }
    }
    const dense = {
      ...motion(1000),
      coverage: {
        shots: 3,
        shotsMs: [2500, 5100, 7600],
        tooFew: false,
        gaps: []
      }
    }
    assert.deepEqual(sparseCounter(few, sparse), {
      reason: 'only 3 readable counter samples',
      unmeasured:
        'not measured: only 3 readable counter samples, screenshots took 2.6 s'
    })
    assert.equal(sparseCounter(few, dense), null)
    const seconds = judgeStep({
      step: 'grid',
      content: 'tp',
      tiles: [{ tile: 'Home', motion: sparse, counter: few }]
    })
    assert.equal(seconds.pass, false)
    assert.deepEqual(seconds.reasons, [])
    assert.deepEqual(seconds.unmeasured, [
      'Home not measured: only 3 readable counter samples, screenshots took 2.6 s'
    ])
    const often = judgeStep({
      step: 'grid',
      content: 'tp',
      tiles: [{ tile: 'Home', motion: dense, counter: few }]
    })
    assert.deepEqual(often.reasons, ['Home only 3 readable counter samples'])
    const slow = judgeCounter([
      { atMs: 0, frame: 600 },
      { atMs: 2500, frame: 660 },
      { atMs: 5000, frame: 720 }
    ])
    const both = judgeStep({
      step: 'grid',
      content: 'tp',
      tiles: [{ tile: 'Home', motion: sparse, counter: slow }]
    })
    assert.equal(
      both.reasons.some(reason => reason.includes('real time')),
      true
    )
  })
  /** A screenshot series: the first after `firstMs`, then one every `everyMs`, moving from `movesAtMs` on. */
  const shotSeries = (
    firstMs: number,
    everyMs: number,
    untilMs: number,
    movesAtMs = Infinity
  ): MotionSample[] => {
    const samples: MotionSample[] = [{ atMs: -200, diff: null }]
    for (let atMs = firstMs; atMs <= untilMs; atMs += everyMs)
      samples.push({ atMs, diff: atMs >= movesAtMs ? 12 : 0.1 })
    return samples
  }

  it('fails a picture that never moved after a wide gap at the release, rather than calling it unmeasured', function () {
    // One 2.5 s gap at the release, then 28 still pictures 400 ms apart.
    const still = analyzeMotion(shotSeries(2500, 400, 13_300), 0)
    assert.equal(still.startMs, null)
    assert.equal(unseenStart(still), null)
    const step = judgeStep({
      step: 'angle 3rd',
      content: 'tp+',
      tiles: tiles(still)
    })
    assert.deepEqual(step.reasons, ['angle 1 never started moving'])
    assert.deepEqual(step.unmeasured, [])
    assert.deepEqual(scenarioOutcome([step]).unmeasured, [])
  })

  it('fails a start found late, well after the gap at the release', function () {
    // Still to 9 s, then moving: found at 9300, not at the gap's end.
    const late = analyzeMotion(shotSeries(2500, 400, 13_300, 9300), 0)
    assert.equal(late.startMs, 9300)
    const step = judgeStep({
      step: 'angle 3rd',
      content: 'tp+',
      tiles: tiles(late)
    })
    assert.deepEqual(step.reasons, ['angle 1 started after 9300 ms'])
    assert.deepEqual(step.unmeasured, [])
  })

  it('calls a missing start unmeasured only when too few pictures came after the budget', function () {
    // A gap across the budget, and three pictures after it, the first of
    // them changed (no run of three follows): a start's run needs four, so
    // one could be hiding there.
    const thin = analyzeMotion(
      [
        { atMs: -200, diff: null },
        { atMs: 3500, diff: 0.1 },
        { atMs: 5500, diff: 12 },
        { atMs: 7500, diff: 0.1 },
        { atMs: 9500, diff: 12 }
      ],
      0
    )
    assert.deepEqual(thin.coverage?.shotsMs, [3500, 5500, 7500, 9500])
    assert.equal(thin.startMs, null)
    assert.equal(unseenStart(thin), 'not measured: screenshots took 3.5 s')
    // The same pictures still until 7.5 s: the one at 5.5 s equals the one
    // at 3.5 s, so the player had not started 1.5 s past the budget.
    const late = analyzeMotion(shotSeries(3500, 2000, 9500, 7500), 0)
    assert.equal(late.startMs, null)
    assert.equal(unseenStart(late), null)
    // A lone picture after the budget, with none before it to compare: it
    // says nothing, and the start is not measured.
    const lone = analyzeMotion([{ atMs: 7000, diff: null }], 0)
    assert.deepEqual(lone.coverage?.stillMs, [])
    assert.deepEqual(lone.coverage?.movedMs, [])
    assert.equal(unseenStart(lone), 'not measured: screenshots took 7.0 s')
    // No wide gap, the budget seen picture by picture, but only two after it.
    const short = {
      ...motion(null),
      coverage: {
        shots: 9,
        shotsMs: [0, 500, 1000, 1500, 2000, 2500, 3000, 4000, 4500],
        tooFew: false,
        gaps: []
      }
    }
    assert.equal(
      unseenStart(short),
      'not measured: only 2 screenshots after the 4.0 s start budget'
    )
  })

  it('fails a picture that stood still past the budget though the screenshots came 3.5 s apart', function () {
    // One screenshot a batch, dated at the call's middle: 1.75, 5.25, 8.75
    // and 12.25 s, all the same frame. Too few after the budget for a start's
    // run, but none of them changed: the player never started.
    const frozen = analyzeMotion(shotSeries(1750, 3500, 12_250), 0)
    assert.equal(frozen.startMs, null)
    assert.deepEqual(frozen.coverage?.movedMs, [])
    assert.deepEqual(frozen.coverage?.stillMs, [1750, 5250, 8750, 12_250])
    assert.equal(unseenStart(frozen), null)
    const step = judgeStep({
      step: 'scrub 1',
      content: 'tp',
      tiles: tiles(frozen)
    })
    assert.deepEqual(step.reasons, ['angle 1 never started moving'])
    assert.deepEqual(step.unmeasured, [])
  })

  it("fails a late start the player's readout saw, even where the pictures could not see it", function () {
    const unseen: MotionVerdict = {
      ...motion(null),
      coverage: {
        shots: 3,
        shotsMs: [300, 7096, 10551],
        tooFew: true,
        gaps: [{ afterMs: 300, tookMs: 6796 }]
      }
    }
    const step = judgeStep({
      step: 'scrub 1',
      content: 'tp+',
      tiles: tiles(unseen),
      readoutStartMs: 9000
    })
    assert.deepEqual(step.reasons, [
      'the player said it was playing only after 9000 ms'
    ])
    assert.deepEqual(scenarioOutcome([step]).failed, [
      'scrub 1: the player said it was playing only after 9000 ms'
    ])
    // A readout in time says nothing against an unseen tile.
    const inTime = judgeStep({
      step: 'scrub 1',
      content: 'tp+',
      tiles: tiles(unseen),
      readoutStartMs: 2000
    })
    assert.deepEqual(inTime.reasons, [])
    // A readout later than a late picture already failed is named too.
    assert.deepEqual(
      judgeStep({
        step: 'scrub 1',
        content: 'tp+',
        tiles: tiles(motion(5000)),
        readoutStartMs: 4500
      }).reasons,
      ['angle 1 started after 5000 ms']
    )
  })

  it('excuses too few counter samples only for gaps in the play window that left too few pictures', function () {
    const few = judgeCounter([
      { atMs: 0, frame: 600 },
      { atMs: 2500, frame: 750 },
      { atMs: 5000, frame: 900 }
    ])
    // The gap came before the start, and the window had pictures enough.
    const before = {
      ...motion(3000),
      coverage: {
        shots: 25,
        shotsMs: Array.from({ length: 25 }, (_, i) => 2500 + i * 500),
        tooFew: false,
        gaps: [{ afterMs: 0, tookMs: 2500 }]
      }
    }
    assert.equal(sparseCounter(few, before), null)
    // A gap inside the window, but still four pictures in it.
    const enough = {
      ...motion(1000),
      coverage: {
        shots: 4,
        shotsMs: [1000, 1400, 4000, 4400],
        tooFew: false,
        gaps: [{ afterMs: 1400, tookMs: 2600 }]
      }
    }
    assert.equal(sparseCounter(few, enough), null)
    // No start, or no coverage said: never excused.
    assert.equal(sparseCounter(few, { ...enough, startMs: null }), null)
    assert.equal(sparseCounter(few, motion(1000)), null)
  })
})

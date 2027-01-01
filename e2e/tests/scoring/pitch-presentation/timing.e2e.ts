import { writeFile } from 'node:fs/promises'

import { expect } from 'chai'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  aimLandingAt,
  placeOffered,
  setTrajectory
} from '../../../rigs/fieldPointer'
import { THREE_STATE } from '../../../rigs/fieldScene.cjs'
import {
  act,
  checkpoint,
  type Field,
  fieldReady,
  gone,
  labelled,
  openField,
  ready,
  shown,
  tap
} from '../../../rigs/scoring/port/scoring-port-small'

/**
 * A pitch has no windup and its controls are back within 400 ms, and the
 * other scoring pictures play in half their old time: a single's flight,
 * and a home run's celebration. The page samples what the field and the
 * controls show every 10 ms, and notes when each press lands, by its own
 * clock; the times are written to `pitch-timing.log` in the run directory.
 */

interface Frame {
  t: number
  presentation: string
  ballVisible: boolean
  ballZ: number
  windup: boolean
  ready: boolean
  celebration: boolean
}

/**
 * Samples, every 10 ms, what the field and the controls show, on
 * `window.qaTimeline`, and notes each press's release on `window.qaPresses`
 * (`[time, label]`). `window.qaSample()` samples once more.
 */
const RECORD = `(() => {
  ${THREE_STATE}
  window.qaTimeline = []
  window.qaPresses = []
  window.qaStop = false
  // The pitcher is the fielder on the mound.
  let pitcher
  three.scene.traverse(object => {
    if (object.name.startsWith('player-defense-') && Math.abs(object.position.x) < 1 && Math.abs(object.position.z + 18.44) < 1)
      pitcher = object
  })
  const step = () => {
    if (window.qaStop) { clearInterval(timer); return }
    const ball = three.scene.getObjectByName('animated-baseball')
    const rig = pitcher == null ? undefined : pitcher.getObjectByName('athlete-rig')
    const field = document.querySelector('[data-presentation]')
    const control = document.querySelector('[aria-label="Ball"]')
    window.qaTimeline.push({
      t: performance.now(),
      presentation: field == null ? 'none' : String(field.getAttribute('data-presentation')),
      ballVisible: ball != null && ball.visible,
      ballZ: ball == null ? 0 : ball.position.z,
      // The articulated rig is drawn only while the pitcher is posed in a delivery.
      windup: rig != null && rig.visible,
      ready: control != null && control.getAttribute('aria-disabled') !== 'true',
      // The scoreboard's summary names the home run while it is celebrated.
      celebration: document.querySelector('[aria-label*="HOME RUN · "]') != null
    })
  }
  document.addEventListener('click', event => {
    const named = event.target instanceof Element ? event.target.closest('[aria-label]') : null
    window.qaPresses.push([performance.now(), named == null ? '' : named.getAttribute('aria-label')])
  }, true)
  document.addEventListener('pointerup', event => {
    const named = event.target instanceof Element ? event.target.closest('[aria-label]') : null
    window.qaPresses.push([performance.now(), 'up ' + (named == null ? '' : named.getAttribute('aria-label'))])
  }, true)
  // Sampled on a timer as well as drawn frames: a slow frame must not hide when the page changed.
  const timer = setInterval(step, 10)
  window.qaSample = step
  step()
})()`

/** The page's samples, once more sampled now, and its presses. */
async function timeline(
  f: Field
): Promise<{ frames: Frame[]; presses: Array<[number, string]> }> {
  // The page may have changed after the last tick: a wait that saw the
  // change returns before the next one.
  await act(f, 'window.qaSample(); window.qaStop = true')
  return (await f.page.evaluate(
    '({ frames: window.qaTimeline, presses: window.qaPresses })'
  )) as { frames: Frame[]; presses: Array<[number, string]> }
}

/** The first frame at or after `from` that `test` holds for. */
function first(
  frames: Frame[],
  from: number,
  test: (frame: Frame) => boolean
): Frame | undefined {
  return frames.find(frame => frame.t >= from && test(frame))
}
const since = (frame: Frame | undefined, from: number): number | undefined =>
  frame == null ? undefined : frame.t - from
const ms = (n: number | undefined): string =>
  n == null ? 'never' : `${Math.round(n)} ms`

/** A phone's field: software WebGL draws it fast enough to time. */
async function openTimedField(ctx: HarnessContext): Promise<Field> {
  const f = await openField(ctx, {
    size: { width: 390, height: 844 },
    bats: 'right'
  })
  // The field's opening frames finished on the GPU: a tap meanwhile waits.
  await shown(f, 'canvas[data-field-drawn="true"]', 30000)
  return f
}

async function log(f: Field, lines: string[]): Promise<void> {
  await writeFile(f.ctx.artifact('pitch-timing.log'), lines.join('\n') + '\n')
}

/** The last press released on the field's canvas: the trajectory accepted. */
function trajectorySet(presses: Array<[number, string]>, from: number): number {
  const up = presses.filter(([t, what]) => t >= from && what.startsWith('up '))
  if (up.length === 0) throw new Error('No press released on the field')
  return up[up.length - 1][0]
}

export default defineHarness({
  id: 'scoring/pitch-presentation/timing',
  title: 'Pitch animation, hit flight and celebration timing',
  kind: 'e2e',
  covers: ['src/app/scoring/**', 'src/app/field/**'],
  stack: 'isolated',
  fixtures: ['scoring-field'],
  exclusive: false,
  surfaces: {
    // The field draws in 3D: a GPU, so the Mac's Chrome.
    'web-chromium': {
      devices: [],
      browser: { role: 'browser', needs: ['gpu'] }
    }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 12,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'pitch-ready-within-400-ms-without-windup': async ctx => {
      const f = await openTimedField(ctx)
      await ready(f)
      // act() reads no scene on its own: one field read finds it for RECORD.
      await f.field.evaluate<boolean>(
        `(() => { ${THREE_STATE} return three != null })()`
      )
      await act(f, RECORD)
      // Three pitches, each tapped as soon as the last one's controls are
      // back. The first is the screen's first: the field warmed the ball's
      // shader and the cues when it opened, so it is as fast as the others.
      for (const count of [1, 2, 3]) {
        await tap(f, 'Ball')
        await shown(f, `[aria-label*="Pitches ${count}"]`, 5000)
        await ready(f)
      }
      const { frames, presses } = await timeline(f)
      const taps = presses.filter(([, what]) => what === 'Ball').map(([t]) => t)
      const pitches = taps.map((tapped, index) => {
        const until = taps[index + 1] ?? Infinity
        const own = frames.filter(fr => fr.t >= tapped && fr.t < until)
        const shownAt = first(own, tapped, fr => fr.presentation !== 'none')
        return {
          tapped,
          shown: shownAt,
          // Two feet off the mound, on its way to the plate.
          ballOut: first(
            own,
            tapped,
            fr => fr.ballVisible && fr.ballZ > -16.44
          ),
          done: first(
            own,
            shownAt?.t ?? tapped,
            fr => fr.presentation === 'none'
          ),
          ready: first(
            own,
            shownAt?.t ?? tapped,
            fr => fr.ready && fr.presentation === 'none'
          ),
          windup: own.filter(fr => fr.windup).length,
          samples: own.length
        }
      })
      await log(
        f,
        pitches.map(
          (pitch, index) =>
            `pitch-timing: pitch ${index + 1} tap=0 ms; picture shown ${ms(since(pitch.shown, pitch.tapped))}; ` +
            `ball out of the hand toward the plate ${ms(since(pitch.ballOut, pitch.tapped))}; ` +
            `PRESENTATION_DONE (picture none) ${ms(since(pitch.done, pitch.tapped))}; ` +
            `picture lasted ${ms(pitch.done == null || pitch.shown == null ? undefined : pitch.done.t - pitch.shown.t)}; ` +
            `controls ready ${ms(since(pitch.ready, pitch.tapped))}; ` +
            (index + 1 < taps.length
              ? `next tap taken ${ms(taps[index + 1] - pitch.tapped)}; `
              : '') +
            `windup samples ${pitch.windup} of ${pitch.samples}`
        )
      )
      await checkpoint(f, 'pitches-timed', async () => {
        expect(taps).has.length(3)
        for (const pitch of pitches) {
          expect(pitch.windup).equals(0)
          expect(pitch.done).not.equals(undefined)
          expect(pitch.ready).not.equals(undefined)
        }
        for (const pitch of pitches) {
          // The ball is on its way on the picture's first drawn frames.
          expect(pitch.ballOut!.t - pitch.tapped).lessThan(150)
          // The picture lasts 280 ms of its own clock; software WebGL's
          // frames and React's commit add a frame or two, and the controls
          // take the next tap within 400 ms of this one.
          expect(pitch.done!.t - pitch.shown!.t).within(260, 400)
          expect(pitch.ready!.t - pitch.tapped).at.most(400)
        }
      })
    },

    'single-flight-in-half-its-old-time': async ctx => {
      const f = await openTimedField(ctx)
      await tap(f, 'Swing in Play')
      await tap(f, 'Single')
      await shown(
        f,
        '[aria-label^="Tap or drag a player to where the ball was fielded"]'
      )
      await placeOffered(f.field)
      await shown(f, '[aria-label^="Drag up and down for ball trajectory."]')
      await act(f, RECORD)
      const from = (await f.page.evaluate('performance.now()')) as number
      await setTrajectory(f.field)
      await shown(f, labelled('Time to edit play'), 30000)
      await shown(f, '[data-presentation="none"]', 30000)
      const { frames, presses } = await timeline(f)
      const pressed = trajectorySet(presses, from)
      const swing = first(
        frames,
        pressed,
        fr => fr.presentation === 'hit:swing'
      )
      const flight = first(
        frames,
        pressed,
        fr => fr.presentation === 'hit:flight'
      )
      const done = first(
        frames,
        flight?.t ?? pressed,
        fr => fr.presentation === 'none'
      )
      const flightMs = flight != null && done != null ? done.t - flight.t : NaN
      await log(f, [
        `pitch-timing: hit flight (Single) trajectory set=0 ms; swing ${ms(since(swing, pressed))}; ` +
          `contact (flight) ${ms(since(flight, pressed))}; ` +
          `motion end (picture none) ${ms(since(done, pressed))}; ` +
          `contact to end ${ms(flightMs)}`
      ])
      await tap(f, 'Finish at-bat')
      await checkpoint(f, 'single-flight-timed', async () => {
        // On the base revision this single's contact to end measured 1245
        // to 1340 ms: half of it, within a few frames.
        expect(flightMs).within(1290 / 2 - 150, 1290 / 2 + 150)
      })
    },

    'home-run-celebration-at-most-three-seconds': async ctx => {
      const f = await openTimedField(ctx)
      await tap(f, 'Swing in Play')
      await tap(f, 'Home Run')
      await fieldReady(f)
      await shown(f, '[aria-label^="Drag where the ball was hit"]')
      const guide = await f.field.evaluate<{ x: number; z: number }>(`(() => {
        ${THREE_STATE}
        const arc = three.scene.getObjectByName('ball-arc')
        const target = arc.getObjectByName('destination-marker').position
        return { x: target.x, z: target.z }
      })()`)
      await aimLandingAt(f.field, guide.x, guide.z)
      await shown(f, '[aria-label^="Drag up and down for ball trajectory."]')
      await act(f, RECORD)
      const from = (await f.page.evaluate('performance.now()')) as number
      await setTrajectory(f.field)
      await shown(f, '[aria-label*="Batter Player 2"]', 45000)
      await gone(f, '[aria-label*="HOME RUN · "]', 20000)
      await ready(f)
      const { frames, presses } = await timeline(f)
      const pressed = trajectorySet(presses, from)
      const celebrated = first(frames, pressed, fr => fr.celebration)
      const over = first(
        frames,
        celebrated?.t ?? pressed,
        fr => !fr.celebration
      )
      const flight = first(
        frames,
        pressed,
        fr => fr.presentation === 'hit:flight'
      )
      const landed = first(
        frames,
        flight?.t ?? pressed,
        fr => fr.presentation === 'none'
      )
      const readyAgain = first(frames, over?.t ?? pressed, fr => fr.ready)
      const celebrationMs =
        celebrated != null && over != null ? over.t - celebrated.t : NaN
      await log(f, [
        `pitch-timing: home run trajectory set=0 ms; contact ${ms(since(flight, pressed))}; ` +
          `ball picture end ${ms(since(landed, pressed))}; ` +
          `celebration shown ${ms(since(celebrated, pressed))}; ` +
          `celebration end ${ms(since(over, pressed))}; ` +
          `celebration lasted ${ms(celebrationMs)}; ` +
          `controls ready ${ms(since(readyAgain, pressed))}; ` +
          `frames ${frames.length}, last ${ms(since(frames.at(-1), pressed))}`
      ])
      await checkpoint(f, 'celebration-timed', async () => {
        // At most its three seconds; the home run's play closes sooner, and
        // with it the celebration: on the base revision it ended 5194 to
        // 5227 ms after the trajectory was set, and now in half that, as
        // its runners run twice as fast.
        expect(since(over, pressed)).within(5200 / 2 - 400, 3000 + 300)
        expect(celebrationMs).at.most(3000 + 150)
      })
    }
  }
})

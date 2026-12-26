import { expect } from 'chai'
import { describe, it } from 'mocha'

import { EXIT_MS, MOVE_MS, REDUCED_MS } from '../components/motionTokens'
import { BASES, createPlayers, type FieldPlayer } from './fieldModel'
import { FigureMotion } from './figureMotion'
import type { NameplatePlacement } from './playerPresentation'

const FRAME = 1 / 60
const still = (
  id: string,
  at: { x: number; z: number },
  extra: Partial<FieldPlayer> = {}
): FieldPlayer => ({
  ...createPlayers().find(player => player.id === 'R1')!,
  id,
  position: { ...at },
  target: { ...at },
  ...extra
})
const placement = (player: FieldPlayer): NameplatePlacement => ({
  id: player.id,
  name: `${player.hasBall === true ? '⚾ ' : ''}${player.displayName}`,
  number: '',
  team: player.team,
  x: player.position.x,
  y: player.position.z,
  anchorX: 0.5,
  anchorY: 0,
  width: 10,
  height: 10,
  visible: true
})
/** A motion that has drawn `players` once, as the field opens. */
function opened(players: FieldPlayer[]): FigureMotion {
  const motion = new FigureMotion()
  motion.figures(players)
  frame(motion)
  motion.plates(players, placement)
  return motion
}
function frame(
  motion: FigureMotion,
  {
    seconds = FRAME,
    reducedMotion = false,
    held = ''
  }: { seconds?: number; reducedMotion?: boolean; held?: string } = {}
): boolean {
  return motion.step(seconds, { reducedMotion, follows: id => id === held })
}

describe('how the field draws a change of place', function () {
  it('draws everyone whole and in place as the field opens', function () {
    const runner = still('r', BASES[1])
    const motion = opened([runner])
    expect(motion.look('r', runner)).deep.equals({
      ...BASES[1],
      shown: 1,
      dimmed: 0
    })
    expect(motion.plates([runner], placement)).deep.equals([placement(runner)])
    expect(motion.active()).equals(false)
    expect(motion.look('nobody', runner).shown).equals(1)
  })

  it('takes a runner put back to his base there, his plate with him, without writing his place', function () {
    const runner = still('r', { x: 5, z: -30 })
    const motion = opened([runner])
    runner.position = { ...BASES[1] }
    const xs: number[] = []
    for (let i = 0; i < 20; i++) {
      frame(motion)
      const look = motion.look('r', runner)
      xs.push(look.x)
      expect(motion.plates([runner], placement)[0].x).equals(look.x)
      expect(runner.position).deep.equals(BASES[1])
    }
    expect(xs[0]).equals(5)
    for (let i = 1; i < xs.length; i++) expect(xs[i]).at.least(xs[i - 1])
    expect(xs[3]).greaterThan(5).and.lessThan(BASES[1].x)
    expect(xs.at(-1)).equals(BASES[1].x)
    expect(motion.active()).equals(false)
  })

  it('does not skip the way in a slow frame, or in one with no time', function () {
    const runner = still('r', { x: 0, z: -30 })
    const motion = opened([runner])
    runner.position = { x: 10, z: -30 }
    frame(motion, { seconds: 5 })
    expect(motion.look('r', runner).x).equals(0)
    frame(motion, { seconds: NaN })
    expect(motion.look('r', runner).x).equals(0)
    frame(motion, { seconds: 5 })
    expect(motion.look('r', runner).x).lessThan(6)
  })

  it('goes on from where he is drawn when he is moved again on the way', function () {
    const runner = still('r', { x: 0, z: -30 })
    const motion = opened([runner])
    runner.position = { x: 10, z: -30 }
    for (let i = 0; i < 4; i++) frame(motion)
    const mid = motion.look('r', runner).x
    runner.position = { x: -10, z: -30 }
    frame(motion)
    // The frame's own step along the old way, and no jump.
    const turned = motion.look('r', runner).x
    expect(turned).at.least(mid).and.lessThan(10)
    frame(motion)
    expect(motion.look('r', runner).x).lessThan(turned).and.greaterThan(-10)
    for (let i = 0; i < 20; i++) frame(motion)
    expect(motion.look('r', runner).x).equals(-10)
  })

  it('draws a player where he walks, and where a presentation runs him', function () {
    const runner = still('r', { x: 0, z: -30 })
    const motion = opened([runner])
    // He walks after the step, and is seen there.
    runner.position = { x: 1, z: -30 }
    expect(motion.look('r', runner).x).equals(1)
    frame(motion)
    expect(motion.active()).equals(false)
    const pose = { windup: 0, swing: 0, catch: 0, throwSide: 'R' as const }
    runner.pose = { ...pose, run: 1 }
    frame(motion)
    runner.position = { x: 4, z: -30 }
    frame(motion)
    expect(motion.look('r', runner).x).equals(4)
    // Let go by the presentation somewhere else, he travels there.
    runner.pose = undefined
    runner.position = { x: 20, z: -30 }
    frame(motion)
    expect(motion.look('r', runner).x).equals(4)
  })

  it('keeps a player under the finger that takes him up on his way', function () {
    const runner = still('r', { x: 0, z: -30 })
    const motion = opened([runner])
    runner.position = { x: 10, z: -30 }
    for (let i = 0; i < 4; i++) frame(motion, { held: 'r' })
    expect(motion.look('r', runner).x).equals(10)
    runner.position = { x: 12, z: -30 }
    frame(motion, { held: 'r' })
    expect(motion.look('r', runner).x).equals(12)
    // A retreat starts halfway along: that much is travelled.
    motion.leap('r')
    motion.leap('nobody')
    runner.position = { x: -5, z: -30 }
    frame(motion, { held: 'r' })
    expect(motion.look('r', runner).x).equals(12)
    for (let i = 0; i < 20; i++) frame(motion, { held: 'r' })
    expect(motion.look('r', runner).x).equals(-5)
  })
})

describe('a change of place with Reduce Motion on', function () {
  const reducedMotion = true
  it('fades him out where he was and in where he is, never between', function () {
    const runner = still('r', { x: 0, z: -30 })
    const motion = opened([runner])
    runner.position = { x: 10, z: -30 }
    const looks: Array<[number, number]> = []
    for (let i = 0; i < 12; i++) {
      frame(motion, { reducedMotion, seconds: REDUCED_MS / 10_000 })
      const { x, shown } = motion.look('r', runner)
      looks.push([x, shown])
      expect(motion.plates([runner], placement)[0].opacity ?? 1).equals(shown)
    }
    expect(looks[0]).deep.equals([0, 1])
    expect(looks.every(([x]) => x === 0 || x === 10)).equals(true)
    expect(Math.min(...looks.map(([, shown]) => shown))).closeTo(0, 1e-9)
    // The place changes only while nothing of him shows.
    const turn = looks.findIndex(([x]) => x === 10)
    expect(looks[turn][1]).lessThan(0.05)
    expect(looks.at(-1)).deep.equals([10, 1])
  })

  it('shows him under a finger at once, and moved again from where he is', function () {
    const runner = still('r', { x: 0, z: -30 })
    const motion = opened([runner])
    runner.position = { x: 10, z: -30 }
    for (let i = 0; i < 3; i++) frame(motion, { reducedMotion })
    const before = motion.look('r', runner)
    expect(before.x).equals(0)
    frame(motion, { reducedMotion, held: 'r' })
    expect(motion.look('r', runner).x).equals(10)
    // Moved again as he comes in, he goes out from there.
    runner.position = { x: 20, z: -30 }
    frame(motion, { reducedMotion })
    const again = motion.look('r', runner)
    expect(again.x).equals(10)
    expect(again.shown).lessThan(1)
    for (let i = 0; i < 12; i++) frame(motion, { reducedMotion })
    expect(motion.look('r', runner)).deep.equals({
      x: 20,
      z: -30,
      shown: 1,
      dimmed: 0
    })
  })

  it('fades to a retreat under the finger rather than cutting to it', function () {
    const runner = still('r', { x: 0, z: -30 })
    const motion = opened([runner])
    motion.leap('r')
    runner.position = { x: 10, z: -30 }
    frame(motion, { reducedMotion, held: 'r' })
    frame(motion, { reducedMotion, held: 'r' })
    const look = motion.look('r', runner)
    expect(look.x).equals(0)
    expect(look.shown).lessThan(1)
  })
})

describe('who comes and goes on the field', function () {
  it('fades the fielders and their plates out as they are withdrawn, and in as they return', function () {
    const fielders = createPlayers().filter(player => player.team === 'defense')
    const runner = still('r', BASES[1])
    const everyone = [...fielders, runner]
    const motion = opened(everyone)
    const plates = motion.plates(everyone, placement).length
    expect(motion.figures([runner]).filter(one => one.leaving)).has.length(9)
    frame(motion)
    motion.plates([runner], placement)
    frame(motion)
    const going = motion.plates([runner], placement)
    expect(going).has.length(plates)
    expect(going[0]).not.has.any.keys('opacity', 'leaving')
    for (const plate of going.slice(1)) {
      expect(plate.leaving).equals(true)
      expect(plate.opacity).greaterThan(0).and.lessThan(1)
    }
    const short = motion.figures([runner]).find(one => one.player.id === 'SS')!
    expect(short.player.motion).equals(undefined)
    expect(motion.look(short.key, short.player).shown).lessThan(1)
    // Back before they are gone: the same plates, from as faint as they are.
    const faint = going[1].opacity!
    motion.figures(everyone)
    const back = motion.plates(everyone, placement)
    expect(back.every(plate => plate.leaving == null)).equals(true)
    expect(back.every(plate => plate.key == null)).equals(true)
    expect(back[0].opacity).closeTo(faint, 1e-9)
    // Withdrawn for good, they are drawn no more.
    motion.figures([runner])
    motion.plates([runner], placement)
    let left = false
    for (let ms = 0; ms <= EXIT_MS + 40; ms += 16) left = frame(motion) || left
    expect(left).equals(true)
    expect(motion.figures([runner])).has.length(1)
    expect(motion.plates([runner], placement)).has.length(1)
    expect(motion.active()).equals(false)
    // And one who comes later fades in.
    motion.figures(everyone)
    frame(motion)
    expect(motion.look('defense:SS', fielders[4]).shown).equals(0)
    expect(motion.plates(everyone, placement)[0].opacity).equals(0)
  })

  it('turns a runner translucent and back by degrees', function () {
    const runner = still('r', BASES[1])
    const motion = opened([runner])
    runner.suppressed = true
    frame(motion)
    expect(motion.look('r', runner).dimmed).equals(0)
    for (let i = 0; i < 4; i++) frame(motion)
    expect(motion.look('r', runner).dimmed).greaterThan(0).and.lessThan(1)
    expect(motion.plates([runner], placement)[0].leaving).equals(true)
    for (let i = 0; i < 20; i++) frame(motion)
    expect(motion.look('r', runner).dimmed).equals(1)
    runner.suppressed = false
    for (let i = 0; i < 20; i++) frame(motion)
    expect(motion.look('r', runner).dimmed).equals(0)
  })

  it('cross-fades a plate that takes the ball, both where its player is', function () {
    const fielder = createPlayers().find(player => player.id === 'SS')!
    const motion = opened([fielder])
    fielder.hasBall = true
    fielder.position = { x: 0, z: -40 }
    frame(motion)
    motion.plates([fielder], placement)
    frame(motion)
    const [now, was] = motion.plates([fielder], placement)
    expect([now.name[0], now.key, now.leaving]).deep.equals([
      '⚾'[0],
      'SS~1',
      undefined
    ])
    expect([was.key, was.leaving]).deep.equals([undefined, true])
    expect(was.name).equals(fielder.displayName)
    expect(was.x).equals(now.x)
    expect(now.opacity).greaterThan(0).and.lessThan(1)
    for (let ms = 0; ms <= MOVE_MS + 40; ms += 16) frame(motion)
    const settled = motion.plates([fielder], placement)
    expect(settled).has.length(1)
    expect(settled[0]).not.has.any.keys('opacity', 'leaving')
  })

  it('keeps a square for an empty position out of the figures', function () {
    const empty = still('empty-P', BASES[0], { emptyPosition: true })
    const motion = opened([empty])
    expect(motion.figures([empty])).deep.equals([])
    expect(motion.plates([empty], placement)).has.length(1)
  })
})

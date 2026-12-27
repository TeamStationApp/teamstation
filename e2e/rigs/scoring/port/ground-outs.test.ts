import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'

import { BASES } from '../../../../src/app/field/fieldModel'
import type { FixtureManifest } from '../../../core/fixtures'
import { staying } from '../../staying'
import type { Book } from '../scorerSheets'
import {
  basePoint,
  batterOutAtFirst,
  batterOutRows,
  batterUp,
  boxLines,
  boxScore,
  clearFirstBase,
  correcting,
  dragRunner,
  fieldStill,
  frames,
  gone,
  type Ground,
  groundOut,
  holdRunnerOut,
  moves,
  nameOf,
  nextBatter,
  nobodyNear,
  openGround,
  outAtFirst,
  outsShown,
  overrideBases,
  PHONE,
  picture,
  place,
  playsOf,
  present,
  runnerNear,
  runnerSettlesNear,
  scoreShown,
  shown,
  staysNear,
  steadyPointsScript,
  tapEither,
  waitReady,
  waitRunnerNear,
  WORLD
} from './ground-outs'
import { stubGlobal } from './stubGlobal'

const world: FixtureManifest = {
  world: WORLD,
  nonce: 'n',
  accounts: {
    scorer: {
      email: 'scorer@example.test',
      password: 'pw',
      userId: 'u'
    } as any
  },
  ids: {
    game: 'G',
    ...Object.fromEntries(
      Array.from({ length: 9 }, (_, i) => [
        [`away${i + 1}`, String(1000 + i + 1)],
        [`home${i + 1}`, String(2000 + i + 1)]
      ]).flat()
    )
  }
}

/** A page whose selectors match while `on` says so, and its record. */
function fakePage(
  on: (css: string) => boolean,
  evaluated: unknown = null
): { log: string[]; page: any } {
  const log: string[] = []
  return {
    log,
    page: {
      waitForSelector: async (css: string, options: { timeout: number }) => {
        log.push(`wait ${css} ${options.timeout}`)
        if (!on(css)) throw new Error(`no ${css}`)
        return {} as any
      },
      waitForFunction: async (fn: unknown, options: unknown, arg?: string) => {
        log.push(`fn ${arg ?? ''}`)
        if (typeof fn === 'function') {
          const restore = stubGlobal('document', { querySelector: () => null })
          try {
            ;(fn as (a?: string) => unknown)(arg)
          } finally {
            restore()
          }
        }
        return {} as any
      },
      $: async (css: string) => (on(css) ? ({} as any) : null),
      evaluate: async (fn: unknown) => {
        log.push('evaluate')
        if (typeof fn === 'function' && fn.length === 0 && evaluated == null) {
          const g = globalThis as any
          const before = g.requestAnimationFrame
          g.requestAnimationFrame = (done: () => void) => {
            done()
          }
          try {
            await (fn as () => Promise<unknown>)()
          } finally {
            g.requestAnimationFrame = before
          }
          return undefined
        }
        return evaluated
      }
    } as any
  }
}

interface Fake {
  g: Ground
  log: string[]
  near: Set<number>
  artifacts: string
}

function fake(
  on: (css: string) => boolean = () => true,
  evaluated: unknown = null,
  book: Book = { plays: [], currentPlay: null }
): Fake {
  const { page, log } = fakePage(on, evaluated)
  const near = new Set<number>()
  const artifacts = mkdtempSync(join(tmpdir(), 'ground-outs-'))
  const g: Ground = {
    ctx: { artifact: (name: string) => join(artifacts, name) } as any,
    world,
    scorer: {
      click: async (label: string) => {
        log.push(`click ${label}`)
      },
      press: async (css: string, what?: string) => {
        log.push(`press ${what ?? css}`)
      }
    } as any,
    m: {
      dragAndDrop: async (options: unknown) => {
        log.push(`drag ${JSON.stringify(options)}`)
      },
      takeScreenshot: async ({ path }: { path: string }) => {
        log.push(`shot ${path.slice(artifacts.length + 1)}`)
      }
    },
    page,
    field: {
      evaluate: async (expression: string) => {
        const base = BASES.findIndex(
          ({ x, z }) =>
            expression.includes(`o.position.x - ${x})`) &&
            expression.includes(`o.position.z - ${z})`)
        )
        return near.has(base) as any
      },
      tap: async () => undefined,
      drag: async () => undefined
    },
    book: async () => book
  }
  return { g, log, near, artifacts }
}

const saved = { ...moves }
beforeEach(() => {
  moves.placeOffered = async (_field, index) => {
    calls.push(`place ${index}`)
  }
  moves.setTrajectory = async (_field, angle) => {
    calls.push(`trajectory ${angle}`)
  }
  moves.dropOfferedRunner = async (_field, decision) => {
    calls.push(`drop ${decision}`)
  }
  moves.groundPoint = async (_field, x, z, y) => [x + 100, z + 200 + (y ?? 0)]
  moves.steadyGroundPoints = async (_field, points) =>
    points.map(([x, y, z]) => [x + 100, z + 200 + y])
  calls.length = 0
})
afterEach(() => {
  Object.assign(moves, saved)
})
const calls: string[] = []

describe('ground outs rig', () => {
  it('opens the world in a phone window, on the drawn field', async () => {
    const opened: unknown[] = []
    const { page } = fakePage(() => true)
    const ctx = {
      fixture: async (name: string) => {
        opened.push(`fixture ${name}`)
        return world
      },
      stack: {
        control: {
          rateLimits: async (body: unknown) => {
            opened.push(body)
          }
        }
      }
    } as any
    const g = await openGround(
      ctx,
      async (_ctx, role, size) => {
        opened.push(`open ${role} ${JSON.stringify(size)}`)
        return {
          m: 'm',
          page,
          go: async (path: string) => {
            opened.push(`go ${path}`)
          },
          field: () => 'field'
        } as any
      },
      (_ctx, account) => {
        opened.push(`book ${account.email}`)
        return async game => ({ plays: [game], currentPlay: null })
      }
    )
    expect(opened).deep.equals([
      `fixture ${WORLD}`,
      { clear: ['password', 'passwordParameters'] },
      `open scorer ${JSON.stringify(PHONE)}`,
      'go /games/G/score',
      'book scorer@example.test'
    ])
    expect(g.m).equals('m')
    expect(g.field).equals('field')
    expect((await g.book()).plays).deep.equals(['G'])
  })

  it('waits for, and on, what the page shows', async () => {
    const { page, log } = fakePage(
      css => css === 'yes' || css === staying('yes')
    )
    await shown(page, 'yes', 5)
    await gone(page, 'no', 7)
    expect(await present(page, 'yes')).equals(true)
    expect(await present(page, 'no')).equals(false)
    expect(log).deep.equals(['wait yes 5', 'fn no'])
  })

  it('waits for the pad and presses either twin', async () => {
    const top = fake(css => css !== staying('[aria-label="Finish at-bat"]'))
    await waitReady(top.g)
    await tapEither(top.g, 'Finish at-bat')
    expect(top.log.at(-1)).equals('click Bottom Finish at-bat')
    const plain = fake()
    await tapEither(plain.g, 'Finish at-bat')
    expect(plain.log.at(-1)).equals('click Finish at-bat')
  })

  it('places the player the field offers', async () => {
    const f = fake()
    await frames(f.g)
    await place(f.g, 3)
    await place(f.g, 0)
    expect(calls).deep.equals(['place 2', 'place 0'])
  })

  it('overrides the bases through the scoring menu', async () => {
    const f = fake()
    await overrideBases(f.g, [['First base', 'Player 7']])
    expect(f.log.filter(line => !line.startsWith('wait'))).deep.equals([
      'click Open scoring menu',
      'click Overrides',
      'click First base',
      'press Choose First base Player 7',
      'click Apply Override'
    ])
    // Menus that never open are tapped again, then given up on.
    const shut = fake(
      css => !css.includes('Overrides') && !css.includes('^="Choose')
    )
    await overrideBases(shut.g, [['Second base', 'Player 6']]).catch(
      () => undefined
    )
    expect(shut.log.filter(line => line === 'click Open scoring menu')).length(
      4
    )
    const closed = fake(css => !css.includes('^="Choose'))
    await overrideBases(closed.g, [['Third base', 'Player 8']])
    expect(closed.log.filter(line => line === 'click Third base')).length(3)
  })

  it('scores a ground out, a swing and a bunt, and the batter at first', async () => {
    const f = fake()
    await groundOut(f.g)
    await groundOut(f.g, 'Bunt')
    await batterOutAtFirst(f.g)
    expect(calls).deep.equals([
      'place 4',
      'trajectory -10',
      'place 4',
      'trajectory undefined',
      'place 2'
    ])
    expect(f.log.filter(line => line.startsWith('click'))).deep.equals([
      'click Swing in Play',
      'click Batter Out',
      'click Ground Out',
      'click Bunt in Play',
      'click Batter Out',
      'click Ground Out',
      'click Finish defensive play'
    ])
  })

  it('scores an Out at First and clears first base', async () => {
    const f = fake(css => css !== 'gone')
    await outAtFirst(f.g, 5)
    await clearFirstBase(f.g)
    expect(calls).deep.equals(['place 4', 'trajectory -10'])
    expect(f.log.filter(line => line.startsWith('click'))).deep.equals([
      'click Swing in Play',
      'click Batter Out',
      'click Out at First',
      'click Open scoring menu',
      'click Set Team Rosters',
      'click Home Team',
      'click Defense',
      'click Clear 1B',
      'click Save Rosters'
    ])
  })

  it('reads the scoreboard', async () => {
    const f = fake()
    await correcting(f.g)
    await outsShown(f.g, 2)
    await scoreShown(f.g, 1)
    await batterUp(f.g, 2)
    await fieldStill(f.g)
    expect(f.log).deep.equals([
      'wait [aria-label="Time to edit play"] 30000',
      'wait [aria-label*=" 2 outs"], [aria-label*=" 2 out"] 30000',
      'wait [aria-label*="Owls 1 · Hawks 0"] 30000',
      'wait [aria-label*="Batter Player 2"] 30000',
      'wait [aria-label="Baseball field"][data-moving=""] 30000'
    ])
  })

  it('finds the runners on the bases', async () => {
    const f = fake()
    f.near.add(1)
    expect(await runnerNear(f.g, 1)).equals(true)
    expect(await runnerNear(f.g, 2)).equals(false)
    await waitRunnerNear(f.g, 1)
    await staysNear(f.g, 1, 150)
    await nobodyNear(f.g, 2)
    expect(await runnerSettlesNear(f.g, 1)).equals(true)
    expect(await runnerSettlesNear(f.g, 2)).equals(false)
    let error = await waitRunnerNear(f.g, 2, 150).catch((e: unknown) => e)
    expect(String(error)).contains('No runner reached base 2')
    error = await staysNear(f.g, 3).catch((e: unknown) => e)
    expect(String(error)).contains('No runner stays at base 3')
    error = await nobodyNear(f.g, 1).catch((e: unknown) => e)
    expect(String(error)).contains('A runner stands at base 1')
  })

  it('drags a runner from base to base once the camera is still', async () => {
    const f = fake()
    expect(await basePoint(f.g, 2, 6)).deep.equals([
      BASES[2].x + 100,
      BASES[2].z + 206
    ])
    let n = 0
    moves.groundPoint = async () => [n++, 0]
    expect((await basePoint(f.g, 1, 0, 200))[0]).greaterThan(0)
    moves.groundPoint = async (_field, x, z, y) => [x + 100, z + 200 + (y ?? 0)]
    await dragRunner(f.g, 2, 1)
    expect(JSON.parse(f.log.at(-1)!.slice(5))).deep.equals({
      from: {
        point: `${Math.round(BASES[2].x + 100)},${Math.round(BASES[2].z + 206)}`
      },
      to: {
        point: `${Math.round(BASES[1].x + 100)},${Math.round(BASES[1].z + 200)}`
      },
      holdDuration: 400,
      duration: 100
    })
    await holdRunnerOut(f.g)
    expect(calls).deep.equals(['drop Out'])
  })

  it('reads where the bases draw once the field holds still, in the page', async () => {
    // A stand-in page: a field whose camera moves `drift` px a frame for
    // `moving` frames, then stands; frames come every 20 ms.
    const run = async (moving: number, timeoutMs = 2000): Promise<unknown> => {
      let frame = 0
      let now = 0
      const camera: any = {
        position: {
          clone: () => ({
            set: (x: number, _y: number, z: number) => ({
              project: () => ({
                x: (x + Math.min(frame, moving) * 3) / 100,
                y: z / 100
              })
            })
          })
        }
      }
      const state = {
        scene: {},
        camera,
        gl: {
          domElement: {
            getBoundingClientRect: () => ({
              x: 0,
              y: 0,
              width: 200,
              height: 200
            })
          }
        }
      }
      const window = {
        qaRoots: [
          { current: { memoizedProps: { value: { getState: () => state } } } }
        ]
      }
      // eslint-disable-next-line no-new-func, @typescript-eslint/no-implied-eval
      return await new Function(
        'window',
        'requestAnimationFrame',
        'performance',
        `return ${steadyPointsScript(
          [
            [10, 0, 20],
            [30, 6, 40]
          ],
          100,
          timeoutMs
        )}`
      )(
        window,
        (done: () => void) => {
          frame++
          now += 20
          setTimeout(done, 0)
        },
        { now: () => now }
      )
    }
    // Projected onto the 200 px canvas once it stands: x drifted 15 to its rest.
    expect(await run(5)).deep.equals([
      [125, 80],
      [145, 60]
    ])
    const error = await run(1000, 300).catch((e: unknown) => e)
    expect(String(error)).contains(
      'The field never held still: points [[10,0,20],[30,6,40]]'
    )
  })

  it('keeps pictures and reads the Batter Out rows', async () => {
    const f = fake(() => true, ['Ground Out', 'Out at First'])
    await picture(f.g, 'menu')
    expect(f.log.at(-1)).equals('shot menu.png')
    expect(await batterOutRows(f.g)).deep.equals(['Ground Out', 'Out at First'])
    const labels = ['Ground Out', 'Ball', 'Out at First']
    const restore = stubGlobal('document', {
      querySelectorAll: () =>
        labels.map(label => ({ getAttribute: () => label }))
    })
    try {
      const real = fake(() => true, null)
      ;(real.g.page as any).evaluate = async (fn: () => unknown) => fn()
      expect(await batterOutRows(real.g)).deep.equals([
        'Ground Out',
        'Out at First'
      ])
    } finally {
      restore()
    }
  })

  it('presses Finish at-bat until the next batter is up', async () => {
    let looks = 0
    const f = fake(css => {
      if (css.includes('Batter Player 2')) return ++looks > 2
      return true
    })
    await nextBatter(f.g)
    expect(f.log.filter(line => line === 'click Finish at-bat')).length(2)
    const never = fake(css => !css.includes('Batter Player 2'))
    const error = await nextBatter(never.g, 100).catch((e: unknown) => e)
    expect(String(error)).contains('Player 2 never came up')
  })

  it('names the players and reads the box score', async () => {
    expect(nameOf(world, 1001)).equals('Jordan K.')
    expect(nameOf(world, 1004)).equals('Player 4')
    expect(nameOf(world, 2005)).equals('Player 5')
    expect(nameOf(world, 7)).equals('7')
    const play = (index: number, credits: unknown[], isOut: boolean): any => ({
      about: { atBatIndex: index },
      runners: [
        {
          details: { runner: { id: 1002 }, event: 'Groundout' },
          movement: { isOut, outBase: isOut ? '1B' : null },
          credits
        }
      ]
    })
    const book: Book = {
      plays: [
        { about: { atBatIndex: 1 }, runners: [] },
        play(
          0,
          [{ credit: 'f_fielded_ball', position: { abbreviation: 'C' } }],
          false
        )
      ],
      currentPlay: play(
        1,
        [
          {
            credit: 'f_assist',
            position: { abbreviation: 'SS' },
            player: { id: 2005 }
          },
          { credit: 'f_putout', position: { abbreviation: '1B' } }
        ],
        true
      )
    }
    expect(playsOf(book).map(p => p.about!.atBatIndex)).deep.equals([0, 1])
    expect(playsOf({ plays: [{}], currentPlay: null })).deep.equals([])
    expect(boxLines(world, book)).deep.equals({
      credits: ['f_fielded_ball C (nobody)', 'A SS Player 5', 'PO 1B (nobody)'],
      outs: ['Player 2 Groundout, out at 1B']
    })
    const f = fake(() => true, null, book)
    expect(await boxScore(f.g, 'ss')).deep.equals([
      'f_fielded_ball C (nobody)',
      'A SS Player 5',
      'PO 1B (nobody)'
    ])
    expect(readFileSync(join(f.artifacts, 'box-ss.txt'), 'utf8')).equals(
      'out: Player 2 Groundout, out at 1B\nf_fielded_ball C (nobody)\nA SS Player 5\nPO 1B (nobody)\n'
    )
    const bare = {
      about: { atBatIndex: 0 },
      runners: [
        { details: { runner: { id: 1003 } }, movement: { isOut: true } }
      ]
    }
    expect(boxLines(world, { plays: [bare], currentPlay: null })).deep.equals({
      credits: [],
      outs: ['Player 3 , out at ']
    })
    const empty = fake()
    expect(await boxScore(empty.g, 'none', 100)).deep.equals([])
  })
})

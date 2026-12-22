import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { describe, it } from 'mocha'
import { PerspectiveCamera, Vector3 } from 'three'

import {
  applyFieldCamera,
  SCORING_BOTTOM_EXTENSION,
  SCORING_CAMERA
} from '../../../src/app/field/cameraModel'
import { BASES, createPlayers } from '../../../src/app/field/fieldModel'
import { scoringFrame } from '../../../src/app/field/scoringFrame'
import {
  cancelRunner,
  center,
  collinear,
  DEFENDERS,
  dragRunner,
  fieldAndTrajectory,
  fieldGeometry,
  flatten,
  gesture,
  HELD_FINGER,
  loadBases,
  openPhoneScorer,
  type PhoneScorer,
  phoneScorer,
  rotateNotice,
  stroke,
  tapInRosterSheet,
  tapInSheet,
  withPhoneScorer
} from './phoneWebScorer'

const FIELD = { x: 0, y: 100, width: 390, height: 600 }

/** The field's bounds on develop's failing swing-single run's iPhone. */
const PHONE_FIELD = { x: 0, y: 119, width: 393, height: 641 }

/** Safari opened with no settle waits, as a fake phone needs none. */
const NO_WAIT = { stepMs: 0, settleMs: 0 }

/** A phone that records every command and answers from `tree` and `script`. */
function fakePhone(
  tree: any,
  script: { visible?: (text: string) => boolean } = {}
): { m: any; steps: Array<[string, unknown]> } {
  const steps: Array<[string, unknown]> = []
  const record =
    (name: string) =>
    async (options: unknown): Promise<void> => {
      steps.push([name, options])
    }
  const m = {
    hierarchy: async () => tree,
    tapOnPoint: record('tapOnPoint'),
    dragAndDrop: record('dragAndDrop'),
    swipe: record('swipe'),
    tapOn: record('tapOn'),
    assertNotVisible: record('assertNotVisible'),
    takeScreenshot: record('takeScreenshot'),
    setOrientation: record('setOrientation'),
    stopApp: record('stopApp'),
    launchApp: record('launchApp'),
    openLink: record('openLink'),
    inputText: record('inputText'),
    pressKey: record('pressKey'),
    scrollUntilVisible: record('scrollUntilVisible'),
    assertVisible: async (options: { text: string }) => {
      steps.push(['assertVisible', options])
      if (script.visible != null && !script.visible(options.text))
        throw new Error(`not visible: ${options.text}`)
    }
  }
  return { m, steps }
}

function fakeCtx(
  runDir: string,
  m: any,
  ids: Record<string, string> = { game1: 'gam_1' }
): any {
  const calls: string[] = []
  return {
    calls,
    surface: 'web-safari-ios',
    runDir,
    artifact: (name: string) => join(runDir, name),
    stack: {
      origin: 'https://stack.example.test/',
      control: {
        rateLimits: async () => {
          calls.push('rateLimits')
        }
      }
    },
    fixture: async (name: string) => {
      calls.push(`fixture ${name}`)
      return { world: name, nonce: 'n', accounts: {}, ids }
    },
    mobileBrowser: async (role: string, url: string) => {
      calls.push(`mobileBrowser ${role} ${url}`)
      return m
    },
    signIn: async (role: string) => {
      calls.push(`signIn ${role}`)
      return { email: 'scorer@example.test', displayName: 'Bob Uecker' }
    }
  }
}

const TREE = {
  text: 'root',
  children: [
    { text: 'Baseball field', bounds: FIELD },
    {
      text: 'More',
      enabled: false,
      bounds: { x: 1, y: 1, width: 2, height: 2 }
    },
    {
      text: 'More',
      bounds: { x: 10, y: 20, width: 30, height: 40 },
      children: [{ text: 'OK' }]
    }
  ]
}

/** `TREE` with one more label: the account button or the sign-in form. */
function withLabel(text: string): any {
  return { ...TREE, children: [...TREE.children, { text }] }
}

describe('phoneWebScorer', () => {
  it('says why a finger cannot stay down, as a mason-gap reason', () => {
    expect(HELD_FINGER).match(
      /^mason-gap:touch-held-read: maestro-d releases every touch it starts/
    )
  })

  it('flattens a tree and finds a centre', () => {
    expect(flatten(undefined)).deep.equals([])
    expect(flatten(TREE).map(n => n.text)).deep.equals([
      'root',
      'Baseball field',
      'More',
      'More',
      'OK'
    ])
    expect(center({ x: 10, y: 20, width: 30, height: 40 })).deep.equals({
      x: 25,
      y: 40
    })
    expect(DEFENDERS['1B']).to.have.keys(['x', 'z'])
  })

  it('tells a straight path from one that turns or goes back', () => {
    expect(
      collinear([
        { x: 0, y: 0 },
        { x: 5, y: 5 },
        { x: 10, y: 10 }
      ])
    ).equals(true)
    expect(
      collinear([
        { x: 0, y: 0 },
        { x: 10, y: 0 },
        { x: 10, y: 10 }
      ])
    ).equals(false)
    expect(
      collinear([
        { x: 0, y: 0 },
        { x: 8, y: 0 },
        { x: 2, y: 0 },
        { x: 10, y: 0 }
      ])
    ).equals(false)
    expect(
      collinear([
        { x: 3, y: 3 },
        { x: 3, y: 3 }
      ])
    ).equals(true)
    expect(
      collinear([
        { x: 3, y: 3 },
        { x: 4, y: 9 },
        { x: 3, y: 3 }
      ])
    ).equals(false)
  })

  it('draws taps, held drags and swipes, and a turning path as one stroke', async () => {
    const { m, steps } = fakePhone(TREE)
    await gesture(m, [{ x: 1.4, y: 2.6 }], 80)
    await gesture(m, [
      { x: 0, y: 0 },
      { x: 10, y: 10, duration: 300 }
    ])
    await gesture(
      m,
      [
        { x: 0, y: 0 },
        { x: 5, y: 5 },
        { x: 10, y: 10 }
      ],
      0
    )
    expect(steps).deep.equals([
      ['tapOnPoint', { point: '1,3' }],
      [
        'dragAndDrop',
        {
          from: { point: '0,0' },
          to: { point: '10,10' },
          holdDuration: 500,
          duration: 300
        }
      ],
      ['swipe', { startX: 0, startY: 0, endX: 10, endY: 10, duration: 1700 }]
    ])
    const turning = fakePhone(TREE)
    turning.m.dragPath = async (options: unknown) => {
      turning.steps.push(['dragPath', options])
    }
    await gesture(turning.m, [
      { x: 0, y: 0 },
      { x: 10.4, y: 0, duration: 200 },
      { x: 10, y: 9.6 }
    ])
    expect(turning.steps).deep.equals([
      [
        'dragPath',
        {
          points: ['0, 0', '10, 0', '10, 10'],
          holdDuration: 500,
          duration: 1050
        }
      ]
    ])
  })

  it('draws a rest on the way as a trembling finger, for as long', async () => {
    // 200 px in 1700 ms: a 200 ms rest is 23.5 px of trembling, 12 there and back.
    const drawn = stroke(
      [
        { x: 0, y: 0 },
        { x: 100, y: 0, pause: 200 },
        { x: 100, y: 100 }
      ],
      1700
    )
    expect(drawn.duration).equals(1900)
    expect(drawn.path).length(3 + 24)
    expect(drawn.path.slice(1, 4)).deep.equals([
      { x: 100, y: 0, pause: 200 },
      { x: 101, y: 0 },
      { x: 100, y: 0 }
    ])
    const resting = fakePhone(TREE)
    resting.m.dragPath = async (options: unknown) => {
      resting.steps.push(['dragPath', options])
    }
    // Straight, but resting on the way: a stroke too.
    await gesture(resting.m, [
      { x: 0, y: 0 },
      { x: 0, y: 50, pause: 100 },
      { x: 0, y: 100 }
    ])
    expect(resting.steps[0][0]).equals('dragPath')
    expect((resting.steps[0][1] as any).duration).equals(1800)
  })

  it('projects the field through its camera and places the runner targets', () => {
    const g = fieldGeometry(FIELD)
    const home = g.project(0, 0)
    const second = g.project(0, -38.8, 6)
    expect(home.x).closeTo(195, 1)
    expect(second.y).lessThan(home.y)
    const targets = g.targets(2)
    expect(targets).to.have.keys(['safe', 'out'])
    expect(Number.isFinite(targets.safe.x)).equals(true)
  })

  it('projects the field through the scoring frame on the phone', () => {
    const g = fieldGeometry(PHONE_FIELD)
    const near = (p: { x: number; y: number }, x: number, y: number): void => {
      expect(p.x).closeTo(x, 3)
      expect(p.y).closeTo(y, 3)
    }
    near(g.project(0, -18.44, 6), 197, 476)
    near(g.project(DEFENDERS['1B'].x, DEFENDERS['1B'].z, 6), 280, 425)
    near(g.project(DEFENDERS['3B'].x, DEFENDERS['3B'].z, 6), 111, 427)
    near(g.project(DEFENDERS.LF.x, DEFENDERS.LF.z, 6), 61, 373)
  })

  it("matches a camera fitted through the app's own scoring frame", () => {
    const { width, height } = PHONE_FIELD
    const frame = scoringFrame({
      width,
      height,
      insets: { top: 0, bottom: 0, left: 0, right: 0 },
      platform: 'web'
    })
    const camera = new PerspectiveCamera()
    applyFieldCamera(camera, {
      width,
      height,
      view: 'home',
      zoom: SCORING_CAMERA.zoom,
      tilt: SCORING_CAMERA.cameraTilt,
      heightOffset: SCORING_CAMERA.cameraHeight,
      bottomExtension: SCORING_BOTTOM_EXTENSION,
      frame: frame.camera
    })
    const points: Array<[number, number, number]> = [
      ...BASES.map(b => [b.x, b.z, 0.7] as [number, number, number]),
      [0, -95, 0.7],
      [0, -133, 8]
    ]
    const atTop = fieldGeometry({ ...PHONE_FIELD, y: 0 })
    const lower = fieldGeometry({ ...PHONE_FIELD, y: 100 })
    for (const [x, z, y] of points) {
      const p = new Vector3(x, y, z).project(camera)
      const expected = {
        x: ((p.x + 1) / 2) * width,
        y: ((1 - p.y) / 2) * height
      }
      const top = atTop.project(x, z, y)
      expect(top.x).closeTo(expected.x, 1e-6)
      expect(top.y).closeTo(expected.y, 1e-6)
      const moved = lower.project(x, z, y)
      expect(moved.x).closeTo(top.x, 1e-6)
      expect(moved.y).closeTo(top.y + 100, 1e-6)
    }
  })

  it('presses the pitcher above where the frame-less camera put it', () => {
    // The frame-less camera put this press at y 511, below the mound.
    expect(fieldGeometry(PHONE_FIELD).project(0, -18.44, 6).y).lessThan(500)
  })

  it("projects the sheets spec's pitcher press onto the drawn pitcher", () => {
    // sheets.e2e.ts presses the pitcher through this projection on the web;
    // on this field the triage measured him inside y 460–493.
    const pitcher = createPlayers().find(player => player.id === 'P')!
    const spot = fieldGeometry(PHONE_FIELD).project(
      pitcher.position.x,
      pitcher.position.z,
      5
    )
    expect(spot.y).within(460, 493)
    expect(spot.x).closeTo(PHONE_FIELD.width / 2, 3)
  })

  /**
   * A phone whose Safari loses a session it has not saved yet each time it
   * restarts; `saves` says which sign-ins (counted from 1) are saved.
   */
  const forgetfulSafari = (
    saves: (signIns: number) => boolean
  ): { m: any; steps: Array<[string, unknown]>; ctx: any } => {
    const runDir = mkdtempSync(join(tmpdir(), 'phone-scorer-'))
    let signedIn = true
    let saved = false
    let signIns = 0
    const { m, steps } = fakePhone(TREE, {
      visible: text =>
        text === 'Sign in to TeamStation'
          ? !signedIn
          : !text.startsWith('^Account, ') || signedIn
    })
    m.hierarchy = async () =>
      withLabel(signedIn ? 'Account, Bob Uecker' : 'Sign in to TeamStation')
    m.tapOn = async (options: any) => {
      steps.push(['tapOn', options])
      if (options.text === '^Sign Out$') signedIn = false
    }
    m.launchApp = async (options: any) => {
      steps.push(['launchApp', options])
      if (options?.stopApp === true && !saved) signedIn = false
    }
    const ctx = fakeCtx(runDir, m, { game1: 'gam_1' })
    const signIn = ctx.signIn
    ctx.signIn = async (role: string, on?: any) => {
      const account = await signIn(role, on)
      signIns++
      signedIn = true
      saved = saves(signIns)
      return account
    }
    return { m, steps, ctx }
  }
  it('sees the session outlive a Safari restart before the scorer starts', async () => {
    // Safari loses the first sign-in on its next restart and keeps the second.
    const { ctx } = forgetfulSafari(signIns => signIns >= 2)
    await openPhoneScorer(ctx, 'browser', NO_WAIT)
    const calls: string[] = ctx.calls
    expect(calls.filter(call => call === 'signIn scorer')).length(2)
    // The sign-in limits are cleared for the second sign-in too.
    expect(calls.filter(call => call === 'rateLimits')).length(2)
  })
  it('stops when Safari never keeps the session', async () => {
    const { ctx } = forgetfulSafari(() => false)
    const failed = await openPhoneScorer(ctx, 'browser', NO_WAIT).then(
      () => undefined,
      (error: unknown) => error
    )
    expect(String(failed)).contains('never kept the signed-in session')
    const calls: string[] = ctx.calls
    expect(calls.filter(call => call === 'signIn scorer')).length(3)
  })
  it('opens fresh games, signs out an earlier session and keeps its screens', async () => {
    const runDir = mkdtempSync(join(tmpdir(), 'phone-scorer-'))
    // An earlier world's scorer, with the same name as this world's.
    let signedIn = true
    const { m, steps } = fakePhone(TREE, {
      visible: text => (text !== 'Sign in to TeamStation' ? true : !signedIn)
    })
    m.hierarchy = async () =>
      withLabel(signedIn ? 'Account, Bob Uecker' : 'Sign in to TeamStation')
    m.tapOn = async (options: any) => {
      steps.push(['tapOn', options])
      if (options.text === '^Sign Out$') signedIn = false
    }
    const ctx = fakeCtx(runDir, m, { game1: 'gam_1', game2: 'gam_2' })
    const signIn = ctx.signIn
    ctx.signIn = async (role: string, on?: any) => {
      signedIn = true
      return await signIn(role, on)
    }
    const scorer = await openPhoneScorer(ctx, 'browser', NO_WAIT)
    expect(ctx.calls).deep.equals([
      'fixture scoring-preview',
      'rateLimits',
      'mobileBrowser browser https://stack.example.test/account',
      'signIn scorer'
    ])
    expect(await scorer.find(/^More$/)).deep.equals({
      x: 10,
      y: 20,
      width: 30,
      height: 40
    })
    let missing: unknown
    await scorer.find(/^Absent$/).catch((error: unknown) => {
      missing = error
    })
    expect(String(missing)).contains('Missing visible control')
    await scorer.tap('More')
    await scorer.visible('Ball')
    await scorer.absent('Balk')
    await scorer.touch({ x: 4, y: 5 })
    await scorer.gesture([
      { x: 0, y: 0 },
      { x: 0, y: 9 }
    ])
    await scorer.orient('landscape')
    expect((await scorer.geometry()).field).deep.equals(FIELD)
    expect(await scorer.freshGame({ restart: true })).equals('gam_1')
    expect(await scorer.freshGame({ dismiss: false })).equals('gam_2')
    let none: unknown
    await scorer.freshGame().catch((error: unknown) => {
      none = error
    })
    expect(String(none)).contains('no game 3')
    await scorer.shot('ready')
    scorer.log('done')
    scorer.finish()
    expect(readFileSync(join(runDir, 'steps.txt'), 'utf8')).equals(
      'Captured ready\ndone\n'
    )
    expect(
      JSON.parse(readFileSync(join(runDir, '01-ready.json'), 'utf8')).text
    ).equals('root')
    const names = steps.map(([name]) => name)
    expect(names).includes('scrollUntilVisible')
    // Safari is opened by typing the address into its own bar.
    expect(steps).deep.includes([
      'inputText',
      { text: 'https://stack.example.test/games/gam_1/score' }
    ])
    expect(names).not.includes('openLink')
    expect(steps).deep.includes([
      'stopApp',
      { appId: 'com.apple.mobilesafari' }
    ])
    expect(steps).deep.includes([
      'tapOn',
      { text: '^OK$', enabled: true, timeout: 10000 }
    ])
  })

  it('keeps a failure screen and the steps when a scenario fails', async () => {
    const runDir = mkdtempSync(join(tmpdir(), 'phone-scorer-'))
    const { m } = fakePhone(TREE)
    const signedOutPhone = fakePhone(withLabel('Sign in to TeamStation'))
    let signedIn = false
    signedOutPhone.m.hierarchy = async () =>
      withLabel(signedIn ? 'Account, Bob Uecker' : 'Sign in to TeamStation')
    signedOutPhone.m.tapOn = async (options: any) => {
      signedOutPhone.steps.push(['tapOn', options])
      if (options.text === '^Sign Out$') signedIn = false
    }
    const ctx = fakeCtx(runDir, signedOutPhone.m)
    const signIn = ctx.signIn
    ctx.signIn = async (role: string, on?: any) => {
      signedIn = true
      return await signIn(role, on)
    }
    let failed: unknown
    await withPhoneScorer(
      ctx,
      async scorer => {
        scorer.log('started')
        throw new Error('broken step')
      },
      NO_WAIT
    ).catch((error: unknown) => {
      failed = error
    })
    expect(String(failed)).contains('broken step')
    expect(readFileSync(join(runDir, 'steps.txt'), 'utf8')).equals(
      'started\nCaptured failure\n'
    )
    await withPhoneScorer(
      ctx,
      async scorer => {
        scorer.log('passed')
      },
      NO_WAIT
    )
    expect(readFileSync(join(runDir, 'steps.txt'), 'utf8')).equals('passed\n')
    const direct = phoneScorer(
      ctx,
      m,
      { world: 'w', nonce: 'n', accounts: {}, ids: {} },
      'https://o.example.test'
    )
    expect(direct.m).equals(m)
  })

  it('refuses an earlier session that Sign out leaves signed in', async () => {
    const runDir = mkdtempSync(join(tmpdir(), 'phone-scorer-'))
    const stuck = fakePhone(withLabel('Account, Bob Uecker'))
    const ctx = fakeCtx(runDir, stuck.m)
    let refused: unknown
    await openPhoneScorer(ctx, 'browser', NO_WAIT).catch((error: unknown) => {
      refused = error
    })
    expect(String(refused)).contains(
      'Still signed in as Bob Uecker after Sign out'
    )
    expect(ctx.calls).not.includes('signIn scorer')
  })

  it('places a fielder, drags and cancels runners, and scrolls sheet rows into view', async () => {
    const done: string[] = []
    let rowY = 900
    const fake = {
      geometry: async () => fieldGeometry(FIELD),
      visible: async (text: string) => {
        done.push(`visible ${text}`)
      },
      absent: async (text: string) => {
        done.push(`absent ${text}`)
      },
      tap: async (text: string) => {
        done.push(`tap ${text}`)
      },
      shot: async (label: string) => {
        done.push(`shot ${label}`)
      },
      touch: async (point: { x: number; y: number }) => {
        done.push(`touch ${Math.round(point.y)}`)
      },
      gesture: async (points: unknown[]) => {
        done.push(`gesture ${points.length}`)
        rowY = 400
      },
      find: async () => ({ x: 0, y: 10, width: 20, height: 20 }),
      nodes: async () => [
        { text: 'Hidden', bounds: { x: 0, y: 900, width: 10, height: 10 } },
        // The Overrides sheet's pinned bar, over the end of its list.
        {
          text: 'Apply Override',
          bounds: { x: 0, y: 640, width: 390, height: 44 }
        },
        ...['First base', 'Second base', 'Third base']
          .concat(
            ['Player 6', 'Player 7', 'Player 8'].flatMap(name =>
              ['First base', 'Second base', 'Third base'].map(
                // The world's players wear their numbers.
                base => `Choose ${base} ${name} #${name.slice(-1)}`
              )
            )
          )
          .map(text => ({
            text,
            bounds: { x: 0, y: rowY, width: 10, height: 10 }
          }))
      ]
    } as unknown as PhoneScorer
    await fieldAndTrajectory(fake)
    await dragRunner(fake, 1, 'out')
    await cancelRunner(fake)
    await loadBases(fake)
    expect(done.slice(0, 5)).deep.equals([
      'visible Tap or drag a player to where the ball was fielded',
      'gesture 2',
      'visible Drag up and down for ball trajectory',
      'shot trajectory-before-movement',
      'shot trajectory-still-waiting'
    ])
    expect(done).includes('touch 20')
    // The three bases and their players, each above the bar, then the bar.
    expect(done.slice(done.indexOf('tap Overrides') + 1)).deep.equals([
      ...Array(6).fill('touch 405'),
      'touch 662'
    ])
    let missing: unknown
    await tapInSheet(fake, 'Nowhere').catch((error: unknown) => {
      missing = error
    })
    expect(String(missing)).contains('Missing sheet row Nowhere')
    let stuck: unknown
    await tapInSheet(fake, 'Hidden').catch((error: unknown) => {
      stuck = error
    })
    expect(String(stuck)).contains('Cannot scroll to sheet row Hidden')
  })
  it('touches an Overrides row only above the pinned Apply Override bar', async () => {
    const run = async (
      label: string,
      bar: { y: number; enabled?: boolean } | undefined
    ): Promise<{ touched: number[]; swipes: Array<Array<{ y: number }>> }> => {
      let rowY = 703
      const touched: number[] = []
      const swipes: Array<Array<{ y: number }>> = []
      const fake = {
        geometry: async () => fieldGeometry(PHONE_FIELD),
        nodes: async () => [
          {
            text: 'First base',
            bounds: { x: 0, y: rowY, width: 393, height: 57 }
          },
          ...(bar == null
            ? []
            : [
                {
                  text: 'Apply Override',
                  enabled: bar.enabled,
                  bounds: { x: 16, y: bar.y, width: 361, height: 44 }
                }
              ])
        ],
        touch: async (point: { x: number; y: number }) => {
          touched.push(point.y)
        },
        gesture: async (points: Array<{ y: number }>) => {
          swipes.push(points)
          rowY -= 30
        }
      } as unknown as PhoneScorer
      await tapInSheet(fake, label)
      return { touched, swipes }
    }
    // Disabled until a change is made, the bar still covers the row.
    const under = await run('First base', { y: 700, enabled: false })
    expect(under.swipes.length).greaterThan(0)
    for (const swipe of under.swipes)
      for (const point of swipe) expect(point.y).lessThan(700)
    expect(under.touched).length(1)
    // Touched once the row's centre is above the bar, less its margin.
    expect(under.touched[0]).at.most(688)
    expect(under.touched[0]).greaterThan(688 - 30)
    // The bar's own label touches the bar.
    const apply = await run('Apply Override', { y: 700 })
    expect(apply).deep.equals({ touched: [722], swipes: [] })
    // No bar on the screen (none, or one scrolled off below the field):
    // the field's own bottom alone applies.
    for (const bar of [undefined, { y: 800 }]) {
      const alone = await run('First base', bar)
      expect(alone).deep.equals({ touched: [731.5], swipes: [] })
    }
  })
  it('asks a sideways phone to turn back, and lets it go once upright', async function () {
    const done: string[] = []
    const s = {
      orient: async (o: string) => {
        done.push(`orient ${o}`)
      },
      visible: async (t: string) => {
        done.push(`visible ${t}`)
      },
      absent: async (t: string) => {
        done.push(`absent ${t}`)
      },
      shot: async (l: string) => {
        done.push(`shot ${l}`)
      }
    } as unknown as PhoneScorer
    await rotateNotice(s, 'rotate-scoring')
    expect(done).deep.equals([
      'orient landscape',
      'visible ^Rotate to portrait',
      'shot rotate-scoring',
      'orient portrait',
      'absent ^Rotate to portrait'
    ])
  })
  it('touches a roster row only once it is clear of the footer', async function () {
    const touched: number[] = []
    let rowY = 820
    const sheet = (footer: boolean): PhoneScorer =>
      ({
        nodes: async () => [
          {
            text: 'Create Player',
            bounds: { x: 20, y: rowY, width: 300, height: 40 }
          },
          ...(footer
            ? [
                {
                  text: 'Save Rosters',
                  bounds: { x: 200, y: 800, width: 150, height: 44 }
                }
              ]
            : [])
        ],
        touch: async (point: { x: number; y: number }) => {
          touched.push(Math.round(point.y))
        },
        gesture: async (points: Array<{ duration?: number }>) => {
          strokes.push(points.at(-1)?.duration)
          rowY -= 240
        }
      }) as unknown as PhoneScorer
    const strokes: Array<number | undefined> = []
    await tapInRosterSheet(sheet(true), 'Create Player')
    expect(touched).deep.equals([600])
    // Quick, so Safari scrolls rather than selecting the row's text.
    expect(strokes).deep.equals([300])
    const failures: string[] = []
    for (const [footer, label] of [
      [true, 'Nowhere'],
      [false, 'Create Player']
    ] as const)
      await tapInRosterSheet(sheet(footer), label).catch((error: unknown) => {
        failures.push(String(error))
      })
    expect(failures[0]).contains('Missing roster row Nowhere')
    expect(failures[1]).contains('has no Save Rosters')
    rowY = 5000
    const stuck = {
      ...sheet(true),
      gesture: async () => undefined
    } as unknown as PhoneScorer
    let error: unknown
    await tapInRosterSheet(stuck, 'Create Player').catch((caught: unknown) => {
      error = caught
    })
    expect(String(error)).contains('above the footer')
  })
})

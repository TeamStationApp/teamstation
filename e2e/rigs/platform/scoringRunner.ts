import { BASES } from '../../../src/app/field/fieldModel'
import type { TeamStationClient } from '../../../src/common/api'
import type { FixtureManifest } from '../../core/fixtures'
import type { HarnessContext } from '../../core/spec'
import type { GoldenOptions } from '../../core/visual'
import { dropRunner, playerAt } from '../fieldPointer'
import { THREE_STATE } from '../fieldScene.cjs'
import { labelCss } from '../schedule/divisionStages'
import {
  type Bounds,
  DEFENDERS,
  fieldGeometry,
  flatten,
  type Point
} from '../scoring/phoneWebScorer'
import { fieldDriver } from '../scoring/scoringPage'
import { tapPoint } from '../tapPoint'

/**
 * A scorer on the web scoring screen of a fresh `scoring-game` world, in this
 * surface's browser, with the first visitor walked to first base: what the
 * runner-play scenarios start from. Every step acts through maestro-d on the
 * screen; the game's stored events are read back through the API as the
 * scorer, which is what each step waits on.
 */
export interface ScoringRunner {
  m: any
  world: FixtureManifest
  game: string
  api: TeamStationClient
  /** The game's stored events. */
  read: () => Promise<any>
  /** The stored at-bat in progress. */
  current: () => Promise<any>
  /** The in-progress at-bat's TeamStation actions, as stored. */
  actions: () => Promise<number>
  /** Waits up to 15 s for `check`, failing with `label`. */
  wait: (label: string, check: () => Promise<boolean>) => Promise<void>
  tap: (text: string) => Promise<void>
  /** Undo, until the stored actions are back to `count`. */
  undo: (count: number) => Promise<void>
  /** A golden of the screen now, the scoreboard's team names left out. */
  golden: () => Promise<GoldenOptions>
  /** Where to press on the player at `position` ("R1", "CF") now. */
  at: (position: string) => Promise<Record<string, unknown>>
  /**
   * Drags the runner standing at `base` towards the next base, or holds him
   * there, and drops him on the Safe target the field lays out for it.
   */
  drag: (base: number, towards: 'next' | 'stay') => Promise<void>
  /** Drags the runner on first towards second and picks `reason`. */
  choose: (reason: string) => Promise<void>
  /** Taps a pitch button and waits for it to be stored. */
  sendPitch: (label: string) => Promise<void>
}

/** The world's first visitor, walked to first base by the seed. */
const RUNNER = 'Visitor 01'

/** The phone window the web-chromium rows are scored in. */
export const SCORING_WINDOW = { width: 390, height: 844 }

export const pause = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

/**
 * Where a tap on the pitch button `label` lands. In a browser the button
 * itself, by its accessible label: a text match lands on the label inside
 * it, which has pointer-events none, and maestro-d never finds that
 * actionable. A phone's browser is read through its hierarchy, by text.
 */
export function pitchSelector(
  surface: string,
  label: string
): Record<string, string> {
  return surface === 'web-chromium'
    ? { css: labelCss(label) }
    : { text: `^${label}$` }
}

const escaped = (text: string): string =>
  text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * The scoreboard's accessible summary with `name` on `base` ("first base
 * Visitor 01"): the field itself shows only a short name, which every
 * visitor shares. Third base ends the summary, so nothing need follow.
 */
export function onBase(base: string, name: string): string {
  return `.* · ${base} base ${escaped(name)}(?: · .*)?`
}

/** Where the world's first nine hosts field, batting one to nine, P to RF. */
export const FIELDING: Record<string, string> = Object.fromEntries(
  ['P', 'C', '1B', '2B', '3B', 'SS', 'LF', 'CF', 'RF'].map((position, i) => [
    `Host 0${i + 1}`,
    position
  ])
)

/** What marks the stand-in over the field's scoreboard. */
const BOARD_MARK = 'data-e2e-scoreboard'

/**
 * A page script that lays a transparent stand-in over the 3D scoreboard,
 * where it draws now, for a golden to mask: the board spells out the teams'
 * names, which carry the world's nonce. Reads the field's scene.
 */
const BOARD_STAND_IN = `{
  ${THREE_STATE}
  if (three == null) throw new Error('No field scene')
  const board = three.scene.getObjectByName('vintage-scoreboard')
  if (board == null) throw new Error('No scoreboard in the scene')
  const xs = [], ys = []
  board.traverseVisible(mesh => {
    if (!mesh.geometry) return
    mesh.geometry.computeBoundingBox()
    const { min, max } = mesh.geometry.boundingBox
    for (const x of [min.x, max.x])
      for (const y of [min.y, max.y])
        for (const z of [min.z, max.z]) {
          const v = mesh.localToWorld(mesh.position.clone().set(x, y, z))
          const [px, py] = project(v.x, v.y, v.z)
          xs.push(px)
          ys.push(py)
        }
  })
  let mark = document.querySelector('[${BOARD_MARK}]')
  if (mark == null) {
    mark = document.createElement('div')
    mark.setAttribute('${BOARD_MARK}', '')
    mark.style.position = 'fixed'
    mark.style.pointerEvents = 'none'
    document.body.appendChild(mark)
  }
  mark.style.left = Math.min(...xs) + 'px'
  mark.style.top = Math.min(...ys) + 'px'
  mark.style.width = Math.max(...xs) - Math.min(...xs) + 'px'
  mark.style.height = Math.max(...ys) - Math.min(...ys) + 'px'
}`

/**
 * Where the player at `position` ("R1" … "R3", "P" … "RF") stands on a
 * phone's screen whose field fills `field`. Safari lists the field as one
 * picture and none of its players, so they are found by their places.
 */
export function playerPoint(field: Bounds, position: string): Point {
  const spot = /^R[1-3]$/.test(position)
    ? BASES[Number(position.slice(1))]
    : DEFENDERS[position]
  if (spot == null) throw new Error(`No player plays ${position}`)
  return fieldGeometry(field).project(spot.x, spot.z, 6)
}

/** The bounds of the field in a phone's browser, from its tree. */
async function fieldBounds(m: any): Promise<Bounds> {
  const field = flatten(await m.hierarchy()).find(
    node => /^Baseball field\b/.test(node.text ?? '') && node.bounds != null
  )
  if (field?.bounds == null) throw new Error('The page lists no Baseball field')
  return field.bounds
}

/** Where to press on the player at `position` in a phone's browser. */
export async function phonePlayer(
  m: any,
  position: string
): Promise<{ point: string }> {
  return tapPoint(playerPoint(await fieldBounds(m), position))
}

/**
 * Drags the runner standing at `base` in a phone's browser towards the next
 * base, or holds him there, and drops him on the Safe target of the base he
 * is then headed for.
 */
export async function dragPhoneRunner(
  m: any,
  base: number,
  towards: 'next' | 'stay'
): Promise<void> {
  const field = await fieldBounds(m)
  const to = towards === 'next' ? base + 1 : base
  await m.dragAndDrop({
    from: tapPoint(playerPoint(field, `R${base}`)),
    to: tapPoint(fieldGeometry(field).targets(to).safe),
    holdDuration: 500,
    duration: 1800
  })
}

/** The last pitch of a stored at-bat. */
export function lastPitch(play: any): any {
  return (play?.playEvents ?? []).filter((p: any) => p.isPitch).at(-1)
}

/**
 * Opens this surface's browser at `path` on the stack, signed in as the
 * world's scorer: the phone's own browser on web-safari-ios, this machine's
 * browser at a phone's size on web-chromium.
 */
export async function openSignedIn(
  ctx: HarnessContext,
  path: string
): Promise<any> {
  const origin = ctx.stack.origin
  const phone = ctx.surface === 'web-safari-ios'
  let m: any
  if (phone) m = await ctx.mobileBrowser('phone', `${origin}/sign-in`)
  else {
    m = (await ctx.browser(SCORING_WINDOW)).m
  }
  if (!phone) await m.openLink({ link: `${origin}/sign-in` })
  await ctx.signIn('scorer', m)
  await m.openLink({
    link: `${origin}${path}`,
    ...(phone ? { browser: true } : {})
  })
  return m
}

/** The scorer's API client on the stack, signed in through the API. */
export async function scorerApi(
  ctx: HarnessContext,
  world: FixtureManifest
): Promise<TeamStationClient> {
  const { TeamStationClient: Client } = await import('../../../src/common/api')
  const { signInTestAccount } =
    await import('../../../src/test/passwordFixtures')
  const baseUrl = `${ctx.stack.origin}/api/v1`
  return new Client({
    baseUrl,
    token: await signInTestAccount(baseUrl, world.accounts.scorer)
  })
}

/** Seeds a game, opens its scoring screen and puts the first visitor on first. */
export async function openScoringRunner(
  ctx: HarnessContext
): Promise<ScoringRunner> {
  const world = await ctx.fixture('scoring-game')
  const game = world.ids.game
  const api = await scorerApi(ctx, world)
  const m = await openSignedIn(ctx, `/games/${game}/score`)
  const read = async (): Promise<any> => await api.gameEvents(game)
  const current = async (): Promise<any> => (await read()).currentPlay
  const actions = async (): Promise<number> =>
    ((await current())?.teamStation?.actions ?? []).length
  const wait = async (
    label: string,
    check: () => Promise<boolean>
  ): Promise<void> => {
    const until = Date.now() + 15000
    while (!(await check())) {
      if (Date.now() > until) throw new Error(`Timed out: ${label}`)
      await pause(100)
    }
  }
  const tap = async (text: string): Promise<void> => {
    await m.tapOn({ text })
  }
  const at = async (position: string): Promise<Record<string, unknown>> => {
    if (ctx.surface !== 'web-chromium') return await phonePlayer(m, position)
    // Once the field is at rest: a press while players still run to their
    // places is lost to the motion.
    const [x, y] = await playerAt(fieldDriver(m), position)
    return { point: `${Math.round(x)},${Math.round(y)}` }
  }
  const golden = async (): Promise<GoldenOptions> => {
    if (ctx.surface !== 'web-chromium') return {}
    await fieldDriver(m).evaluate(
      `(() => { ${BOARD_STAND_IN}; return true })()`
    )
    return { mask: [{ css: `[${BOARD_MARK}]` }] }
  }
  const drag = async (
    base: number,
    towards: 'next' | 'stay'
  ): Promise<void> => {
    if (ctx.surface === 'web-chromium') {
      // A drag onto a fixed point never lands on the target the field lays
      // out; the field rig's drag starts at the runner and ends on it.
      await dropRunner(fieldDriver(m), base, 'Safe', towards)
      return
    }
    await dragPhoneRunner(m, base, towards)
  }

  const runner: ScoringRunner = {
    m,
    world,
    game,
    api,
    read,
    current,
    actions,
    wait,
    tap,
    at,
    golden,
    drag,
    undo: async count => {
      await tap('^Undo.*')
      await wait('Undo persisted', async () => (await actions()) === count)
      await pause(400)
    },
    choose: async reason => {
      await drag(1, 'next')
      await tap(`^${reason}$`)
      // Its sheet slides down before the screen under it takes a tap; a
      // reason that asks more swaps the sheet's title for its question.
      await m.assertNotVisible({
        text: '^Runner (advance|out)$',
        timeout: 15000
      })
    },
    sendPitch: async label => {
      const before = await actions()
      await m.tapOn(pitchSelector(ctx.surface, label))
      await wait('pitch persisted', async () => (await actions()) !== before)
      await pause(450)
    }
  }
  await m.assertVisible({ text: '^Ball$', timeout: 30000 })
  // A fresh game: four balls put the first visitor on first base.
  for (let i = 0; i < 4; i++) await runner.sendPitch('Ball')
  await m.assertVisible({ text: onBase('first', RUNNER), timeout: 15000 })
  // The screen can show the walk before the stored game has moved on to the
  // next batter, and a scenario's baseline is read from the stored game.
  await wait('the next at-bat stored', async () => {
    const events = await read()
    return events.plays.length >= 1 && events.currentPlay?.count?.balls === 0
  })
  return runner
}

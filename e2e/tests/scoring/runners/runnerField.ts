import { expect } from 'chai'
import { Matrix4, Vector3 } from 'three'

import { BASES, createPlayers } from '../../../../src/app/field/fieldModel'
import type { ScoringAction } from '../../../../src/common/scoring/actions'
import type { GameState } from '../../../../src/common/scoring/state'
import type { FixtureManifest } from '../../../core/fixtures'
import { eventually } from '../../../core/readback'
import type { HarnessContext } from '../../../core/spec'
import type { Page } from '../../../core/web'
import { THREE_STATE } from '../../../rigs/fieldScene.cjs'
import {
  nativeRunnerGeometry,
  type RunnerGeometry
} from '../../../rigs/scoring/runnerFieldGeometry'
import {
  type Book,
  bookReader,
  literal,
  openScorer,
  type Scorer
} from '../../../rigs/scoring/scorerSheets'
import { enabled, pressControl } from '../../../rigs/scoring/webScorer'

export const PHONE_PORTRAIT = { width: 412, height: 915 }

const BALL: ScoringAction = { type: 'pitch', call: 'B' }

/** Four balls: the batter walks to first, pushing any runner forced ahead. */
export const WALK: ScoringAction[] = [BALL, BALL, BALL, BALL]

export interface ScoringField {
  app: Scorer
  world: FixtureManifest
  readBook: () => Promise<Book>
  readOffense: () => Promise<GameState['liveData']['linescore']['offense']>
  m: any
  web: boolean
  /** The page, to read, on the web alone. */
  page?: Page
  /** Taps the control the screen labels `label`, once it is enabled. */
  tap: (label: string) => Promise<void>
  /** Waits until something on screen reads or is labelled `label`. */
  shown: (label: string | RegExp, timeout?: number) => Promise<void>
  /** Whether something on screen reads or is labelled `label`, now. */
  showing: (label: string | RegExp) => Promise<boolean>
  /**
   * The correction window's countdown as drawn, in whole seconds, and its
   * full length, or null while no window is open.
   */
  countdown: () => Promise<{ now: number | null; max: number | null } | null>
  /**
   * Where the field draws now: the app's window, or the page's field canvas,
   * projected with the screen's home view.
   */
  field: () => Promise<RunnerGeometry>
  /** The labels on screen that match `pattern`, in screen order. */
  labels: (pattern: RegExp) => Promise<string[]>
  /** Scores `actions` on the game through the API, as another device would. */
  seed: (
    actions: ScoringAction[] | ((game: GameState) => ScoringAction[])
  ) => Promise<void>
  /** Opens the Score screen again, read from the server. */
  reopen: () => Promise<void>
}

/**
 * Seeds the game with `seed` (walks and outs, through the scorer's API
 * session), signs the scorekeeper in and opens the game's Score screen, in a
 * browser in a window of `size`.
 */
export async function openScoringField(
  ctx: HarnessContext,
  seed: ScoringAction[],
  size = PHONE_PORTRAIT
): Promise<ScoringField> {
  const world = await ctx.fixture('coach-game')
  const { TeamStationClient } = await import('../../../../src/common/api')
  const { signInTestAccount } =
    await import('../../../../src/test/passwordFixtures')
  const { scoreWith, openStoredSession } = await import('./scoringWorld')
  const api = `${ctx.stack.origin}/api/v1`
  const account = world.accounts.scorekeeper
  const client = new TeamStationClient({
    baseUrl: api,
    token: await signInTestAccount(api, account)
  })
  const book = bookReader(ctx, account)
  const readBook: ScoringField['readBook'] = async () =>
    await book(world.ids.game)
  const readOffense: ScoringField['readOffense'] = async () =>
    (await openStoredSession(client, world.ids.game)).state.liveData.linescore
      .offense
  const scoreSeed: ScoringField['seed'] = async (
    actions: ScoringAction[] | ((game: GameState) => ScoringAction[])
  ) => {
    await scoreWith(client, world.ids.game, actions)
  }
  if (seed.length > 0) await scoreSeed(seed)

  const app = await openScorer(ctx, 'scorekeeper', size)
  const { m, web } = app
  const labels = async (pattern: RegExp): Promise<string[]> => {
    if (web != null)
      return await web.page.evaluate((source: string) => {
        const re = new RegExp(source)
        return Array.from(document.querySelectorAll('[aria-label]'))
          .filter(
            n =>
              n.getClientRects().length > 0 &&
              getComputedStyle(n).visibility !== 'hidden' &&
              // A menu or a pop-up on its way out is on show no longer.
              n.closest('[aria-hidden="true"]') == null
          )
          .map(n => n.getAttribute('aria-label')!)
          .filter(s => re.test(s))
      }, pattern.source)
    const found = (await app.nodes())
      .flatMap(n => [n.accessibilityText, n.text, n.id])
      .filter((s): s is string => typeof s === 'string' && pattern.test(s))
    return [...new Set(found)]
  }
  const showing: ScoringField['showing'] = async label => {
    const pattern =
      typeof label === 'string' ? new RegExp('^' + literal(label) + '$') : label
    if (web == null) return (await labels(pattern)).length > 0
    return await web.page.evaluate((source: string) => {
      const re = new RegExp(source)
      return [
        ...document.querySelectorAll(
          '[aria-label], [aria-live], [role], span, div'
        )
      ].some(n => {
        if (
          n.getClientRects().length === 0 ||
          getComputedStyle(n).visibility === 'hidden' ||
          // On its way out.
          n.closest('[aria-hidden="true"]') != null
        )
          return false
        const label = n.getAttribute('aria-label')
        return (
          (label != null && re.test(label)) ||
          (n.childElementCount === 0 &&
            n.textContent != null &&
            re.test(n.textContent))
        )
      })
    }, pattern.source)
  }
  const shown: ScoringField['shown'] = async (label, timeout = 30000) => {
    if (web == null) {
      const pattern =
        typeof label === 'string' ? '^' + literal(label) + '$' : label.source
      await app.shown(pattern, timeout)
      return
    }
    await eventually(async () => {
      expect(
        await showing(label),
        `Visible scorer control or text: ${String(label)}`
      ).equals(true)
    }, timeout)
  }
  const countdown: ScoringField['countdown'] = async () => {
    if (web != null)
      return await web.page.evaluate(() => {
        const n = document.querySelector('[aria-label="Time to edit play"]')
        return n == null
          ? null
          : {
              now: Number(n.getAttribute('aria-valuenow')),
              max: Number(n.getAttribute('aria-valuemax'))
            }
      })
    const node = (await app.nodes()).find(n =>
      [n.id, n.accessibilityText, n.text].includes('Time to edit play')
    )
    if (node == null) return null
    const seconds = (await app.nodes()).find(n =>
      [n.id, n.accessibilityText].includes('Seconds to edit play')
    )
    const raw =
      (seconds as { value?: string } | undefined)?.value ??
      seconds?.text ??
      (node as { value?: string }).value ??
      ''
    const digit = /^([1-5])$/.exec(raw)
    return { now: digit == null ? null : Number(digit[1]), max: null }
  }
  const field = async (): Promise<RunnerGeometry> => {
    if (web == null)
      return nativeRunnerGeometry(
        await app.nodes(),
        ctx.surface === 'ios-app' ? 'ios' : 'android'
      )
    const camera = (await web.page.evaluate(`(() => {
      ${THREE_STATE}
      if (three == null) throw new Error('No scoring camera')
      const rect = three.gl.domElement.getBoundingClientRect().toJSON()
      return { rect, projection: three.camera.projectionMatrix.toArray(), inverse: three.camera.matrixWorldInverse.toArray() }
    })()`)) as {
      rect: RunnerGeometry['rect']
      projection: number[]
      inverse: number[]
    }
    const rect = camera.rect
    const matrix = new Matrix4()
      .fromArray(camera.projection)
      .multiply(new Matrix4().fromArray(camera.inverse))
    const project = (
      x: number,
      z: number,
      y: number
    ): { x: number; y: number } => {
      const v = new Vector3(x, y, z).applyMatrix4(matrix)
      return {
        x: rect.x + ((1 + v.x) * rect.width) / 2,
        y: rect.y + ((1 - v.y) * rect.height) / 2
      }
    }
    const players = createPlayers()
    return {
      rect,
      base: (base, y = 3) => project(BASES[base].x, BASES[base].z, y),
      fielder: (position, y = 5) => {
        const player = players.find(p => p.id === position)
        if (player == null) throw new Error(`Unknown fielder ${position}`)
        return project(player.position.x, player.position.z, y)
      }
    }
  }
  const reopen: ScoringField['reopen'] = async () => {
    await app.open(`games/${world.ids.game}/score`)
    await m.assertVisible({ text: '^Ball$', timeout: 90000 })
    // Reopening a seeded walk can offer to advance its other runners. Keep
    // them on their seeded bases and finish that at-bat before the scenario.
    if (web == null) {
      await eventually(async () => {
        const done = await app.find('Finish at-bat')
        const ball = await app.find('Ball')
        expect(
          done != null || (ball != null && ball.enabled !== false)
        ).to.equal(true)
      })
    }
    if ((await labels(/^Finish at-bat$/)).length > 0) {
      await app.tap('Finish at-bat')
      await eventually(async () => {
        expect(await showing('Finish at-bat')).to.equal(false)
      })
    }
  }
  await reopen()
  return {
    app,
    world,
    readBook,
    readOffense,
    m,
    web: web != null,
    page: web?.page,
    tap:
      web == null
        ? app.tap
        : async label => {
            await pressControl(m, web.page, enabled(label), label)
          },
    shown,
    showing,
    countdown,
    field,
    labels,
    seed: scoreSeed,
    reopen
  }
}

export const point = ({ x, y }: { x: number; y: number }): string =>
  `${Math.round(x)},${Math.round(y)}`

/** The enabled state exposed by the actual scoring button. */
export async function disabled(
  field: ScoringField,
  label: string
): Promise<boolean> {
  if (field.app.web != null) {
    return await field.app.web.page.evaluate((name: string) => {
      const button = [...document.querySelectorAll('[aria-label]')].find(
        e =>
          e.getAttribute('aria-label') === name && e.getClientRects().length > 0
      )
      if (button == null) throw new Error(`Missing button ${name}`)
      return (
        button.getAttribute('aria-disabled') === 'true' ||
        button.hasAttribute('disabled')
      )
    }, label)
  }
  const button = await field.app.find(label)
  if (button == null) throw new Error(`Missing enabled state for ${label}`)
  return button.enabled === false
}

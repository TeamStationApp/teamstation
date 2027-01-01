import { expect } from 'chai'
import { writeFileSync } from 'fs'
import { PNG } from 'pngjs'
import { PerspectiveCamera, Vector3 } from 'three'

import {
  applyFieldCamera,
  SCORING_BOTTOM_EXTENSION,
  SCORING_CAMERA
} from '../../../../src/app/field/cameraModel'
import { BASES, createPlayers } from '../../../../src/app/field/fieldModel'
import { FIELD_EDGE_GAP } from '../../../../src/app/field/fieldSafeArea'
import { scoringFrame } from '../../../../src/app/field/scoringFrame'
import { initialHitTarget } from '../../../../src/app/field/trajectoryGuide'
import { NOTICE_TEXT_AREA } from '../../../../src/app/scoring/scoringControlStyle'
import type { ScoringAction } from '../../../../src/common/scoring/actions'
import type { ScoringSession } from '../../../../src/common/scoring/session'
import type { GameState } from '../../../../src/common/scoring/state'
import type { FixtureManifest } from '../../../core/fixtures'
import { type Accepted, checkMotion } from '../../../core/motion'
import { eventually } from '../../../core/readback'
import type { HarnessContext } from '../../../core/spec'
import { makeRunTool, ocrBox, recordScreen } from '../../../core/video'
import { motionPage } from '../../../rigs/app/motionPage'
import { clearSignInLimits } from '../../../rigs/coach/coachApp'
import { installSceneProbe } from '../../../rigs/fieldPointer'
import { THREE_STATE } from '../../../rigs/fieldScene.cjs'
import { scriptLiteral } from '../../../rigs/pageScript'
import { UNSEEN_BOXES } from '../../../rigs/scoring/motionSteps'
import type { RunnerGeometry } from '../../../rigs/scoring/runnerFieldGeometry'
import {
  boardLine,
  boardOnScreen,
  readScoreboard
} from '../../../rigs/scoring/scoreboardPhoto'
import {
  literal,
  type Node,
  openScorer,
  type Scorer
} from '../../../rigs/scoring/scorerSheets'
import { enabled, pressControl } from '../../../rigs/scoring/webScorer'
import type { ScoringField } from '../runners/runnerField'

/**
 * What the softball rules' specs share: the `softball-game` world (an
 * iPride league whose games score under iPride C, A and B), requests to the
 * stack's API as any of its people, plays seeded under each game's own rules
 * (as `game-rules/rulesApi.ts` scores them, never Baseball's), and the
 * scoring screen opened through `openScorer` on the run's surface, as
 * `runners/runnerField.ts` opens it. Server and app code loads only inside a
 * scenario.
 */

/** A phone's portrait window, for the runner's browser. */
export const PHONE_PORTRAIT = { width: 412, height: 915 }

export type Person = 'scorekeeper' | 'coach' | 'reader' | 'leagueAdmin'
/** A computer's window, whose scoring screen has its side column. */
export const WIDE_WINDOW = { width: 1280, height: 900 }

export type GameKey = 'cVsC' | 'cVsA' | 'aVsB'

export interface Reply {
  status: number
  body: any
}

export interface SoftballWorld {
  ctx: HarnessContext
  world: FixtureManifest
  ids: Record<string, string>
  /** A request to the stack's API as `who`, its answer parsed. */
  call: (
    who: Person,
    method: string,
    path: string,
    body?: unknown
  ) => Promise<Reply>
  /** `GET /games/:gameId/rules` as `who`, checked to answer 200. */
  rules: (game: GameKey, who?: Person) => Promise<any>
  /** The game as stored, folded under its own rules by the scorekeeper. */
  state: (game: GameKey) => Promise<GameState>
  /** Scores `actions` on the game through the API, as another device would. */
  seed: (
    game: GameKey,
    actions: ScoringAction[] | ((state: GameState) => ScoringAction[])
  ) => Promise<void>
}

const parsed = (text: string): unknown => {
  if (text === '') return null
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

/** Seeds this scenario's `softball-game` world and signs nobody in yet. */
export async function softballWorld(
  ctx: HarnessContext
): Promise<SoftballWorld> {
  const world = await ctx.fixture('softball-game')
  await clearSignInLimits(ctx)
  const { signInTestAccount } =
    await import('../../../../src/test/passwordFixtures')
  const { GAME_SOCKET_PROTOCOL, PROTOCOL_HEADER } =
    await import('../../../../src/common/gameSocket')
  const { SCORING_FEATURE_HEADER } =
    await import('../../../../src/common/scoring/teamRecord')
  const { SCORING_FEATURES } =
    await import('../../../../src/common/scoring/actions')
  const api = `${ctx.stack.origin.replace(/\/+$/, '')}/api/v1`
  const tokens = new Map<Person, string>()
  const token = async (who: Person): Promise<string> => {
    const known = tokens.get(who)
    if (known != null) return known
    const fresh = await signInTestAccount(api, world.accounts[who])
    tokens.set(who, fresh)
    return fresh
  }
  const call: SoftballWorld['call'] = async (who, method, path, body) => {
    const response = await fetch(`${api}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${await token(who)}`,
        [PROTOCOL_HEADER]: String(GAME_SOCKET_PROTOCOL),
        [SCORING_FEATURE_HEADER]: SCORING_FEATURES,
        ...(body === undefined ? {} : { 'content-type': 'application/json' })
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    })
    return { status: response.status, body: parsed(await response.text()) }
  }
  const gameId = (game: GameKey): string => {
    const id = world.ids[game]
    if (id == null) throw new Error(`softball-game names no ${game}`)
    return id
  }
  const rules: SoftballWorld['rules'] = async (game, who = 'scorekeeper') => {
    const read = await call(who, 'GET', `/games/${gameId(game)}/rules`)
    expect(read.status, `${who} reads ${game}'s rules`).equals(200)
    return read.body
  }
  /** A session on the game, opened as the app opens one, under its rules. */
  const session = async (game: GameKey): Promise<ScoringSession> => {
    const { TeamStationClient } = await import('../../../../src/common/api')
    const { ScoringSession } =
      await import('../../../../src/common/scoring/session')
    const { startingSetup, teamsOf } =
      await import('../../../../src/common/scoring/startingSetup')
    const client = new TeamStationClient({
      baseUrl: api,
      token: await token('scorekeeper')
    })
    const id = gameId(game)
    const detail = await client.game(id)
    const rulesNow = detail.rules
    if (rulesNow == null) throw new Error(`${game} is served no rules`)
    const [away, home, awayDefault, homeDefault] = await Promise.all([
      client.roster(detail.awayTeamId),
      client.roster(detail.homeTeamId),
      client.defaultLineup(detail.awayTeamId).then(found => found.lineup),
      client.defaultLineup(detail.homeTeamId).then(found => found.lineup)
    ])
    return await ScoringSession.open(
      {
        load: async loaded => await client.gameEvents(loaded),
        save: async (saved, change) =>
          await client.saveGameEvents(saved, change)
      },
      id,
      {
        gamePk: id,
        teams: teamsOf(detail),
        setup: startingSetup(
          detail,
          away,
          home,
          { away: awayDefault, home: homeDefault },
          false,
          rulesNow.rules
        ),
        fenceDistanceFt: detail.fenceDistanceFt,
        rules: rulesNow
      },
      { requireCurrentSetup: true }
    )
  }
  return {
    ctx,
    world,
    ids: world.ids,
    call,
    rules,
    state: async game => (await session(game)).state,
    seed: async (game, actions) => {
      const opened = await session(game)
      const list =
        typeof actions === 'function' ? actions(opened.state) : actions
      for (const action of list)
        expect(
          opened.apply(action).problems,
          JSON.stringify(action)
        ).deep.equals([])
      await opened.flush()
      expect(opened.saveFailure, 'the seeded plays saved').equals(null)
    }
  }
}

/** Where a point of the field (feet; y up) draws on the screen now. */
export type Project = (
  x: number,
  z: number,
  y?: number
) => { x: number; y: number }

export interface SoftballField {
  sw: SoftballWorld
  app: Scorer
  m: any
  web: boolean
  /** The game the screen has open. */
  game: GameKey
  /** Opens another of the world's games' Score screen. */
  openGame: (game: GameKey) => Promise<void>
  /** Taps the control the screen labels `label`, once it is enabled. */
  tap: (label: string) => Promise<void>
  /** Taps the last control whose label matches `pattern`. */
  tapMatching: (pattern: RegExp) => Promise<string>
  /** Waits until something on screen reads or is labelled `label`. */
  shown: (label: string | RegExp, timeout?: number) => Promise<void>
  /** Waits until nothing on screen reads or is labelled `label`. */
  gone: (label: string | RegExp, timeout?: number) => Promise<void>
  /** Whether something on screen reads or is labelled `label`, now. */
  showing: (label: string | RegExp) => Promise<boolean>
  /** The labels and texts on screen that match `pattern`, in screen order. */
  labels: (pattern: RegExp) => Promise<string[]>
  /**
   * The line the scoreboard reads now, in the words of the screen's spoken
   * summary. A browser gives that summary itself. An app leaves it out of the
   * hierarchy, so there the board the scorer sees is read off a screenshot;
   * undefined while no board is drawn whole.
   */
  scoreboard: () => Promise<string | undefined>
  /** Whether the scoreboard matches `pattern`, now. */
  boardShowing: (pattern: RegExp) => Promise<boolean>
  /** Waits until the scoreboard matches `pattern`. */
  boardShown: (pattern: RegExp, timeout?: number) => Promise<void>
  /**
   * The play the Undo strip names: its first line, `Alvarez walks`. A browser
   * has it as text; a phone reads the button as one label (`Undo Ball`), so
   * there the line is read off a screenshot.
   */
  undoLine: () => Promise<string>
  /** The bounds of what `label` names, now; undefined when it is not drawn. */
  bounds: (label: string | RegExp) => Promise<Node['bounds']>
  /** Whether the radio row `label` is checked; undefined where unreadable. */
  checked: (label: string) => Promise<boolean | undefined>
  /** Keeps the screen as `name` in the run directory. */
  frame: (name: string) => Promise<void>
  /** Projects field points through the screen's home view. */
  projector: () => Promise<{ rect: RunnerGeometry['rect']; project: Project }>
  /** The bases and fielders where they draw (`runners/runnerField.ts`). */
  field: () => Promise<RunnerGeometry>
  /** What `runners/runnerChainScenarios.ts`'s `dropRunner` reads of a field. */
  runnerField: () => ScoringField
  /** Holds Undo until the scoring history opens. */
  holdUndo: () => Promise<void>
}

/** The field's grass, a whole touch inside the field's own rectangle. */
const inside = (
  rect: RunnerGeometry['rect'],
  at: { x: number; y: number }
): { x: number; y: number } => ({
  x: Math.min(rect.x + rect.width - 4, Math.max(rect.x + 4, at.x)),
  y: Math.min(rect.y + rect.height - 4, Math.max(rect.y + 4, at.y))
})

/**
 * Signs `who` in on the run's surface and opens `game`'s Score screen, read
 * from the server: the field is up once the scoring menu is drawn.
 */
export async function openSoftballField(
  sw: SoftballWorld,
  who: Person,
  game: GameKey,
  size = PHONE_PORTRAIT
): Promise<SoftballField> {
  const { ctx } = sw
  const app = await openScorer(ctx, who, size)
  const { m, web } = app
  // The projector reads the field's three.js state. A Mason page finds it
  // when a read first asks for it (`scoringPage.ts`'s `findScene`), so a
  // mesh browser runs no script before the page; only a puppeteer page,
  // which reads no further than what the page keeps, takes the probe ahead
  // of the game's page.
  if (web != null && 'evaluateOnNewDocument' in web.page)
    await installSceneProbe(web.page)
  const labels: SoftballField['labels'] = async pattern => {
    if (web != null)
      return (await web.page.evaluate(
        `(() => {
          const re = new RegExp(${scriptLiteral(pattern.source)})
          return [...document.querySelectorAll('[aria-label], span, div, [role="heading"], h1, h2, h3, h4, h5, h6')]
            .filter(n => n.getClientRects().length > 0 &&
              getComputedStyle(n).visibility !== 'hidden')
            .map(n => n.getAttribute('aria-label') ??
              (n.childElementCount === 0 ? n.textContent : null))
            .filter(s => s != null && re.test(s))
        })()`
      )) as string[]
    const found = (await app.nodes())
      .flatMap(n => [n.accessibilityText, n.text, n.id])
      .filter((s): s is string => typeof s === 'string' && pattern.test(s))
    return [...new Set(found)]
  }
  const patternOf = (label: string | RegExp): RegExp =>
    typeof label === 'string' ? new RegExp('^' + literal(label) + '$') : label
  const showing: SoftballField['showing'] = async label =>
    (await labels(patternOf(label))).length > 0
  const shown: SoftballField['shown'] = async (label, timeout = 30000) => {
    await eventually(async () => {
      expect(await showing(label), `on screen: ${String(label)}`).equals(true)
    }, timeout)
  }
  const gone: SoftballField['gone'] = async (label, timeout = 15000) => {
    await eventually(async () => {
      expect(await showing(label), `off screen: ${String(label)}`).equals(false)
    }, timeout)
  }
  const bounds: SoftballField['bounds'] = async label => {
    const pattern = patternOf(label)
    if (web != null)
      return (await web.page.evaluate(
        `(() => {
          const re = new RegExp(${scriptLiteral(pattern.source)})
          const node = [...document.querySelectorAll('[aria-label], [data-testid]')]
            .filter(n => n.getClientRects().length > 0)
            .find(n => re.test(n.getAttribute('aria-label') ?? '') ||
              re.test(n.getAttribute('data-testid') ?? ''))
          if (node == null) return undefined
          const r = node.getBoundingClientRect()
          return { x: r.x, y: r.y, width: r.width, height: r.height }
        })()`
      )) as Node['bounds']
    return (await app.nodes()).find(
      n =>
        n.bounds != null &&
        [n.accessibilityText, n.text, n.id].some(
          s => typeof s === 'string' && pattern.test(s)
        )
    )?.bounds
  }
  const checked: SoftballField['checked'] = async label => {
    if (web != null)
      return (await web.page.evaluate(
        `(() => {
          const node = [...document.querySelectorAll('[role="radio"]')]
            .find(n => (n.getAttribute('aria-label') ?? n.textContent ?? '')
              .startsWith(${scriptLiteral(label)}))
          return node == null ? undefined : node.getAttribute('aria-checked') === 'true'
        })()`
      )) as boolean | undefined
    // Maestro's tree reports a radio's state where the platform gives it.
    const node: (Node & { checked?: boolean; selected?: boolean }) | undefined =
      (await app.nodes()).find(
        n =>
          (n.accessibilityText ?? n.text ?? '').startsWith(label) &&
          n.bounds != null
      )
    return node?.checked ?? node?.selected
  }
  const tapMatching: SoftballField['tapMatching'] = async pattern => {
    let label: string | undefined
    await eventually(async () => {
      label = (await labels(pattern)).at(-1)
      expect(label, `a control matching ${String(pattern)}`).not.equals(
        undefined
      )
    }, 30000)
    await app.tap(label!)
    return label!
  }
  const frame: SoftballField['frame'] = async name => {
    // A web page whose field or toast keeps moving never settles: the frame
    // is taken anyway, as the checkpoint before it has already passed.
    await m.waitForAnimationToEnd({ timeout: 3000 }).catch(() => undefined)
    await m.takeScreenshot({ path: ctx.artifact(name) })
  }
  const projector: SoftballField['projector'] = async () => {
    if (web != null) {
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
      const { Matrix4 } = await import('three')
      const matrix = new Matrix4()
        .fromArray(camera.projection)
        .multiply(new Matrix4().fromArray(camera.inverse))
      const rect = camera.rect
      return {
        rect,
        project: (x, z, y = 0) => {
          const v = new Vector3(x, y, z).applyMatrix4(matrix)
          return {
            x: rect.x + ((1 + v.x) * rect.width) / 2,
            y: rect.y + ((1 - v.y) * rect.height) / 2
          }
        }
      }
    }
    // The app's scene has no page to read: its camera is rebuilt from the
    // field, header and notice strip measured on this phone, as
    // `nativeRunnerGeometry` rebuilds it.
    const nodes = await app.nodes()
    const menuPx = nodes.find(n =>
      [n.text, n.accessibilityText, n.id].includes('Open scoring menu')
    )?.bounds
    if (menuPx == null) throw new Error('No scoring menu bounds')
    // The hierarchy is in points on iOS and in pixels on Android, which
    // reports no density; the scene is laid out in points, so its frame is
    // rebuilt in points and each projected point turned back to pixels.
    const scale = unitsPerPoint(ctx.surface, menuPx.width)
    const inPoints = (r: RunnerGeometry['rect']): RunnerGeometry['rect'] => ({
      x: r.x / scale,
      y: r.y / scale,
      width: r.width / scale,
      height: r.height / scale
    })
    const named = (id: string): RunnerGeometry['rect'] => {
      const rect = nodes.find(n => n.id?.split('/').pop() === id)?.bounds
      if (rect == null || rect.width <= 0 || rect.height <= 0)
        throw new Error(`No bounds for ${id}`)
      return inPoints(rect)
    }
    const screen = named('baseball-screen')
    const rect = named('scoring-field-holder')
    const strip = named('scoring-notice-strip')
    const menu = inPoints(menuPx)
    const frameOf = scoringFrame({
      width: screen.width,
      height: screen.height,
      platform: ctx.surface === 'ios-app' ? 'ios' : 'android',
      insets: {
        top: Math.max(FIELD_EDGE_GAP, menu.y - rect.y),
        bottom: Math.max(0, strip.height - NOTICE_TEXT_AREA),
        left: 0,
        right: 0
      }
    })
    const camera = new PerspectiveCamera()
    applyFieldCamera(camera, {
      view: 'home',
      width: rect.width,
      height: rect.height,
      zoom: SCORING_CAMERA.zoom,
      tilt: SCORING_CAMERA.cameraTilt,
      heightOffset: SCORING_CAMERA.cameraHeight,
      bottomExtension: SCORING_BOTTOM_EXTENSION,
      frame: frameOf.camera
    })
    return {
      rect: scaled(rect, scale),
      project: (x, z, y = 0) => {
        const v = new Vector3(x, y, z).project(camera)
        return {
          x: (rect.x + ((v.x + 1) * rect.width) / 2) * scale,
          y: (rect.y + ((1 - v.y) * rect.height) / 2) * scale
        }
      }
    }
  }
  const field: SoftballField['field'] = async () => {
    const { rect, project } = await projector()
    const players = createPlayers(10)
    return {
      rect,
      base: (index, y = 3) => project(BASES[index].x, BASES[index].z, y),
      fielder: (position, y = 5) => {
        const player = players.find(p => p.id === position)
        if (player == null) throw new Error(`Unknown fielder ${position}`)
        return project(player.position.x, player.position.z, y)
      }
    }
  }
  const scoreboard: SoftballField['scoreboard'] = async () => {
    if (web != null) return (await labels(SUMMARY))[0]
    const { project } = await projector()
    const picture = PNG.sync.read(Buffer.from(await m.screenshot()))
    // The hierarchy is in points on iOS, the screenshot in pixels on both.
    const screen = (await app.nodes()).find(
      n => n.id?.split('/').pop() === 'baseball-screen'
    )?.bounds
    if (screen == null) return undefined
    const read = readScoreboard(
      picture,
      boardOnScreen(project, picture.width / screen.width)
    )
    return read == null ? undefined : boardLine(read)
  }
  const undoLine: SoftballField['undoLine'] = async () => {
    if (web != null)
      return (await web.page.evaluate(
        `[...document.querySelectorAll('[aria-label^="Undo "] [data-testid="scoring-control-label"]')].at(-1)?.textContent ?? ''`
      )) as string
    const nodes = await app.nodes()
    const strip = nodes.find(n =>
      [n.accessibilityText, n.text].some(s => s?.startsWith('Undo ') === true)
    )?.bounds
    const screen = nodes.find(
      n => n.id?.split('/').pop() === 'baseball-screen'
    )?.bounds
    if (strip == null || screen == null) return ''
    const png = Buffer.from(await m.screenshot())
    const file = ctx.artifact('undo-strip.png')
    writeFileSync(file, png)
    const scale = PNG.sync.read(png).width / screen.width
    // Right of the Undo mark, and the first of the strip's two lines.
    return ocrBox(
      file,
      {
        x: (strip.x + strip.width * 0.2) * scale,
        y: (strip.y + strip.height * 0.18) * scale,
        w: strip.width * 0.78 * scale,
        h: strip.height * 0.38 * scale
      },
      ctx.artifact('undo-line.png'),
      makeRunTool()
    )
  }
  // The board writes in capitals alone.
  const boardShowing: SoftballField['boardShowing'] = async pattern => {
    const line = await scoreboard()
    return (
      line != null &&
      (web != null ? pattern : new RegExp(pattern.source, 'i')).test(line)
    )
  }
  const boardShown: SoftballField['boardShown'] = async (
    pattern,
    timeout = 30000
  ) => {
    await eventually(async () => {
      const line = await scoreboard()
      const re = web != null ? pattern : new RegExp(pattern.source, 'i')
      expect(line ?? 'no scoreboard', 'the scoreboard').match(re)
    }, timeout)
  }
  const holdUndo: SoftballField['holdUndo'] = async () => {
    if (web != null) {
      await m.longPressOn({ css: '[aria-label^="Undo "]', duration: 1100 })
      await shown('Dismiss scoring history')
      return
    }
    // A hold that lands while the Undo strip still moves is read as a tap:
    // the strip at rest is held again, up to three times.
    for (let attempt = 0; attempt < 3; attempt++) {
      await m.waitForAnimationToEnd({ timeout: 3000 })
      if (attempt === 0) {
        // Maestro's own hold on the strip, found by its label.
        await m.longPressOn({ text: 'Undo .*' })
      } else {
        const undo = (await app.nodes()).find(
          n =>
            (n.accessibilityText ?? n.text ?? '').startsWith('Undo ') &&
            n.bounds != null
        )?.bounds
        if (undo == null) throw new Error('No Undo to hold')
        await m.tapOnPoint({
          x: Math.round(undo.x + undo.width / 4),
          y: Math.round(undo.y + undo.height / 2),
          longPress: true,
          duration: 1200
        })
      }
      await m.waitForAnimationToEnd({ timeout: 3000 })
      if (await showing('Dismiss scoring history')) return
      if (await showing(/^Tap event to assign a tag/)) return
    }
    await shown('Dismiss scoring history')
  }
  const result: SoftballField = {
    sw,
    app,
    m,
    web: web != null,
    game,
    openGame: async next => {
      result.game = next
      await app.open(`games/${sw.ids[next]}/score`)
      await shown('Open scoring menu', 90000)
    },
    tap:
      web == null
        ? app.tap
        : async label => {
            // A control named by its label, else by its test id; else the
            // text it draws, which maestro-d's own match finds.
            const byId = `[data-testid=${scriptLiteral(label)}]`
            const css = (await web.page.evaluate(
              `(() => document.querySelector(${scriptLiteral(enabled(label))}) != null ? 'label'
                : document.querySelector(${scriptLiteral(byId)}) != null ? 'id' : 'text')()`
            )) as 'label' | 'id' | 'text'
            if (css === 'text') await app.tap(label)
            else
              await pressControl(
                m,
                web.page,
                css === 'label' ? enabled(label) : byId,
                label
              )
          },
    tapMatching,
    shown,
    gone,
    showing,
    labels,
    scoreboard,
    boardShowing,
    boardShown,
    undoLine,
    bounds,
    checked,
    frame,
    projector,
    field,
    runnerField: () => {
      // `dropRunner` places its Safe and Out targets in points
      // (`runnerTargets`), so on Android it is handed the field in points
      // and its drag is turned back into the hierarchy's pixels.
      if (web != null || ctx.surface === 'ios-app') {
        const runner: Pick<ScoringField, 'm' | 'field' | 'web' | 'app'> = {
          m,
          field,
          web: web != null,
          app
        }
        return runner as ScoringField
      }
      let scale = 1
      const pointField: SoftballField['field'] = async () => {
        const shape = await field()
        const menu = (await app.nodes()).find(n =>
          [n.text, n.accessibilityText, n.id].includes('Open scoring menu')
        )?.bounds
        if (menu == null) throw new Error('No scoring menu bounds')
        scale = unitsPerPoint(ctx.surface, menu.width)
        const down = (p: {
          x: number
          y: number
        }): { x: number; y: number } => ({
          x: p.x / scale,
          y: p.y / scale
        })
        return {
          rect: scaled(shape.rect, 1 / scale),
          base: (index, y) => down(shape.base(index, y)),
          fielder: (position, y) => down(shape.fielder(position, y))
        }
      }
      const up = (at: string): string =>
        at
          .split(',')
          .map(n => String(Math.round(Number(n) * scale)))
          .join(',')
      const pixels = new Proxy(m, {
        get: (target, key, receiver) =>
          key === 'dragPath'
            ? async (options: DragPath) =>
                await target.dragPath({
                  ...options,
                  points: options.points.map(up)
                })
            : Reflect.get(target, key, receiver)
      })
      const runner: Pick<ScoringField, 'm' | 'field' | 'web' | 'app'> = {
        m: pixels,
        field: pointField,
        web: false,
        app
      }
      return runner as ScoringField
    },
    holdUndo
  }
  await result.openGame(game)
  return result
}

/**
 * Hits a home run and drops its landing over the centre-field fence, the
 * ball dragged from where a right-handed batter's hit starts
 * (`port/offline.ts`'s `homeRun`). Leaves the screen on what the drop opens
 * next, the trajectory.
 */
export async function dropHomeRun(f: SoftballField): Promise<void> {
  await f.shown('Swing in Play')
  await f.tap('Swing in Play')
  await f.tap('Home Run')
  await f.shown(/^Drag where the ball was hit/)
  const { rect, project } = await f.projector()
  const origin = inside(rect, project(-32, -25))
  const start = initialHitTarget('R')
  const initial = project(start.x, start.z, 0.7)
  const target = project(0, -133, 8)
  const to = inside(rect, {
    x: origin.x + target.x - initial.x,
    y: origin.y + target.y - initial.y
  })
  const at = (p: { x: number; y: number }): string =>
    `${Math.round(p.x)},${Math.round(p.y)}`
  if (f.web) {
    await f.m.pointerDown({ x: Math.round(origin.x), y: Math.round(origin.y) })
    try {
      await f.m.pointerMove({
        x: Math.round(to.x),
        y: Math.round(to.y),
        steps: 10
      })
    } finally {
      await f.m.pointerUp({})
    }
  } else {
    await f.m.dragPath({
      points: [at(origin), at(to)],
      holdDuration: 100,
      duration: 1500
    })
  }
}

/** The trajectory, once the screen asks for it: a tap on the field's centre. */
export async function settleTrajectory(f: SoftballField): Promise<void> {
  const { rect } = await f.projector()
  await f.m.tapOnPoint({
    x: Math.round(rect.x + rect.width / 2),
    y: Math.round(rect.y + rect.height / 2)
  })
}

/** Hits a home run over the fence, settling its trajectory, until `done`. */
export async function homeRun(
  f: SoftballField,
  done: () => Promise<boolean>
): Promise<void> {
  await dropHomeRun(f)
  await eventually(async () => {
    if (await done()) return
    if (await f.showing(/^Drag up and down for ball trajectory/))
      await settleTrajectory(f)
    expect(await done(), 'the home run went on').equals(true)
  }, 30000)
}

/** Taps whoever plays `position` where he stands. */
export async function tapFielder(
  f: SoftballField,
  position: string
): Promise<void> {
  const at = (await f.field()).fielder(position, 5)
  await f.m.tapOnPoint({ x: Math.round(at.x), y: Math.round(at.y) })
}

/**
 * A single to shallow left: Swing in Play, Single, the left fielder tapped
 * where the ball was fielded, then the trajectory, until `done`.
 */
export async function single(
  f: SoftballField,
  done: () => Promise<boolean>
): Promise<void> {
  await f.tap('Swing in Play')
  await f.tap('Single')
  await f.shown(/^Tap or drag a player to where the ball was fielded/)
  await tapFielder(f, 'LF')
  await eventually(async () => {
    if (await f.showing(/^Drag up and down for ball trajectory/))
      await settleTrajectory(f)
    if (await f.showing('Finish at-bat')) await f.tap('Finish at-bat')
    expect(await done(), 'the single went on').equals(true)
  }, 45000)
  // The single stays open to runner drags for its correction window: a drag
  // made then is part of the hit (no reason sheet), so the window is let
  // close, or closed by its Done, first.
  const correction = /^Drag any other runners/
  try {
    await f.gone(correction, 20000)
  } catch {
    await f.tap('Done')
    await f.gone(correction)
  }
}

/**
 * Boxes that draw nothing, around a line of the Undo strip and around the
 * More menu's rows: only a box of that name with no words in it is passed
 * over, and the words and rows in it are judged.
 */
const EMPTY_BOXES: Accepted[] = [
  { name: 'More scoring actions' },
  { name: 'scoring-control-label-viewport' },
  { name: 'scoring-control-label-motion' },
  { name: 'scoring-undo-description-viewport' },
  { name: 'scoring-undo-description-motion' }
]

/**
 * Makes a change with every animation frame sampled, in a browser: it is
 * drawn on its way and nothing jumps (`core/motion`). Elsewhere it is only
 * made. `of` names what the change is about, where the field moves with it:
 * a pitch sends its players about. `renamed` are the names of a control whose
 * accessible name alone gives way to another: its words are judged.
 */
export async function moves(
  f: SoftballField,
  label: string,
  act: () => Promise<unknown>,
  { of, renamed = [] }: { of?: RegExp; renamed?: string[] } = {}
): Promise<void> {
  if (!f.web) {
    await act()
    return
  }
  const report = await checkMotion(motionPage(f.m), label, act, {
    dir: f.sw.ctx.artifact('motion'),
    strip: false,
    ignore: [
      ...UNSEEN_BOXES,
      ...EMPTY_BOXES,
      ...renamed.map(name => ({ name }))
    ]
  })
  expect(report.changed, `${label}: the change was sampled`).equals(true)
  expect(
    report.flags
      .filter(flag => of == null || flag.elements.some(name => of.test(name)))
      .map(flag => `${flag.kind}: ${flag.detail}`),
    `${label}: ${report.report}`
  ).deep.equals([])
}

/** Films `action` as the run's `<name>.mp4`, one a surface. */
export async function filmed(
  ctx: HarnessContext,
  f: SoftballField,
  name: string,
  action: () => Promise<void>
): Promise<void> {
  await recordScreen(
    f.m,
    ctx.runDir,
    frameName(ctx, `${name}.mp4`).replace(/\.mp4$/, ''),
    action
  )
}

/**
 * Leaves the scoring screen and comes back to it with no page load, which a
 * tab that reaches no server cannot make. A game opened by its address exits
 * to its own page, whose Score leads to the Score screen.
 */
export async function reenterGame(f: SoftballField): Promise<void> {
  await f.app.menu('Exit Current Game')
  await f.shown('Score', 30000)
  await f.tap('Score')
  await f.shown('Full game scoring', 30000)
  await f.tap('Full game scoring')
}

/** What a game that leaves its home run limit to game start says until answered. */
export const CHOICES_MESSAGE = 'Select game rule choices'

/** Answers the question with the row that starts with `row`. */
export async function answerChoices(
  f: SoftballField,
  row: RegExp
): Promise<void> {
  await f.shown(CHOICES_MESSAGE, 45000)
  await f.tap('Select')
  await f.tapMatching(row)
  await f.tap('Start with these rules')
  await f.gone('Start with these rules')
  await f.gone(CHOICES_MESSAGE)
}

/**
 * A rule notice, by its words: a phone reads the strip as one button, whose
 * name says that a tap dismisses it.
 */
export const noticeOf = (words: string): RegExp =>
  new RegExp(`^${literal(words)}( Dismiss)?$`)

/** The open at-bat's count and runners, as the scorekeeper's book holds them. */
export interface Board {
  balls: number
  strikes: number
  outs: number
  courtesyFoulsUsed: number | undefined
  half: 'Top' | 'Bottom'
  inning: number
  first: boolean
  runs: { away: number; home: number }
}

/** `game`'s board as stored, folded under its own rules. */
export async function board(sw: SoftballWorld, game: GameKey): Promise<Board> {
  const line = (await sw.state(game)).liveData.linescore
  return {
    balls: line.balls,
    strikes: line.strikes,
    outs: line.outs,
    courtesyFoulsUsed: line.courtesyFoulsUsed,
    half: line.inningState,
    inning: line.currentInning,
    first: line.offense.first != null,
    runs: { away: line.teams.away.runs, home: line.teams.home.runs }
  }
}

/** A walk under iPride: the count starts at one ball, so three more. */
export const WALK: ScoringAction[] = [
  { type: 'pitch', call: 'B' },
  { type: 'pitch', call: 'B' },
  { type: 'pitch', call: 'B' }
]

/** A frame's file: the pair's own name on android-app, the surface's elsewhere. */
export function frameName(ctx: HarnessContext, name: string): string {
  return ctx.surface === 'android-app' ? name : `${ctx.surface}-${name}`
}

/** Taps `label` while `until` says the screen has not moved on, up to `tries`. */
export async function tapUntilShown(
  f: SoftballField,
  label: string,
  next: string | RegExp,
  tries = 3
): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    await f.tap(label)
    try {
      await f.shown(next, 10000)
      return
    } catch (error) {
      if (attempt >= tries) throw error
    }
  }
}

/** What `dropRunner` hands `dragPath`: points as "x,y" strings. */
interface DragPath {
  points: string[]
  holdDuration?: number
  duration?: number
}

/** The screen's spoken summary, which starts with both teams' runs. */
const SUMMARY = / \d+ · .* \d+ · (?:Top|Bottom) .* · Pitcher /

/** The scoring menu button's side, in points (`BaseballScreen.tsx`). */
const MENU_BUTTON_POINTS = 48

/**
 * Hierarchy units per point: 1 on iOS, and on Android (whose hierarchy is
 * in pixels, with no density reported) the menu button's measured width
 * over its 48 points.
 */
function unitsPerPoint(surface: string, menuWidth: number): number {
  if (surface === 'ios-app' || menuWidth <= 0) return 1
  return menuWidth / MENU_BUTTON_POINTS
}

function scaled(r: RunnerGeometry['rect'], by: number): RunnerGeometry['rect'] {
  return {
    x: r.x * by,
    y: r.y * by,
    width: r.width * by,
    height: r.height * by
  }
}

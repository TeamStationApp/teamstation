import { randomUUID } from 'node:crypto'
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { expect } from 'chai'
import {
  type CompiledQuery,
  type DatabaseConnection,
  type Driver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  type QueryResult
} from 'kysely'
import { PNG } from 'pngjs'

import { TeamStationClient } from '../../../../src/common/api'
import { BASEBALL_GAME_RULES } from '../../../../src/common/gameRules/forGame'
import type { ScoringAction } from '../../../../src/common/scoring/actions'
import { newSetup } from '../../../../src/common/scoring/lineup'
import {
  type EventStore,
  ScoringSession
} from '../../../../src/common/scoring/session'
import type { GameSponsors } from '../../../../src/common/sponsors/types'
import type { Database } from '../../../../src/server/db/database'
import type { FixtureAccount, FixtureManifest } from '../../../core/fixtures'
import { masonCommand, masonGap } from '../../../core/masonGap'
import { eventually } from '../../../core/readback'
import { BlockedError } from '../../../core/result'
import type {
  HarnessContext,
  StackControl,
  WebSession
} from '../../../core/spec'
import { directorUpload } from '../../../rigs/media/directorUpload'
import { type LiveCamera, liveCamera } from '../../../rigs/media/liveCamera'
import { apiToken } from '../../../rigs/media/recordingSeek'
import {
  stackApi,
  stackControl,
  type StackMedia,
  stackMedia
} from '../../../rigs/media/stackSpace'

/**
 * What the sponsor scenarios share (#220), on the run's stack alone: the
 * `sponsors` world and its clients, the stack's database read and written
 * through its `sql` control route, media made on the stack (a reel through
 * its `take` action, a recording through `programme` and then uploaded as
 * the apps upload one), live cameras published into the stack's own ingest
 * by its broadcaster, a scorer posting through the API as the scoring screen
 * does, and the page readers the reel scenarios measure the players with.
 */

export const REEL_MS = 12_000
export const DESKTOP = { width: 1280, height: 800 }

/** The four cameras of a live game, by label, in the order their videos list. */
export const SPONSOR_LABELS = ['SynthA', 'SynthB', 'SynthC', 'SynthD'] as const

export interface Sponsored {
  ctx: HarnessContext
  world: FixtureManifest
  /** The stack's API, `${origin}/api/v1`. */
  api: string
  league: string
  gameId: string
  /** The league's admin (who films and scores), and the player who watches. */
  admin: TeamStationClient
  player: TeamStationClient
  control: StackControl
  media: StackMedia
}

/** Rows of one statement on the stack's own database, through its `sql` route. */
export async function rows(
  setup: Pick<Sponsored, 'control'>,
  text: string,
  values: unknown[] = []
): Promise<Array<Record<string, unknown>>> {
  return (await setup.control.sql(text, values)).rows
}

/** A client signed in as `account` on the stack's API. */
export async function clientOf(
  api: string,
  account: FixtureAccount
): Promise<TeamStationClient> {
  return new TeamStationClient({
    baseUrl: api,
    token: await apiToken(api, account)
  })
}

/**
 * The `sponsors` world on this run's stack: its Yankees @ Red Sox for the
 * American League, the AL admin and the Yankees player signed in.
 */
export async function sponsorWorld(ctx: HarnessContext): Promise<Sponsored> {
  const control = stackControl(ctx)
  const api = stackApi(ctx)
  const world = await ctx.fixture('sponsors')
  return {
    ctx,
    world,
    api,
    league: world.ids.americanLeague,
    gameId: world.ids.yankeesAtRedSox,
    admin: await clientOf(api, world.accounts.alAdmin),
    player: await clientOf(api, world.accounts.yankeesPlayer),
    control,
    media: stackMedia(control)
  }
}

/**
 * A logo with a transparent ground, so the video shows round its letters:
 * 480 × 120, the 480 × 270 box's width, a yellow frame eight pixels wide
 * twelve in from its edge and a red bar across its middle.
 */
export function logoPng(): Uint8Array {
  const png = new PNG({ width: 480, height: 120 })
  const paint = (
    x: number,
    y: number,
    w: number,
    h: number,
    rgb: [number, number, number]
  ): void => {
    for (let row = y; row < y + h; row++)
      for (let col = x; col < x + w; col++) {
        const at = (row * png.width + col) * 4
        png.data[at] = rgb[0]
        png.data[at + 1] = rgb[1]
        png.data[at + 2] = rgb[2]
        png.data[at + 3] = 255
      }
  }
  png.data.fill(0)
  const yellow: [number, number, number] = [255, 255, 0]
  paint(12, 12, 456, 8, yellow)
  paint(12, 100, 456, 8, yellow)
  paint(12, 12, 8, 96, yellow)
  paint(460, 12, 8, 96, yellow)
  paint(40, 40, 400, 40, [255, 0, 0])
  return new Uint8Array(PNG.sync.write(png))
}

/**
 * The league's admin accepts a 480 × 120 logo of 50 games through the API,
 * on a transparent ground. Answers its id. Accepted before the game is
 * recorded, so the game is given it.
 */
export async function acceptLogo(setup: Sponsored): Promise<string> {
  const bytes = logoPng()
  writeFileSync(setup.ctx.artifact('logo.png'), bytes)
  const media = await setup.admin.uploadSponsorMedia(
    setup.league,
    'logo',
    'image/png',
    bytes
  )
  const state = await setup.admin.addSponsorLogo(setup.league, {
    mediaId: media.mediaId,
    name: 'Harbor Bank',
    allocation: 50
  })
  const logo = state.logos.find(one => one.name === 'Harbor Bank')
  expect(logo, 'the accepted logo').not.equals(undefined)
  return logo!.id
}

/** A file the stack made and serves on its pages stand-in, fetched here. */
async function fromPages(ctx: HarnessContext, path: string): Promise<Buffer> {
  const pagesOrigin = ctx.stack.pagesOrigin
  if (pagesOrigin == null) {
    throw new BlockedError(
      'this stack has no pages stand-in to serve the media it makes'
    )
  }
  const response = await fetch(`${pagesOrigin.replace(/\/+$/, '')}${path}`)
  expect(response.status, `the stack serves ${path}`).equals(200)
  return Buffer.from(await response.arrayBuffer())
}

/**
 * The league's admin accepts a 12-second reel of 100 broadcasts through
 * the API: the stack's H.264 take of the moving pattern (320 × 180, 16:9,
 * no sound), made on the stack. Answers its id.
 */
export async function acceptReel(setup: Sponsored): Promise<string> {
  const made = await setup.media.take({
    seconds: REEL_MS / 1000,
    path: `/sponsor-reel-${randomUUID()}/reel.mp4`
  })
  const bytes = await fromPages(setup.ctx, made.path)
  expect(bytes.byteLength, 'the whole reel').equals(made.bytes)
  writeFileSync(setup.ctx.artifact('reel.mp4'), bytes)
  const media = await setup.admin.uploadSponsorMedia(
    setup.league,
    'reel',
    'video/mp4',
    new Uint8Array(bytes)
  )
  const state = await setup.admin.addSponsorReel(setup.league, {
    mediaId: media.mediaId,
    name: 'Harbor Bank 12s',
    allocation: 100
  })
  const reel = state.reels.find(one => one.name === 'Harbor Bank 12s')
  expect(reel, 'the accepted reel').not.equals(undefined)
  return reel!.id
}

/** One angle of an uploaded recording. */
export interface RecordedAngle {
  title: string
  durationSec: number
}

/**
 * An uploaded recording of `gameId`: each angle a test programme (HEVC with
 * sound) made on the stack, then sent to `/director/uploads` by the league's
 * admin as the apps send one, recorded from `startAt`, and taken in by the
 * stack's `ingestVideoFile`. Answers each angle's video id by title.
 */
export async function recordGame(
  setup: Sponsored,
  options: {
    gameId: string
    startAt: Date
    dir: string
    angles: readonly RecordedAngle[]
  }
): Promise<Record<string, string>> {
  const runDir = join(setup.ctx.runDir, options.dir)
  mkdirSync(runDir, { recursive: true })
  const videos: Record<string, string> = {}
  for (const angle of options.angles) {
    const made = await setup.media.programme({
      seconds: angle.durationSec,
      path: `/sponsor-recording-${randomUUID()}/programme.mp4`
    })
    const bytes = await fromPages(setup.ctx, made.path)
    expect(bytes.byteLength, `the whole ${angle.title}`).equals(made.bytes)
    const file = join(
      runDir,
      `${angle.title.replace(/\W+/g, '-').toLowerCase()}.mp4`
    )
    writeFileSync(file, bytes)
    const sent = await directorUpload({
      api: setup.api,
      token: setup.admin.token!,
      gameId: options.gameId,
      file,
      title: angle.title,
      startAt: options.startAt
    })
    videos[angle.title] = sent.videoId
  }
  return videos
}

/** A live game: its cameras, each published by one of the stack's broadcasts. */
export interface LiveGame {
  gameId: string
  cameras: LiveCamera[]
  broadcasts: string[]
  /** The cameras' live videos, by label. */
  videos: string[]
  /** When the last camera's picture began, wall ms. */
  t0: number
}

/** The game's live videos once its cameras publish, in label order. */
export async function liveVideos(
  setup: Sponsored,
  gameId: string,
  count: number,
  withinMs: number
): Promise<string[]> {
  let ids: string[] = []
  await eventually(async () => {
    ids = (
      await rows(
        setup,
        "select id from videos where game_id = $1 and status = 'live' and hidden = false order by title",
        [gameId]
      )
    ).map(row => String(row.id))
    expect(ids.length, `${count} live cameras`).equals(count)
  }, withinMs)
  return ids
}

/**
 * Four cameras for `gameId`, made through the API by the league's admin,
 * each published for `seconds` into the stack's own ingest by its
 * broadcaster, with sound, all four beginning at one T0 (as four cameras
 * at a game do), through the stack's broadcast group. `beforeT0` runs once
 * the group has planned its start. Answers once the four videos are live:
 * `beganPublishing` has made them live and given the game its logo.
 */
export async function publishGame(
  setup: Sponsored,
  options: {
    gameId: string
    seconds: number
    beforeT0?: (t0: number) => Promise<void>
  }
): Promise<LiveGame> {
  const live: LiveGame = {
    gameId: options.gameId,
    cameras: [],
    broadcasts: [],
    videos: [],
    t0: 0
  }
  try {
    for (const label of SPONSOR_LABELS)
      live.cameras.push(
        await liveCamera(setup.api, setup.admin.token!, options.gameId, label)
      )
    const group = await setup.media.broadcastGroup(
      live.cameras.map(camera => ({
        url: camera.url,
        duration: options.seconds,
        sound: true
      }))
    )
    live.broadcasts.push(...group.broadcasts.map(cast => cast.id))
    expect(
      group.broadcasts.map(cast => cast.t0),
      'the four cameras begin together'
    ).deep.equals(group.broadcasts.map(() => group.t0))
    live.t0 = group.t0
    await options.beforeT0?.(live.t0)
    live.videos = await liveVideos(
      setup,
      options.gameId,
      SPONSOR_LABELS.length,
      Math.max(0, live.t0 - Date.now()) + 180_000
    )
  } catch (error) {
    await endLive(setup, live).catch(() => undefined)
    throw error
  }
  return live
}

/**
 * Publishes the game's four cameras, its official start moved to `inMs`
 * after their pictures begin (the schedule API moves only games another
 * system scheduled).
 */
export async function goLive(
  setup: Sponsored,
  inMs: number,
  seconds: number
): Promise<LiveGame & { startAt: Date }> {
  let startAt = new Date()
  const live = await publishGame(setup, {
    gameId: setup.gameId,
    seconds,
    beforeT0: async t0 => {
      startAt = new Date(t0 + inMs)
      await setup.control.sql('update games set start_at = $1 where id = $2', [
        startAt.toISOString(),
        setup.gameId
      ])
    }
  })
  return { ...live, startAt }
}

/**
 * Stops the broadcasts and ends each stream, so its recording is finished
 * and ready: stopping the publishers alone leaves the videos live for
 * minutes.
 */
export async function endLive(setup: Sponsored, live: LiveGame): Promise<void> {
  for (const id of live.broadcasts)
    await setup.media.broadcastStop(id).catch(() => undefined)
  const streams = await setup.admin.liveStreams(live.gameId)
  for (const stream of [...streams.mine, ...streams.others])
    await setup.admin
      .endLiveStream(live.gameId, stream.id)
      .catch(() => undefined)
  await eventually(async () => {
    const left = await rows(
      setup,
      "select id from videos where game_id = $1 and status in ('live', 'processing') and hidden = false",
      [live.gameId]
    )
    expect(left, 'every recording finished').length(0)
  }, 300_000)
}

/** A team's first nine players with their scoring ids, as a lineup takes them. */
async function rosterOf(
  setup: Sponsored,
  teamId: string,
  label: string
): Promise<
  Array<{ userId: string; gumboId: number; shortName: string; jersey: string }>
> {
  const found = await rows(
    setup,
    `select memberships.user_id as "userId", gumbo_ids.gumbo_id as "gumboId"
       from memberships
       join gumbo_ids on gumbo_ids.user_id = memberships.user_id
      where memberships.team_id = $1 and memberships.is_player = true
      order by memberships.user_id
      limit 9`,
    [teamId]
  )
  expect(found, `nine ${label} players`).length(9)
  return found.map((row, i) => ({
    userId: String(row.userId),
    gumboId: Number(row.gumboId),
    shortName: `${label} ${i + 1}`,
    jersey: String(i + 1)
  }))
}

/** The scorer: the AL admin's scoring session on the game, posting as the app does. */
export interface Scorer {
  /** Three strikeouts: the half ends. Answers when its last post was answered. */
  endHalf: () => Promise<number>
  /** Takes the last batter back whole: a remove post. */
  undoBatter: () => Promise<number>
}

export async function scorer(setup: Sponsored): Promise<Scorer> {
  const { admin, gameId, world } = setup
  const game = await admin.game(gameId)
  const teams = {
    away: { id: world.ids.yankees, name: game.awayTeamName ?? 'Yankees' },
    home: { id: world.ids.redSox, name: game.homeTeamName ?? 'Red Sox' }
  }
  const lineup = newSetup(teams, {
    away: await rosterOf(setup, world.ids.yankees, 'Yankees'),
    home: await rosterOf(setup, world.ids.redSox, 'Red Sox')
  })
  const store: EventStore = {
    load: async id => await admin.gameEvents(id),
    save: async (id, change, handoff) =>
      await admin.saveGameEvents(id, change, handoff)
  }
  const session = await ScoringSession.open(
    store,
    gameId,
    { gamePk: gameId, teams, setup: lineup, rules: BASEBALL_GAME_RULES },
    { setTimer: () => null, clearTimer: () => undefined }
  )
  const strike: ScoringAction = { type: 'pitch', call: 'C' }
  const close: ScoringAction = { type: 'gameFlow', kind: 'closePlay' }
  const apply = async (action: ScoringAction): Promise<void> => {
    const applied = session.apply(action)
    // A close the session made itself already is no problem.
    if (applied.problems.length > 0 && action !== close)
      throw new Error(applied.problems[0].message)
    await session.flush()
    if (session.problem != null) throw new Error(String(session.problem))
  }
  return {
    endHalf: async () => {
      for (let batter = 0; batter < 3; batter++)
        for (const action of [strike, strike, strike, close])
          await apply(action)
      return Date.now()
    },
    undoBatter: async () => {
      for (let undone = 0; undone < 4; undone++) session.undo()
      await session.flush()
      if (session.problem != null) throw new Error(String(session.problem))
      return Date.now()
    }
  }
}

/** The game's reels as its player reads them, once there are `count`. */
export async function reelsRead(
  setup: Sponsored,
  count: number,
  withinMs = 60_000
): Promise<GameSponsors> {
  let answer: GameSponsors | undefined
  await eventually(async () => {
    answer = await setup.player.gameSponsors(setup.gameId)
    expect(answer.reels.length, `${count} reels placed`).at.least(count)
  }, withinMs)
  return answer!
}

/** Rows as a plain table, for a log a person reads. */
export function table(found: Array<Record<string, unknown>>): string {
  if (found.length === 0) return '(0 rows)\n'
  const keys = Object.keys(found[0])
  const cell = (value: unknown): string =>
    value == null
      ? ''
      : typeof value === 'string'
        ? value
        : JSON.stringify(value)
  const lines = [
    keys.join(' | '),
    ...found.map(row => keys.map(key => cell(row[key])).join(' | ')),
    `(${found.length} row${found.length === 1 ? '' : 's'})`
  ]
  return `${lines.join('\n')}\n`
}

/**
 * Each statement read on the stack's database through its `sql` route,
 * appended to `file` under `step` with its parameters and its rows.
 */
export async function readInto(
  setup: Sponsored,
  file: string,
  step: string,
  queries: Array<{ text: string; values: unknown[] }>
): Promise<void> {
  let text = `\n## ${step} (${new Date().toISOString()})\n`
  for (const query of queries) {
    const found = await rows(setup, query.text, query.values)
    text += `$ sql ${query.text}   -- ${JSON.stringify(query.values)}\n${table(found)}`
  }
  appendFileSync(file, text)
}

/** The game's placements and half-inning ends, and the league's reels, for the log. */
export async function readSlots(setup: Sponsored, step: string): Promise<void> {
  await readInto(setup, setup.ctx.artifact('reel-slots.log'), step, [
    {
      text: 'select league_id, reel_id, slot, inning, half, starts_at, duration_ms, placed_at from game_reel_placements where game_id = $1 order by starts_at, league_id',
      values: [setup.gameId]
    },
    {
      text: 'select inning, half, at_bat_index, state, fade_at, created_at from game_half_ends where game_id = $1 order by inning, half desc',
      values: [setup.gameId]
    },
    {
      text: 'select id, name, allocation, used from sponsor_reels where league_id = $1 order by position',
      values: [setup.league]
    }
  ])
}

/**
 * The stack's database as a Kysely the server's own functions take, every
 * statement sent through the stack's `sql` route. The route runs each on
 * its own, so a transaction's begin and commit are nothing here and its
 * statements commit one by one: enough for a scenario's own setup, which no
 * one else writes at the same moment.
 */
export function stackKysely(
  control: Pick<StackControl, 'sql'>
): Kysely<Database> {
  const connection: DatabaseConnection = {
    executeQuery: async <R>(query: CompiledQuery): Promise<QueryResult<R>> => {
      const answer = await control.sql(query.sql, [...query.parameters])
      return {
        rows: answer.rows as R[],
        numAffectedRows: BigInt(answer.rowCount)
      }
    },
    streamQuery: () => {
      throw new Error('the stack’s sql route answers whole results only')
    }
  }
  const driver: Driver = {
    init: async () => undefined,
    acquireConnection: async () => connection,
    beginTransaction: async () => undefined,
    commitTransaction: async () => undefined,
    rollbackTransaction: async () => undefined,
    releaseConnection: async () => undefined,
    destroy: async () => undefined
  }
  return new Kysely<Database>({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createDriver: () => driver,
      createIntrospector: db => new PostgresIntrospector(db),
      createQueryCompiler: () => new PostgresQueryCompiler()
    }
  })
}

/** `account` signed in on the web through the password form. */
export async function signedInWeb(
  ctx: HarnessContext,
  account: FixtureAccount,
  size = DESKTOP
): Promise<WebSession> {
  const web = await ctx.browser(size, { h264: true })
  await web.m.openLink({ link: ctx.stack.origin })
  await web.m.assertVisible({ text: 'Use a password instead', timeout: 30_000 })
  await web.m.tapOn({ text: 'Use a password instead' })
  await web.m.tapOn({
    css: 'input[aria-label="E-mail address"]',
    timeout: 15_000
  })
  await web.m.inputText({ text: account.email })
  await web.m.tapOn({ css: 'input[aria-label="Password"]', timeout: 15_000 })
  await web.m.inputText({ text: account.password })
  await web.m.pressKey({ key: 'Enter' })
  await eventually(async () => {
    const signedIn = await web.web.evaluate(
      () => document.querySelector('input[aria-label="Password"]') == null
    )
    expect(signedIn, 'the password form has gone').equals(true)
  }, 30_000)
  return web
}

/**
 * Waits until every sponsor logo on the page has its picture: the logo's box
 * is there before its image has loaded, and stays there, empty, when it never
 * does.
 */
export async function logosLoaded(web: WebSession): Promise<void> {
  await eventually(async () => {
    const widths = await web.web.evaluate(() =>
      [...document.querySelectorAll('[data-testid="sponsor-logo"]')].map(
        logo => {
          const image = logo.querySelector('img')
          return image === null ? 0 : image.naturalWidth
        }
      )
    )
    expect(widths, 'the sponsor logos').not.deep.equals([])
    expect(widths, 'each logo’s loaded picture').not.includes(0)
  }, 15_000)
}

/**
 * Runs a script's body in the page and answers the JSON string it returns:
 * through the session's `web` in a Mason browser (`webScript`), or through
 * Mason's `evalBrowserScript` on a phone's browser (`deviceScript`).
 */
export type PageScript = (body: string) => Promise<string>

export function webScript(web: WebSession): PageScript {
  return async body => String(await web.web.evaluate(`(() => { ${body} })()`))
}

const NO_READER = masonGap(
  'ios-safari-page-script',
  "reading the page's <video> volume and muted state every 100 ms needs maestro-d's evalBrowserScript on the phone's browser, which this device does not answer"
)

/**
 * A phone browser's reader, or blocked when maestro-d gives it none: its
 * JavaScript client has the call for every device, and a driver with no
 * page reader (WebDriverAgent, which drives iPhone Safari) answers that the
 * step is not supported (the Appium driver of a cloud phone answers
 * "unsupported step type"), so it is asked once here, before the scenario
 * touches the page. Only Mason's own refusal (`masonCannot`) is Blocked; any
 * other error of the probe is the run's failure.
 */
export async function deviceScript(m: {
  evalBrowserScript?: (options: { script: string }) => Promise<unknown>
}): Promise<PageScript> {
  const evaluate = m.evalBrowserScript
  if (typeof evaluate !== 'function') throw new BlockedError(NO_READER)
  const run: PageScript = async body => {
    const answer = (await evaluate.call(m, { script: body })) as {
      data?: unknown
    } | null
    return typeof answer?.data === 'string' ? answer.data : 'null'
  }
  await masonCommand(
    'ios-safari-page-script',
    {
      commands: ['evalBrowserScript'],
      // WebDriverAgent's refusal, and the Appium driver's on a cloud phone.
      also: [
        /unknown step type/i,
        /unsupported step type: \S*EvalBrowserScript/
      ]
    },
    async () => await run('return JSON.stringify(true)')
  )
  return run
}

/** What the page's players are doing, every 100 ms, read and never changed. */
export interface PlayerSample {
  /** This machine's clock, ms. */
  at: number
  /**
   * The game's sound: the heard picture's volume (only it is ever turned
   * down, so the lowest of them), and whether every picture is muted.
   */
  volume: number
  muted: boolean
  /** A reel drawn, where, and its own place and state. */
  reel: [number, number, number, number] | null
  reelTime: number | null
  reelPaused: boolean | null
  reelMuted: boolean | null
  board: boolean
}

const START_SAMPLING = `
  const win = window
  win.__reelSamples = []
  if (win.__reelTimer != null) clearInterval(win.__reelTimer)
  win.__reelTimer = window.setInterval(() => {
    const holder = document.querySelector('[data-testid="sponsor-reel"]')
    const reelVideo = holder == null ? null : holder.querySelector('video')
    const games = [...document.querySelectorAll('video')].filter(
      video => video.closest('[data-testid="sponsor-reel"]') === null
    )
    const heard = games.filter(video => !video.muted)
    const volume = games.length === 0 ? 1 : Math.min(...games.map(v => v.volume))
    const box = holder == null ? null : holder.getBoundingClientRect()
    win.__reelSamples.push({
      at: Date.now(),
      volume,
      muted: heard.length === 0,
      reel: box == null ? null : [box.left, box.top, box.width, box.height],
      reelTime: reelVideo == null ? null : reelVideo.currentTime,
      reelPaused: reelVideo == null ? null : reelVideo.paused,
      reelMuted: reelVideo == null ? null : reelVideo.muted,
      board: document.querySelector('[data-testid="scoreboard-overlay"]') != null
    })
  }, 100)
  return JSON.stringify(true)
`

/** Starts reading the page's players every 100 ms into `window.__reelSamples`. */
export async function startSampling(run: PageScript): Promise<void> {
  expect(JSON.parse(await run(START_SAMPLING)), 'sampling').equals(true)
}

/** The samples so far. */
export async function samples(run: PageScript): Promise<PlayerSample[]> {
  return JSON.parse(
    await run('return JSON.stringify(window.__reelSamples || [])')
  ) as PlayerSample[]
}

/** The samples as the audio log has them: one line each. */
export function sampleLines(list: PlayerSample[], from: number): string {
  return list
    .map(
      one =>
        `${((one.at - from) / 1000).toFixed(1).padStart(7)}s volume=${one.volume.toFixed(2)} muted=${String(one.muted)} reel=${one.reel == null ? '-' : `${one.reelTime?.toFixed(2) ?? '?'}s${one.reelPaused === true ? ' paused' : ''}${one.reelMuted === true ? ' muted' : ''}`} board=${String(one.board)}`
    )
    .join('\n')
}

/**
 * A reel's window in the samples: the first sample the game went down, the
 * first at 0.2, the first with the reel drawn, the last with it, and the
 * first back at full after it.
 */
export function reelWindow(list: PlayerSample[]): {
  down: number
  low: number
  shown: number
  gone: number
  up: number
} | null {
  const shown = list.findIndex(one => one.reel != null)
  if (shown < 0) return null
  let gone = shown
  while (gone + 1 < list.length && list[gone + 1].reel != null) gone++
  let down = shown
  while (down > 0 && list[down - 1].volume < 0.999) down--
  const low = list.findIndex((one, i) => i >= down && one.volume <= 0.201)
  let up = gone + 1
  while (up < list.length && list[up].volume < 0.999) up++
  if (up >= list.length) return null
  return {
    down: list[down].at,
    low: low < 0 ? list[shown].at : list[low].at,
    shown: list[shown].at,
    gone: list[Math.min(gone + 1, list.length - 1)].at,
    up: list[up].at
  }
}

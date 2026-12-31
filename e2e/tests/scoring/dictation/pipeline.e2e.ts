import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/* eslint-disable @typescript-eslint/prefer-optional-chain --
   The functions sent to the page are transpiled by sucrase, which
   turns ?. and ?? into helpers the page does not have. */
import { expect } from 'chai'
import NodeSocket from 'ws'

import { dictationModelOf } from '../../../../src/common/api'
import {
  GAME_SOCKET_PROTOCOL,
  PROTOCOL_HEADER
} from '../../../../src/common/gameSocket'
import { SCORING_FEATURES } from '../../../../src/common/scoring/actions'
import { idOfTag } from '../../../../src/common/scoring/playerTags'
import { SCORING_FEATURE_HEADER } from '../../../../src/common/scoring/teamRecord'
import {
  type FixtureManifest,
  signInWithPassword
} from '../../../core/fixtures'
import { BlockedError, HarnessError } from '../../../core/result'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import type { Page } from '../../../core/web'
import { clearSignInLimits, stackSql } from '../../../rigs/coach/coachApp'
import { fakeMicrophone } from '../../../rigs/fakeMicrophone'
import { atRest, placeFielder, setTrajectory } from '../../../rigs/fieldPointer'
import { pause } from '../../../rigs/platform/scoringRunner'
import {
  installRequestWatch,
  openLines,
  requestsNow
} from '../../../rigs/requestWatch'
import { maestroPage, playClip } from '../../../rigs/scoring/maestroPage'
import { startFilm } from '../../../rigs/scoring/motionSteps'
import { fieldDriver, readerPage } from '../../../rigs/scoring/scoringPage'
import { savesAnswered } from '../../../rigs/watchedScoring'

/**
 * Dictation end to end: a faked microphone plays a clip into the scoring
 * screen, the stack's API sends it to its dictation model and LLM, and the
 * actions come back through the screen's reducer and are saved. Nothing is
 * intercepted. The game is the `scoring-game` world's; a browser leased from
 * Mason, at 1200×900 or a phone's size, signs in through the password form as
 * its scorer. It is driven by Mason steps and read through the session's
 * `web`. A scenario that renames players writes to the stack's database
 * (`stackSql`).
 *
 * The microphone is `fakeMicrophone`, which the test plays each clip into
 * once the button is held. No script runs before a Mason browser's page
 * (mason#80), so it goes in on the game page, after the last document load:
 * the app looks for the microphone and opens the dictation socket only when
 * dictation starts, and the way on to the scoring screen is taps. `open`
 * fails if a load took it away. Everything after the microphone — the
 * AudioWorklet, the PCM, the socket, the server, the model — is the real
 * path.
 *
 * E5 needs the API started with its dictation provider unreachable, and E8
 * with no dictation at all; a pool stack starts it neither way, so those
 * two are blocked, naming what they need.
 *
 * Each scenario is one of the legacy suite's tests, run with its `before`
 * around it: `pipeline(ctx)` builds the suite on the scenario's own context.
 */
const ROOT = join(__dirname, '../../../..')

/** Keeps every dictation frame, both ways, on `window.__dictation`. Page code. */
function watchDictation(): void {
  ;(() => {
    const heard = {
      sent: [] as unknown[],
      received: [] as unknown[],
      audioFrames: 0,
      audioPeak: 0,
      sockets: [] as WebSocket[]
    }
    ;(window as any).__dictation = heard
    const Native = window.WebSocket
    class Watched extends Native {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols)
        if (!String(url).endsWith('/dictation')) return
        heard.sockets.push(this)
        this.addEventListener('message', event => {
          heard.received.push(JSON.parse(String(event.data)))
        })
      }

      send(data: string | ArrayBufferLike | Blob | ArrayBufferView): void {
        if (!this.url.endsWith('/dictation')) {
          super.send(data)
          return
        }
        if (typeof data === 'string') heard.sent.push(JSON.parse(data))
        else {
          heard.audioFrames++
          const samples = new Int16Array(data as ArrayBuffer)
          for (const sample of samples)
            heard.audioPeak = Math.max(heard.audioPeak, Math.abs(sample))
        }
        super.send(data)
      }
    }
    window.WebSocket = Watched
  })()
}

/**
 * The API's own log since a moment, for a check that the route logged no
 * utterance. No stack route reads it, so that check is not made here.
 */
const API_LOG: { read: () => string } | undefined = undefined

/** Keeps the page's uncaught errors on `window.__pageErrors`. Page code. */
function watchErrors(): void {
  const errors: string[] = []
  ;(window as any).__pageErrors = errors
  window.addEventListener('error', event => {
    errors.push(`${event.message} ${String(event.error)}`)
  })
  window.addEventListener('unhandledrejection', event => {
    errors.push(String(event.reason))
  })
}

/** The first line of `stack` past its own function's: where a helper was called from. */
function callerOf(stack: string | undefined): string {
  const frame = (stack ?? '').split('\n').slice(2)[0] ?? ''
  const at = /([^/\\(\s]+:\d+):\d+\)?\s*$/.exec(frame)
  return at == null ? 'unknown caller' : at[1]
}

/** A legacy test's title as a scenario name: its id, then its first words. */
export function scenarioOf(title: string): string {
  return title
    .toLowerCase()
    .replace(/[’']/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .split('-')
    .filter(word => word !== '')
    .slice(0, 8)
    .join('-')
}

interface Suite {
  tests: Map<string, () => Promise<void>>
  befores: Array<() => Promise<void>>
  lines: string[]
}

/** The dictation suite, on one scenario's context. */
function pipeline(ctx: HarnessContext): Suite {
  const suite: Suite = { tests: new Map(), befores: [], lines: [] }
  const it = (title: string, test: () => Promise<void>): void => {
    suite.tests.set(scenarioOf(title), test)
  }
  const before = (step: () => Promise<void>): void => {
    suite.befores.push(step)
  }
  const log = (line: string): void => {
    suite.lines.push(line)
  }
  /** Blocks a test that needs the API's dictation started another way. */
  const needsDictation = (mode: 'providerDown' | 'off'): void => {
    if (MODE !== mode)
      throw new BlockedError(
        mode === 'providerDown'
          ? "needs a stack whose API has dictation.baseUrl at an unreachable host (the legacy TS_E2E_DICTATION=providerDown); a pool stack's API reaches its provider"
          : "needs a stack whose API has no dictation block (the legacy TS_E2E_DICTATION=off); a pool stack's API has one"
      )
  }
  const APP = ctx.stack.origin
  const API = `${APP}/api/v1`
  const MODE: string = 'on'
  const CLIPS = join(ROOT, 'src/app/scoring/fixtures/audio')
  const temp = join(ctx.runDir, 'dictation-clips')
  mkdirSync(temp, { recursive: true })
  const TRACE = true
  const trace = (step: string): void => {
    if (TRACE) log(`  · ${step}`)
  }
  /** The browser session behind each page. */
  const sessions = new WeakMap<Page, WebSession>()
  const sessionOf = (page: Page): WebSession => {
    const session = sessions.get(page)
    if (session == null) throw new HarnessError('this page has no session')
    return session
  }
  const mOf = (page: Page): any => sessionOf(page).m
  /** The world the scorer signed in from, and its accounts by API session. */
  let first: FixtureManifest | undefined
  let handedFirst = false
  const accounts = new Map<string, { email: string; password: string }>()

  interface Fixture {
    games: string[]
    /** The players' user ids, as `scoring-game` prints them (develop b9f65cb37). */
    away: string[]
    home: string[]
  }
  /**
   * A fresh `scoring-game` world's games: `npm run scoring-game`'s league,
   * division and teams of twelve, two games with no plays. The first is the
   * world the scorer signed in from; for each later one the scorer is made a
   * scorekeeper of each game's two teams, as the legacy fixture's scorer was.
   */
  async function scoringGame(games = 1): Promise<Fixture> {
    let world = first!
    if (handedFirst) {
      world = await ctx.fixture('scoring-game')
      const { makeId } = await import('../../../../src/common/ids')
      for (const team of [world.ids.homeTeam, world.ids.awayTeam])
        await stackSql(
          ctx,
          "insert into scope_roles (id, user_id, scope_type, scope_id, role) values ($1, $2, 'team', $3, 'scorekeeper') on conflict do nothing",
          [makeId('scopeRole'), first!.accounts.scorer.userId, team]
        )
    }
    handedFirst = true
    const made = world.ids.games.split(',')
    if (made.length < games)
      throw new HarnessError(
        `the world made ${made.length} games, not ${games}`
      )
    return {
      games: made,
      away: world.ids.awayUsers.split(','),
      home: world.ids.homeUsers.split(',')
    }
  }
  /** A setup statement on the stack's database: its first column, first row. */
  async function sql(query: string): Promise<string> {
    const { rows } = await stackSql(ctx, query)
    const row = rows[0]
    const value = row == null ? undefined : Object.values(row)[0]
    return typeof value === 'string' || typeof value === 'number'
      ? String(value)
      : JSON.stringify(value ?? '')
  }
  async function signIn(who: {
    email: string
    password: string
  }): Promise<string> {
    const { signInTestAccount } =
      await import('../../../../src/test/passwordFixtures')
    const token = await signInTestAccount(API, who)
    accounts.set(token, who)
    return token
  }
  interface Stored {
    plays: Array<{ id: string; gumbo: Record<string, any> }>
    currentPlay: Record<string, any> | null
  }
  async function stored(token: string, gameId: string): Promise<Stored> {
    const response = await fetch(`${API}/games/${gameId}/events`, {
      headers: {
        cookie: `ts_session=${encodeURIComponent(token)}`,
        // The records this checkout's app reads; without it a newer record is refused.
        [SCORING_FEATURE_HEADER]: SCORING_FEATURES,
        // Its protocol; without it the read is refused as an older app's.
        [PROTOCOL_HEADER]: String(GAME_SOCKET_PROTOCOL)
      }
    })
    return (await response.json()) as Stored
  }

  /** The saved play of this kind, the last one. */
  async function playOf(
    token: string,
    gameId: string,
    eventType: string
  ): Promise<Record<string, any>> {
    const play = (await stored(token, gameId)).plays
      .map(p => p.gumbo)
      .filter(gumbo => gumbo.result?.eventType === eventType)
      .at(-1)
    if (play == null) throw new Error(`No ${eventType} saved`)
    return play
  }
  /**
   * Where a play left each runner, by where his last move began (`batter` for
   * the batter's own): a base, `score`, or `out 2B`.
   */
  function endsOf(play: Record<string, any>): Record<string, string> {
    const byRunner = new Map<number, Array<Record<string, any>>>()
    for (const runner of play.runners as Array<Record<string, any>>) {
      const id = Number(runner.details.runner.id)
      byRunner.set(id, [...(byRunner.get(id) ?? []), runner.movement])
    }
    const ends: Record<string, string> = {}
    for (const moves of byRunner.values()) {
      const last = moves[moves.length - 1]
      ends[String(last.start ?? 'batter')] =
        last.isOut === true
          ? `out ${String(last.outBase)}`
          : String(last.end ?? 'score')
    }
    return ends
  }
  /** Every fielding credit of a play, as `credit position`. */
  function creditsOf(play: Record<string, any>): string[] {
    return (play.runners as Array<Record<string, any>>).flatMap(runner =>
      (runner.credits as Array<Record<string, any>>).map(
        credit =>
          `${String(credit.credit)} ${String(credit.position.abbreviation)}`
      )
    )
  }

  /** The PCM of a 16 kHz mono WAV, whatever chunks its writer added. */
  function pcmOf(wav: Buffer): Buffer {
    for (let at = 12; at + 8 <= wav.length;) {
      const id = wav.toString('ascii', at, at + 4)
      const size = wav.readUInt32LE(at + 4)
      if (id === 'data') return wav.subarray(at + 8, at + 8 + size)
      at += 8 + size + (size % 2)
    }
    throw new Error('No data chunk')
  }
  /** 16 kHz mono 16-bit PCM as a WAV with the plain 44-byte header. */
  function wavOf(pcm: Buffer): Buffer {
    const header = Buffer.alloc(44)
    header.write('RIFF', 0, 'ascii')
    header.writeUInt32LE(36 + pcm.length, 4)
    header.write('WAVEfmt ', 8, 'ascii')
    header.writeUInt32LE(16, 16)
    header.writeUInt16LE(1, 20)
    header.writeUInt16LE(1, 22)
    header.writeUInt32LE(16000, 24)
    header.writeUInt32LE(32000, 28)
    header.writeUInt16LE(2, 32)
    header.writeUInt16LE(16, 34)
    header.write('data', 36, 'ascii')
    header.writeUInt32LE(pcm.length, 40)
    return Buffer.concat([header, pcm])
  }
  /** A clip as a plain 16 kHz WAV, from the fixtures or made for this run. */
  function clipFile(name: string): { path: string; seconds: number } {
    const made = join(temp, `${name}.spoken.wav`)
    const pcm = pcmOf(
      readFileSync(existsSync(made) ? made : join(CLIPS, `${name}.wav`))
    )
    const path = join(temp, `${name}.wav`)
    writeFileSync(path, wavOf(pcm))
    return { path, seconds: pcm.length / 32000 }
  }

  interface Heard {
    sent: Array<Record<string, any>>
    received: Array<Record<string, any>>
    audioFrames: number
    audioPeak: number
  }

  /** The browser sessions a test opened, closed together. */
  interface Browser {
    sessions: WebSession[]
    close: () => Promise<void>
  }
  async function launch(): Promise<Browser> {
    const sessions: WebSession[] = []
    return {
      sessions,
      close: async () => {
        for (const session of sessions.splice(0)) {
          const errors = await session.web
            .evaluate(
              () => (window as any).__pageErrors as string[] | undefined
            )
            .catch(() => undefined)
          for (const error of errors ?? []) log(`Browser error: ${error}`)
          await session.close().catch(() => undefined)
        }
      }
    }
  }

  async function open(
    browser: Browser,
    token: string,
    gameId: string,
    clip?: string,
    size = { width: 1200, height: 900 }
  ): Promise<Page> {
    const account = accounts.get(token)
    if (account == null) throw new HarnessError('no account for this session')
    const session = await ctx.browser(size)
    browser.sessions.push(session)
    const page = maestroPage(readerPage(session.web), session.m)
    sessions.set(page, session)
    await clearSignInLimits(ctx)
    await session.m.openLink({ link: `${APP}/` })
    await signInWithPassword(session.m, account)
    trace('open: signed in')
    await page.goto(`${APP}/games/${gameId}`)
    // The game page's Score pill, then its screen's Full game scoring.
    await page
      .waitForFunction(
        path =>
          location.pathname.startsWith(path) &&
          document.querySelector('[aria-label="Score"]') != null,
        {},
        `/games/${gameId}`
      )
      .catch(async (error: unknown) => {
        // Where the page is and what it says, when it offers no Score.
        log(
          `no Score pill ${JSON.stringify(
            await page.evaluate(() => ({
              url: location.href,
              text: document.body.innerText.slice(0, 600)
            }))
          )}`
        )
        throw error
      })
    // The last document load is behind: from here on the way is taps. The
    // clip's microphone, every dictation frame, both ways, the requests and
    // the page's errors, for the assertions below. The scoring screen's game
    // socket is not watched: only the dictation socket.
    if (clip != null)
      await page.evaluate(fakeMicrophone, readFileSync(clip).toString('base64'))
    await page.evaluate(watchDictation)
    await page.evaluate(installRequestWatch)
    await page.evaluate(watchErrors)
    await page.locator('[aria-label="Score"]').click()
    await page.waitForFunction(() => location.pathname.endsWith('/score-game'))
    trace('open: score-game')
    await page.locator('[aria-label="Full game scoring"]').click()
    await page.waitForFunction(() => location.pathname.endsWith('/score'))
    trace('open: score')
    await page.waitForSelector('canvas[data-field-ready="true"]', {
      timeout: 60000
    })
    trace('open: field ready')
    await stillInstalled(session, clip != null)
    if ((await page.$('[aria-label="OK"]')) != null)
      await page.locator('[aria-label="OK"]').click()
    return page
  }

  /**
   * What `open` put in the page is still what the app will use there, and the
   * request watch has heard the scoring screen's own requests.
   */
  async function stillInstalled(
    session: WebSession,
    microphone: boolean
  ): Promise<void> {
    const gone = await session.web.evaluate((microphone: boolean) => {
      const w = window as any
      const native = (fn: unknown): boolean =>
        String(fn).includes('[native code]')
      const gone: string[] = []
      if (
        microphone &&
        (w.__playClip == null || native(w.navigator.mediaDevices.getUserMedia))
      )
        gone.push('the microphone')
      if (w.__dictation == null || native(WebSocket))
        gone.push('the dictation frames')
      if (w.__pageErrors == null) gone.push('the page errors')
      if (w.__requestWatch == null) gone.push('the request watch')
      return gone
    }, microphone)
    if (gone.length > 0)
      throw new HarnessError(
        `a document load on the way to the scoring screen removed ${gone.join(', ')}`
      )
    const requests = await requestsNow(session.web)
    if (requests.started === 0 || requests.unseen.length > 0)
      throw new HarnessError(
        `the request watch saw ${requests.started} requests start on the way to the scoring screen, and missed ${requests.unseen.length}: ${requests.unseen.join(', ')}`
      )
    trace(
      `open: watched ${requests.started} requests, ${requests.writes} writes`
    )
  }

  async function heard(page: Page): Promise<Heard> {
    return await page.evaluate(() => {
      const { sent, received, audioFrames, audioPeak } = (window as any)
        .__dictation
      return { sent, received, audioFrames, audioPeak }
    })
  }
  async function summary(page: Page): Promise<string> {
    return await page.evaluate(() => {
      const board = document.querySelector('[aria-label*=" balls "]')
      return board == null ? '' : String(board.getAttribute('aria-label'))
    })
  }
  /** What the control is telling the scorer: a question, or a message. */
  async function shown(page: Page): Promise<string | null> {
    await page.waitForFunction(
      () =>
        document.querySelector('[aria-label="Dictation question"]') != null ||
        document.querySelector('[aria-label="Dictation message"]') != null
    )
    return await page.evaluate(() => {
      const question = document.querySelector(
        '[aria-label="Dictation question"]'
      )
      const message = document.querySelector('[aria-label="Dictation message"]')
      // No ?? here: sucrase would turn it into a helper the page lacks.
      const node = [question, message].find(n => n != null)
      return node == null ? null : String(node.textContent)
    })
  }
  async function waitReady(page: Page): Promise<void> {
    await page
      .waitForFunction(
        () => {
          const ball = document.querySelector('[aria-label="Ball"]')
          return ball != null && ball.getAttribute('aria-disabled') !== 'true'
        },
        { timeout: 30000 }
      )
      .catch(async (error: unknown) => {
        // What held the pitch buttons: where the page is, and what it says.
        const state = await page
          .evaluate(() => {
            // No ?. or ?? here: sucrase would turn them into helpers the
            // page lacks.
            const ball = document.querySelector('[aria-label="Ball"]')
            const save = document.querySelector(
              '[data-testid="scoringSaveStatus"]'
            )
            const board = document.querySelector('[aria-label*=" balls "]')
            return {
              url: location.href,
              ball:
                ball == null ? 'absent' : ball.getAttribute('aria-disabled'),
              save: save == null ? null : save.textContent,
              board: board == null ? null : board.getAttribute('aria-label')
            }
          })
          .catch(() => null)
        throw new Error(
          `waitReady: Ball not enabled after 30 s: ${JSON.stringify(state)}`,
          { cause: error }
        )
      })
  }
  async function tap(page: Page, label: string): Promise<void> {
    await waitReady(page)
    await page.locator(`[aria-label="${label}"]`).click()
  }
  /**
   * Every save has been answered: no write to the API has been outstanding or
   * started for half a second, and the screen shows no save status. A request
   * to the API that the page's watch missed fails it. Network idle is no
   * measure: the scoring page keeps requests in flight that are not saves
   * (after a dictated play it went 30 s without half a second of quiet). A
   * failure names its caller and what was still open.
   */
  async function waitSaved(page: Page): Promise<void> {
    const at = callerOf(new Error().stack)
    const { web } = sessionOf(page)
    const requests = await savesAnswered(web, `waitSaved (${at})`)
    // What kept the page from going idle, for the trace.
    const lingering = openLines(requests, false).filter(
      line => !line.endsWith(' for 0 s')
    )
    if (lingering.length > 0)
      trace(`waitSaved (${at}): open, not saves: ${lingering.join(', ')}`)
    await page
      .waitForFunction(
        () =>
          document.querySelector('[data-testid="scoringSaveStatus"]') == null,
        { timeout: 30000 }
      )
      .catch(async (error: unknown) => {
        const status = await page
          .$eval('[data-testid="scoringSaveStatus"]', node =>
            String(node.textContent)
          )
          .catch(() => '')
        throw new Error(
          `waitSaved (${at}): the save status still reads "${status}" after 30 s`,
          { cause: error }
        )
      })
  }
  async function finishAtBat(page: Page): Promise<void> {
    // One on its way out, in a box hidden from a reader, is no longer to press.
    await page.waitForFunction(
      () => {
        const ball = document.querySelector('[aria-label="Ball"]')
        return (
          document.querySelector(
            '[aria-label="Finish at-bat"]:not([aria-hidden="true"] *)'
          ) != null ||
          (ball != null && ball.getAttribute('aria-disabled') !== 'true')
        )
      },
      { timeout: 30000 }
    )
    if (
      (await page.$(
        '[aria-label="Finish at-bat"]:not([aria-hidden="true"] *)'
      )) != null
    )
      await page
        .locator('[aria-label="Finish at-bat"]:not([aria-hidden="true"] *)')
        .click()
  }

  /** One frame, so the screen has taken the key before the next one. */
  async function frame(page: Page): Promise<void> {
    await page.evaluate(
      async () =>
        await new Promise(resolve => {
          requestAnimationFrame(resolve)
        })
    )
  }

  /** Switches dictation on, and waits until the button can be held. */
  async function switchOn(page: Page): Promise<void> {
    await page.waitForSelector('[aria-label="Dictation"]', { timeout: 30000 })
    // A tap on the microphone switches dictation on.
    const button = await page.$('[aria-label="Dictation"]')
    const box = await button!.boundingBox()
    await page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2)
    await ready(page)
  }
  /**
   * Waits until the microphone reads Push to talk: connected, and nothing in
   * flight. A socket that does not open is tried again after 1, 2, 4, 8 and
   * 16 s: 15 s outlasted only four tries (E9's fourth page sat on
   * Connecting… while the stack answered slowly), so the wait covers five.
   */
  async function ready(page: Page): Promise<void> {
    await page
      .waitForFunction(
        () => {
          const status = document.querySelector(
            '[aria-label="Dictation status"]'
          )
          return status != null && status.textContent === 'Push to talk'
        },
        { timeout: 45000 }
      )
      .catch(async (error: unknown) => {
        const status = await page
          .$eval('[aria-label="Dictation status"]', node =>
            String(node.textContent)
          )
          .catch(() => 'none')
        throw new Error(
          `ready: the dictation status reads "${status}", not "Push to talk", after 45 s`,
          { cause: error }
        )
      })
  }
  /** Plays the clip into the microphone, resolving when it has finished. */
  async function play(page: Page): Promise<void> {
    await playClip(mOf(page), page)
  }
  /** Holds the button while the clip plays, and a moment after. */
  async function hold(page: Page): Promise<void> {
    const button = await page.$('[aria-label="Dictation"]')
    const box = await button!.boundingBox()
    await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2)
    await page.mouse.down()
    // The clip starts once the microphone sends audio: opening it (the
    // stream, an AudioContext, the worklet) can outlast the clip's half
    // second of silence on a slow machine, and the first word was lost.
    const before = (await heard(page)).audioFrames
    await page.waitForFunction(
      count => (window as any).__dictation.audioFrames > count,
      {},
      before
    )
    await play(page)
    await new Promise(resolve => setTimeout(resolve, 600))
    await page.mouse.up()
  }

  /** The last reply for the last utterance: actions, an ask, or an error. */
  async function answered(page: Page): Promise<Record<string, any>> {
    await page.waitForFunction(
      () => {
        const heard = (window as any).__dictation
        const start = [...heard.sent]
          .reverse()
          .find((f: any) => f.kind === 'start')
        return (
          start != null &&
          heard.received.some(
            (r: any) =>
              r.id === start.id && ['actions', 'ask', 'error'].includes(r.kind)
          )
        )
      },
      { timeout: 120000 }
    )
    return await page.evaluate(() => {
      const heard = (window as any).__dictation
      const start = [...heard.sent]
        .reverse()
        .find((f: any) => f.kind === 'start')
      return [...heard.received]
        .reverse()
        .find(
          (r: any) =>
            r.id === start.id && ['actions', 'ask', 'error'].includes(r.kind)
        )
    })
  }

  /**
   * The reply a question comes to when the scorer takes its first option: that
   * option's actions, or the LLM's next reply. Anything else is returned as is.
   */
  async function settled(
    page: Page,
    reply: Record<string, any>
  ): Promise<Record<string, any>> {
    if (reply.kind !== 'ask') return reply
    const count = (await heard(page)).received.length
    await page
      .locator(`[aria-label="${String(reply.options[0].label)}"]`)
      .click()
    await page.waitForFunction(
      seen =>
        (window as any).__dictation.received
          .slice(seen)
          .some((r: any) => ['actions', 'ask', 'error'].includes(r.kind)),
      { timeout: 120000 },
      count
    )
    return await settled(page, (await heard(page)).received.at(-1)!)
  }

  /**
   * Records every change to what the field shows — its picture and the players
   * it is moving — from now on, as the field's data attributes report them.
   */
  async function watchField(page: Page): Promise<void> {
    await page.evaluate(() => {
      const field = document.querySelector('[aria-label="Baseball field"]')!
      const seen: string[] = []
      ;(window as any).__field = seen
      const read = (): void => {
        const entry = [
          field.getAttribute('data-presentation'),
          field.getAttribute('data-presentation-id'),
          field.getAttribute('data-moving')
        ].join('|')
        if (seen[seen.length - 1] !== entry) seen.push(entry)
      }
      read()
      new MutationObserver(read).observe(field, {
        attributes: true,
        attributeFilter: [
          'data-presentation',
          'data-presentation-id',
          'data-moving'
        ]
      })
    })
  }
  interface FieldMoment {
    presentation: string
    id: string
    moving: number[]
  }
  /** What the field showed, once it has shown nothing for a while. */
  async function fieldShown(page: Page): Promise<FieldMoment[]> {
    await page.waitForFunction(
      () => {
        const seen: string[] = (window as any).__field
        const last = seen[seen.length - 1]
        const w = window as any
        if (last !== w.__fieldLast) {
          w.__fieldLast = last
          w.__fieldSince = Date.now()
          return false
        }
        return (
          last != null &&
          last.startsWith('none|') &&
          last.endsWith('|') &&
          Date.now() - Number(w.__fieldSince) > 1500
        )
      },
      { timeout: 60000, polling: 100 }
    )
    const seen = await page.evaluate(() => (window as any).__field as string[])
    return seen.map(entry => {
      const [presentation, id, moving] = entry.split('|')
      return {
        presentation,
        id,
        moving: moving === '' ? [] : moving.split(',').map(Number)
      }
    })
  }
  /** The start frame of an utterance: its context, and its tags' players. */
  interface StartFrame {
    context?: unknown
    tagOrder?: unknown
  }
  /**
   * A tag's player: a tag names a slot of the start frame's `tagOrder`, which
   * holds the players' ids (develop b9f65cb37).
   */
  function idOfSlot(start: StartFrame, tag: string): number | undefined {
    const slot = idOfTag(tag)
    const order = Array.isArray(start.tagOrder)
      ? (start.tagOrder as number[])
      : []
    return slot == null ? undefined : order[slot]
  }
  /** A player's id, from the tag the sentence's context named him by. */
  function idIn(start: StartFrame, label: string): number {
    const context = String(start.context)
    const match = new RegExp(`${label}: [^(]*\\(tag ([A-Z]{2}[0-9])\\)`).exec(
      context
    )
    const id = match == null ? undefined : idOfSlot(start, match[1])
    if (id == null) throw new Error(`No ${label} in ${context}`)
    return id
  }
  /** One utterance watched: the reply and what the field showed of it. */
  async function dictateWatched(
    token: string,
    gameId: string,
    clip: string
  ): Promise<{
    reply: Record<string, any>
    shown: FieldMoment[]
    context: string
    start: StartFrame
    page: Page
    browser: Browser
  }> {
    const { path } = clipFile(clip)
    const browser = await launch()
    const page = await open(browser, token, gameId, path)
    await switchOn(page)
    await watchField(page)
    await hold(page)
    const reply = await answered(page)
    trace(`${clip}: ${JSON.stringify(reply)}`)
    const shown = await fieldShown(page)
    trace(`${clip}: shown ${JSON.stringify(shown)}`)
    const start = (await heard(page)).sent.find(
      f => f.kind === 'start'
    )! as StartFrame
    const context = String(start.context)
    return { reply, shown, context, start, page, browser }
  }
  /** Walks this many batters by tapping four balls each. */
  async function walks(
    token: string,
    gameId: string,
    count: number
  ): Promise<void> {
    const setup = await launch()
    try {
      const page = await open(setup, token, gameId)
      for (let batter = 0; batter < count; batter++) {
        for (let n = 0; n < 4; n++) await tap(page, 'Ball')
        await finishAtBat(page)
      }
      await waitSaved(page)
    } finally {
      await setup.close()
    }
  }
  /**
   * The runners the field draws, once it is still: each one's nameplate id by
   * where he stands (`R1` to `R3`).
   */
  async function runnersOn(page: Page): Promise<Record<string, string>> {
    await atRest(fieldDriver(mOf(page)))
    return await page.evaluate(() =>
      Object.fromEntries(
        [...document.querySelectorAll('[data-nameplate][data-position]')]
          .map(plate => [
            String(plate.getAttribute('data-position')),
            String(plate.getAttribute('data-nameplate'))
          ])
          .filter(([position]) => /^R[1-3]$/.test(position))
          .sort(([a], [b]) => a.localeCompare(b))
      )
    )
  }
  /** Waits until the scoreboard shows this many outs. */
  async function outsRead(page: Page, outs: number): Promise<void> {
    await page.waitForFunction(
      want => {
        const board = document.querySelector('[aria-label*=" balls "]')
        return (
          board != null &&
          String(board.getAttribute('aria-label')).includes(want)
        )
      },
      { timeout: 30000 },
      ` ${outs} outs`
    )
  }
  /** Strikes out the batter up with runners on first and second, by tapping. */
  async function strikesOutWithTwoOn(
    page: Page
  ): Promise<Record<string, string>> {
    for (let n = 0; n < 3; n++) await tap(page, 'Called Strike')
    await finishAtBat(page)
    await waitReady(page)
    await waitSaved(page)
    expect(await summary(page)).includes('0 balls 0 strikes 1 outs')
    const runners = await runnersOn(page)
    expect(Object.keys(runners), JSON.stringify(runners)).deep.equals([
      'R1',
      'R2'
    ])
    return runners
  }
  /** Nothing waits on the screen: a pitch can be tapped. */
  async function nothingToTap(page: Page): Promise<void> {
    await waitReady(page)
    expect(await page.$('[aria-label="Dictation question"]')).equals(null)
  }

  /** Walks the leadoff batter by tapping, then dictates steals for him. */
  async function runnerOn(
    token: string,
    gameId: string,
    base: 'second' | 'third'
  ): Promise<void> {
    const setup = await launch()
    try {
      trace(`runnerOn ${base}: open`)
      const page = await open(setup, token, gameId)
      for (let n = 0; n < 4; n++) await tap(page, 'Ball')
      trace(`runnerOn ${base}: walked`)
      await finishAtBat(page)
      await waitSaved(page)
    } finally {
      await setup.close()
    }
    for (const clip of base === 'second'
      ? ['fullPass2']
      : ['fullPass2', 'stealThird']) {
      const { reply, browser } = await dictate(token, gameId, clip)
      await browser.close()
      expect(reply.kind, `${clip}: ${JSON.stringify(reply)}`).equals('actions')
    }
  }

  /** One utterance: a browser with the clip as its microphone, held and released. */
  async function dictate(
    token: string,
    gameId: string,
    clip: string,
    settle = true
  ): Promise<{
    reply: Record<string, any>
    heard: Heard
    summary: string
    browser: Browser
    page: Page
  }> {
    const { path, seconds } = clipFile(clip)
    trace(`${clip}: launch`)
    const browser = await launch()
    trace(`${clip}: open`)
    const page = await open(browser, token, gameId, path)
    trace(`${clip}: switch on`)
    await switchOn(page)
    trace(`${clip}: hold ${seconds.toFixed(1)}s`)
    await hold(page)
    trace(`${clip}: wait for the reply`)
    const reply = await answered(page)
    trace(`${clip}: ${JSON.stringify(reply)}`)
    const sent = await heard(page)
    trace(`${clip}: ${sent.audioFrames} audio frames, peak ${sent.audioPeak}`)
    trace(
      `${clip}: model ${String(sent.sent.filter(f => f.kind === 'start').at(-1)?.model)}`
    )
    if (TRACE) {
      await new Promise(resolve => setTimeout(resolve, 300))
      const shown = await page.evaluate(() => {
        const message = document.querySelector(
          '[aria-label="Dictation message"]'
        )
        return message == null ? null : message.textContent
      })
      trace(`${clip}: shown ${String(shown)}`)
    }
    if (settle && reply.kind === 'actions') await waitSaved(page)
    return {
      reply,
      heard: await heard(page),
      summary: await summary(page),
      browser,
      page
    }
  }

  /** The part of a play that a transcript can carry. */
  function projection(play: Record<string, any>): unknown {
    return {
      atBatIndex: play.about?.atBatIndex,
      eventType: play.result?.eventType,
      description: play.result?.description,
      // In no order: a dictated play keeps its runners in the order they were
      // said, and "thrown to first for the out, the runner on first went to
      // second" is the same play as the runner listed first.
      runners: (play.runners ?? [])
        .map((r: any) => ({
          id: r.details?.runner?.id,
          originBase: r.movement?.originBase ?? null,
          end: r.movement?.end ?? null,
          isOut: r.movement?.isOut ?? false,
          credits: (r.credits ?? []).map((c: any) => [c.player?.id, c.credit])
        }))
        .sort((a: { id?: number }, b: { id?: number }) =>
          String(a.id).localeCompare(String(b.id))
        ),
      score: [play.result?.awayScore, play.result?.homeScore]
    }
  }

  let scorer = ''

  before(async function () {
    first = await ctx.fixture('scoring-game')
    scorer = await signIn(first.accounts.scorer)
  })

  if (MODE === 'on') {
    it('E1: one dictated pitch moves the count and writes no play', async function () {
      const gameId = (await scoringGame()).games[0]
      const { reply, heard, summary, browser } = await dictate(
        scorer,
        gameId,
        'ball'
      )
      try {
        const start = heard.sent.find(f => f.kind === 'start')!
        expect(
          heard.received.some(r => r.id === start.id && r.kind === 'partial')
        ).equals(true)
        expect(reply).deep.include({
          kind: 'actions',
          actions: [{ type: 'pitch', call: 'B' }]
        })
        expect(summary).includes('1 balls 0 strikes')
        expect((await stored(scorer, gameId)).plays).to.have.length(0)
        expect(heard.audioFrames).greaterThan(0)
      } finally {
        await browser.close()
      }
    })

    it('E1s: holding Space dictates, even with the field focused', async function () {
      const gameId = (await scoringGame()).games[0]
      const { path } = clipFile('ball')
      const browser = await launch()
      try {
        const page = await open(browser, scorer, gameId, path)
        await switchOn(page)
        // With the mic on and the screen at rest, Space talks. The clip
        // starts once the microphone sends audio, as with a held button.
        const before = (await heard(page)).audioFrames
        await page.keyboard.down('Space')
        await page.waitForFunction(
          count => (window as any).__dictation.audioFrames > count,
          {},
          before
        )
        await play(page)
        await new Promise(resolve => setTimeout(resolve, 600))
        await page.keyboard.up('Space')
        const reply = await answered(page)
        expect(reply.kind, JSON.stringify(reply)).equals('actions')
        expect(reply.actions).deep.equals([{ type: 'pitch', call: 'B' }])
        await waitSaved(page)
        expect(await summary(page)).includes('1 balls 0 strikes')
        const sent = (await heard(page)).sent.map(f => f.kind)
        expect(sent.filter(kind => kind === 'start')).to.have.length(1)
        expect(sent.at(-1)).equals('release')
        // The switch was not toggled by the key.
        expect(
          await page.$eval('[aria-label="Dictation"]', n =>
            n.getAttribute('aria-pressed')
          )
        ).equals('true')
      } finally {
        await browser.close()
      }
    })

    it('E2: a single with a runner scoring arrives in one reply, animates and posts', async function () {
      const gameId = (await scoringGame()).games[0]
      // A walk, then a steal, puts the runner on second.
      const setup = await launch()
      try {
        const page = await open(setup, scorer, gameId)
        for (let n = 0; n < 4; n++) await tap(page, 'Ball')
        await finishAtBat(page)
        await waitSaved(page)
      } finally {
        await setup.close()
      }
      const steal = await dictate(scorer, gameId, 'fullPass2')
      await steal.browser.close()
      expect(steal.reply.kind).equals('actions')
      const { reply, page, browser } = await dictate(
        scorer,
        gameId,
        'singleRunnerScored',
        false
      )
      try {
        expect(reply.kind).equals('actions')
        const types = reply.actions.map((a: any) => a.type)
        expect(types).includes('result')
        expect(types).includes('runnerMovement')
        // The runners animate on the field.
        await page.waitForFunction(
          () =>
            document.querySelector('canvas[data-field-ready="true"]') != null
        )
        await finishAtBat(page)
        await waitSaved(page)
        expect(await summary(page)).match(/^Visitors [^·]* 1 · /)
        const game = await stored(scorer, gameId)
        const single = game.plays.find(
          p => p.gumbo.result?.eventType === 'single'
        )
        expect(single?.gumbo.result.awayScore).equals(1)
      } finally {
        await browser.close()
      }
    })

    it('E2b: "number six" is the fielder wearing 6, not the shortstop', async function () {
      // scoring-game gives the third baseman jersey 6 and the shortstop 5, so
      // reading "six" as a position would charge the wrong fielder.
      const gameId = (await scoringGame()).games[0]
      const { reply, heard, page, browser } = await dictate(
        scorer,
        gameId,
        'errorByJersey',
        false
      )
      try {
        const context = String(
          heard.sent.find(f => f.kind === 'start')!.context
        )
        const third = /3B [^,]*#6 \(tag ([A-Z]{2}[0-9])\)/.exec(context)
        const short = /SS [^,]*#5 \(tag ([A-Z]{2}[0-9])\)/.exec(context)
        expect(third, context).not.equal(null)
        expect(short, context).not.equal(null)
        expect(reply.kind, JSON.stringify(reply)).equals('actions')
        const charged = reply.actions.find(
          (a: any) => a.type === 'fieldingPlay'
        )
        expect(charged?.error, JSON.stringify(reply.actions)).equals(
          idOfSlot(
            heard.sent.find(f => f.kind === 'start')! as StartFrame,
            third![1]
          )
        )
        expect(
          reply.actions.find((a: any) => a.type === 'result')?.eventType
        ).equals('field_error')
        expect(await page.$('[aria-label="Dictation question"]')).equals(null)
        await finishAtBat(page)
        await waitSaved(page)
        expect(await summary(page)).includes('0 outs')
      } finally {
        await browser.close()
      }
    })

    it('E10: a hit runs the batter and the runner at once, while the ball flies', async function () {
      const gameId = (await scoringGame()).games[0]
      await runnerOn(scorer, gameId, 'second')
      const { reply, shown, start, page, browser } = await dictateWatched(
        scorer,
        gameId,
        'singleToLeft'
      )
      try {
        expect(reply.kind, JSON.stringify(reply)).equals('actions')
        const batter = idIn(start, 'Batter')
        const runner = idIn(start, 'On second')
        const kinds = shown.map(moment => moment.presentation)
        expect(kinds).includes('hit:swing')
        expect(kinds).includes('hit:flight')
        expect(
          shown.some(
            moment =>
              moment.presentation === 'hit:flight' &&
              moment.moving.includes(batter) &&
              moment.moving.includes(runner)
          ),
          JSON.stringify(shown)
        ).equals(true)
        // Neither ran before the ball was hit.
        const contact = kinds.indexOf('hit:flight')
        expect(
          shown.slice(0, contact).some(moment => moment.moving.length > 0)
        ).equals(false)
        await finishAtBat(page)
        await waitSaved(page)
        expect(endsOf(await playOf(scorer, gameId, 'single'))).deep.equals({
          batter: '1B',
          '2B': '3B'
        })
      } finally {
        await browser.close()
      }
    })

    it('E11: a tag-up waits for the catch', async function () {
      const gameId = (await scoringGame()).games[0]
      await runnerOn(scorer, gameId, 'third')
      const { reply, shown, start, page, browser } = await dictateWatched(
        scorer,
        gameId,
        'tagUp'
      )
      try {
        expect(reply.kind, JSON.stringify(reply)).equals('actions')
        const runner = idIn(start, 'On third')
        const flying = shown.filter(moment =>
          moment.presentation.startsWith('hit:')
        )
        expect(flying.length).greaterThan(0)
        expect(flying.some(moment => moment.moving.includes(runner))).equals(
          false
        )
        const caught = shown.findIndex(
          (moment, index) =>
            index > 0 &&
            moment.presentation === 'none' &&
            shown[index - 1].presentation.startsWith('hit:')
        )
        expect(caught).greaterThan(0)
        expect(
          shown.slice(caught).some(moment => moment.moving.includes(runner)),
          JSON.stringify(shown)
        ).equals(true)
        await finishAtBat(page)
        await waitSaved(page)
        expect(await summary(page)).match(/^Visitors [^·]* 1 · /)
      } finally {
        await browser.close()
      }
    })

    it('E12: a throw-out plays its throw after the hit', async function () {
      const gameId = (await scoringGame()).games[0]
      const { reply, shown, page, browser } = await dictateWatched(
        scorer,
        gameId,
        'groundOut'
      )
      try {
        expect(reply.kind, JSON.stringify(reply)).equals('actions')
        const pictures: string[] = []
        for (const moment of shown)
          if (moment.presentation !== 'none') {
            const key = `${moment.id}|${moment.presentation}`
            if (pictures.at(-1) !== key) pictures.push(key)
          }
        expect(pictures.map(key => key.split('|')[1])).deep.equals([
          'hit:swing',
          'hit:flight',
          // An out's last throw is drawn as the tag (develop dfad1324a).
          'throw:tag'
        ])
        await waitSaved(page)
        expect(await summary(page)).includes('1 outs')
        // Credited as said: the shortstop's assist, the first baseman's out.
        const play = await playOf(scorer, gameId, 'field_out')
        expect(creditsOf(play)).deep.equals(['f_assist SS', 'f_putout 1B'])
        expect(endsOf(play)).deep.equals({ batter: 'out 1B' })
      } finally {
        await browser.close()
      }
    })

    it('E13: two dictated pitches play one after the other', async function () {
      const gameId = (await scoringGame()).games[0]
      const { reply, shown, page, browser } = await dictateWatched(
        scorer,
        gameId,
        'ballStrike'
      )
      try {
        expect(reply.actions, JSON.stringify(reply)).deep.equals([
          { type: 'pitch', call: 'B' },
          { type: 'pitch', call: 'C' }
        ])
        const pitches = new Set(
          shown
            .filter(moment => moment.presentation === 'pitch:delivery')
            .map(moment => moment.id)
        )
        // One picture each, the second straight after the first.
        expect(pitches.size).equals(2)
        expect(await summary(page)).includes('1 balls 1 strikes')
      } finally {
        await browser.close()
      }
    })

    it('E17: settings offers no model, and dictation sends the default', async function () {
      const offered = (
        (await (await fetch(`${API}/health`)).json()) as {
          dictationModels: string[]
        }
      ).dictationModels
      const model = dictationModelOf(undefined, offered)
      const gameId = (await scoringGame()).games[0]
      const browser = await launch()
      try {
        const page = await open(
          browser,
          scorer,
          gameId,
          clipFile('ballStrike').path
        )
        await page.locator('[aria-label="Open scoring menu"]').click()
        await page.locator('[aria-label="Settings"]').click()
        await page.waitForSelector('[aria-label="Toggle scoring sound"]')
        expect(
          await page.$('[role="radiogroup"][aria-label="Dictation Model"]')
        ).equals(null)
        expect(
          await page.evaluate(
            () => document.querySelectorAll('[role="radio"]').length
          )
        ).equals(0)
        // The sheet is the screen's height, and a pull on its handle closes
        // it. It slides up as it opens: measured once it is up.
        await page.waitForFunction(() => {
          const handle = document.querySelector(
            '[aria-label="Pull down to close"]'
          )
          const done = document.querySelector('[aria-label="Done"]')
          if (handle === null || done === null) return false
          return (
            handle.getBoundingClientRect().top < 40 &&
            done.getBoundingClientRect().bottom > window.innerHeight - 60
          )
        })
        const handle = (await (await page.$(
          '[aria-label="Pull down to close"]'
        ))!.boundingBox())!
        const done = (await (await page.$(
          '[aria-label="Done"]'
        ))!.boundingBox())!
        const height = await page.evaluate(() => window.innerHeight)
        expect(handle.y).lessThan(40)
        expect(done.y + done.height).greaterThan(height - 60)
        const x = handle.x + handle.width / 2
        const y = handle.y + handle.height / 2
        await page.mouse.move(x, y)
        await page.mouse.down()
        for (let step = 1; step <= 10; step++)
          await page.mouse.move(x, y + step * 30)
        await page.mouse.up()
        await page.waitForSelector('[aria-label="Done"]', { hidden: true })
        await switchOn(page)
        await hold(page)
        const reply = await answered(page)
        const start = (await heard(page)).sent.find(f => f.kind === 'start')
        expect(start?.model).equals(model)
        expect(
          (reply.actions as Array<{ call?: string }>)
            .map(action => String(action.call))
            .sort((a, b) => a.localeCompare(b)),
          JSON.stringify(reply)
        ).deep.equals(['B', 'C'])
        await waitSaved(page)
        expect(await summary(page)).includes('1 balls 1 strikes')
      } finally {
        await browser.close()
      }
    })

    it('E15: a fielder’s choice finishes itself', async function () {
      const gameId = (await scoringGame()).games[0]
      await walks(scorer, gameId, 1)
      const { reply, page, browser } = await dictateWatched(
        scorer,
        gameId,
        'fieldersChoice'
      )
      try {
        expect(reply.kind, JSON.stringify(reply)).equals('actions')
        await finishAtBat(page)
        await nothingToTap(page)
        await waitSaved(page)
        expect(await summary(page)).includes('1 outs')
        // The runner out at second, the batter on first, and no credit
        // beyond the fielder who was named.
        const play = await playOf(scorer, gameId, 'force_out')
        expect(endsOf(play)).deep.equals({ '1B': 'out 2B', batter: '1B' })
        expect(
          creditsOf(play).filter(credit => !credit.startsWith('f_fielded_ball'))
        ).deep.equals([])
      } finally {
        await browser.close()
      }
    })

    it('E16: a fielder’s choice with two runners asks which were out', async function () {
      const gameId = (await scoringGame()).games[0]
      await walks(scorer, gameId, 2)
      const browser = await launch()
      try {
        const page = await open(
          browser,
          scorer,
          gameId,
          clipFile('fieldersChoice').path,
          // A phone's window, as a scorer has it.
          { width: 390, height: 844 }
        )
        await switchOn(page)
        const stop = await startFilm(
          ctx,
          mOf(page),
          'dictation-question-motion.mp4'
        )
        await hold(page)
        const reply = await answered(page)
        // The LLM sends the play; the screen asks, in a modal, which runners
        // were out.
        expect(reply.kind, JSON.stringify(reply)).equals('actions')
        const question = '[aria-label="Dictation question"]'
        await page.waitForSelector(question)
        const box = '[aria-label="Visitor 01 out at third"]'
        await page.waitForSelector(box)
        await pause(600)
        await mOf(page).takeScreenshot({
          path: ctx.artifact('dictation-question.png')
        })
        const buttons = (await page.$$eval(
          `${question} [role="button"]`,
          nodes =>
            nodes.map(node => {
              const { top, bottom } = node.getBoundingClientRect()
              return {
                label: String(node.getAttribute('aria-label')),
                fill: getComputedStyle(node).backgroundColor,
                top,
                bottom
              }
            })
        )) as Array<{
          label: string
          fill: string
          top: number
          bottom: number
        }>
        expect(buttons.map(button => button.label)).deep.equals([
          'Record',
          'Dismiss question'
        ])
        expect(buttons[1].top - buttons[0].bottom).at.least(15.5)
        expect(buttons[1].fill).equals('rgb(102, 102, 102)')
        // A pick on and off again: Record says what it would record.
        const records = async (): Promise<string> =>
          await page.$eval('[aria-label="Record"]', node =>
            String(node.textContent)
          )
        await page.locator(box).click()
        await pause(600)
        expect(await records()).equals('Record')
        await page.locator(box).click()
        await pause(600)
        expect(await records()).equals('Record — nobody out')
        expect(
          await page.$('[aria-label="Visitor 02 out at second"]')
        ).not.equal(null)
        // Nothing else can be scored while it is open: the modal is on top
        // of Ball, and a click there does not reach it.
        const ball = await page.$eval('[aria-label="Ball"]', node => {
          const r = node.getBoundingClientRect()
          const x = r.x + r.width / 2
          const y = r.y + r.height / 2
          const top = document.elementFromPoint(x, y)
          return { x, y, covered: top == null || !node.contains(top) }
        })
        expect(ball.covered).equals(true)
        await page.mouse.click(ball.x, ball.y)
        expect(await page.$('[aria-label="Dictation question"]')).not.equal(
          null
        )
        await page.locator(box).click()
        await page.locator('[aria-label="Record"]').click()
        await page.waitForFunction(
          css => document.querySelector(css) == null,
          {},
          question
        )
        await pause(600)
        await stop()
        await finishAtBat(page)
        await nothingToTap(page)
        await waitSaved(page)
        expect(await summary(page)).includes('1 outs')
        expect(await summary(page)).includes('0 balls')
        const play = await playOf(scorer, gameId, 'force_out')
        expect(endsOf(play)).deep.equals({
          '2B': 'out 3B',
          '1B': '2B',
          batter: '1B'
        })
        // The whole sentence is one Undo step.
        const undo = await page.$eval('[aria-label^="Undo "]', n =>
          n.getAttribute('aria-label')
        )
        await page.locator(`[aria-label="${undo}"]`).click()
        await waitSaved(page)
        expect(await summary(page)).includes('0 outs')
      } finally {
        await browser.close()
      }
    })

    it('E24: a ball in play with no result asks what happened, and a press answers', async function () {
      const gameId = (await scoringGame()).games[0]
      const browser = await launch()
      try {
        const page = await open(
          browser,
          scorer,
          gameId,
          clipFile('groundBallShortstop').path,
          // A phone's window, as a scorer has it.
          { width: 390, height: 844 }
        )
        await switchOn(page)
        await hold(page)
        const reply = await answered(page)
        // The LLM sends the ball in play; the screen asks how it ended.
        expect(reply.kind, JSON.stringify(reply)).equals('actions')
        const question = '[aria-label="Dictation question"]'
        await page.waitForSelector(question)
        await page.waitForSelector('[aria-label="Dismiss question"]')
        await pause(600)
        await mOf(page).takeScreenshot({
          path: ctx.artifact('dictation-options.png')
        })
        expect(
          await page.$eval(question, node => String(node.textContent))
        ).includes('What happened on the play?')
        const options = (await page.$$eval(
          `${question} [role="button"]`,
          nodes =>
            nodes.map(node => {
              const { top, bottom } = node.getBoundingClientRect()
              const { backgroundColor, borderTopLeftRadius } =
                getComputedStyle(node)
              return {
                label: String(node.getAttribute('aria-label')),
                fill: backgroundColor,
                round: parseFloat(borderTopLeftRadius) >= (bottom - top) / 2,
                top,
                bottom
              }
            })
        )) as Array<{
          label: string
          fill: string
          round: boolean
          top: number
          bottom: number
        }>
        // Every answer and Dismiss, and no End Game.
        expect(options.map(option => option.label)).deep.equals([
          'Caught for an out',
          'Thrown out',
          "Fielder's choice",
          'Single',
          'Double',
          'Triple',
          'Home run',
          'Reached on an error',
          'Dismiss question'
        ])
        for (const [at, option] of options.entries()) {
          expect(option.fill, option.label).equals('rgb(102, 102, 102)')
          expect(option.round, `${option.label} is a pill`).equals(true)
          if (at > 0)
            expect(
              option.top - options[at - 1].bottom,
              `above ${option.label}`
            ).closeTo(16, 0.5)
        }
        await page.locator('[aria-label="Thrown out"]').click()
        await page.waitForFunction(
          css => document.querySelector(css) == null,
          {},
          question
        )
        await finishAtBat(page)
        await nothingToTap(page)
        await waitSaved(page)
        expect(await summary(page)).includes('1 outs')
        const play = await playOf(scorer, gameId, 'field_out')
        expect(endsOf(play).batter).includes('out')
      } finally {
        await browser.close()
      }
    })

    it('E18: a steal names its runner by base, or by being the only one, and a double steal goes lead first', async function () {
      for (const clip of ['heStealsThird', 'doubleSteal', 'heSteals']) {
        const gameId = (await scoringGame()).games[0]
        await walks(scorer, gameId, clip === 'heSteals' ? 1 : 2)
        const { reply, heard, page, browser } = await dictate(
          scorer,
          gameId,
          clip
        )
        try {
          expect(reply.kind, `${clip}: ${JSON.stringify(reply)}`).equals(
            'actions'
          )
          const start = heard.sent.find(f => f.kind === 'start')! as StartFrame
          const first = idIn(start, 'On first')
          const steals = Object.fromEntries(
            (reply.actions as Array<Record<string, any>>)
              .filter(action => action.type === 'baseRunning')
              .map(action => [action.runner, `${action.kind} ${action.to}`])
          )
          expect(steals, clip).deep.equals(
            clip === 'heSteals'
              ? { [first]: 'steal 2B' }
              : clip === 'heStealsThird'
                ? { [idIn(start, 'On second')]: 'steal 3B' }
                : {
                    [idIn(start, 'On second')]: 'steal 3B',
                    [first]: 'steal 2B'
                  }
          )
          // Applied, whichever order it came in: nothing refused, and the
          // Undo control reads the lead runner's steal.
          expect(await page.$('[aria-label="Dictation message"]')).equals(null)
          const undo = await page.$eval(
            '[aria-label^="Undo "]',
            node => node.textContent
          )
          expect(undo).includes(
            clip === 'heSteals' ? 'steals second' : 'steals third'
          )
          if (clip === 'doubleSteal') expect(undo).includes('steals second')
        } finally {
          await browser.close()
        }
      }
    })

    it('E19: the log has what was said on the right, what was done on the left, and Undo by voice', async function () {
      const gameId = (await scoringGame()).games[0]
      const first = await dictate(scorer, gameId, 'ball')
      try {
        expect(first.reply.kind, JSON.stringify(first.reply)).equals('actions')
        expect(first.summary).includes('1 balls')
        const styleOf = async (
          label: string
        ): Promise<{ align: string; color: string; text: string }> =>
          await first.page.$eval(`[aria-label="${label}"]`, node => {
            const style = getComputedStyle(node)
            return {
              align: style.textAlign,
              color: style.color,
              text: String(node.textContent)
            }
          })
        const said = await styleOf('Dictated text')
        expect(said.align).equals('right')
        expect(said.color).equals('rgb(255, 255, 255)')
        const done = await styleOf('Dictated play')
        expect(done).deep.include({ align: 'left', text: 'Ball' })
        expect(done.color).not.equals('rgb(255, 255, 255)')
      } finally {
        await first.browser.close()
      }
      // Undo and a new pitch in one sentence: the ball is taken back first.
      const board = async (page: Page, count: string): Promise<void> => {
        await page.waitForFunction(
          want => {
            const node = document.querySelector('[aria-label*=" balls "]')
            return (
              node != null &&
              String(node.getAttribute('aria-label')).includes(want)
            )
          },
          {},
          count
        )
      }
      const scratch = await dictate(scorer, gameId, 'scratchStrike')
      try {
        expect(scratch.reply, JSON.stringify(scratch.reply)).deep.include({
          kind: 'actions',
          undo: true
        })
        await board(scratch.page, '0 balls 1 strikes')
        const log = await scratch.page.$eval(
          '[aria-label="Dictation log"]',
          node => node.textContent
        )
        expect(log).includes('Undid Ball')
        expect(log).includes('Called strike')
        await waitSaved(scratch.page)
      } finally {
        await scratch.browser.close()
      }
      const undo = await dictate(scorer, gameId, 'undoLast')
      try {
        expect(undo.reply, JSON.stringify(undo.reply)).deep.include({
          kind: 'actions',
          actions: [],
          undo: true
        })
        await board(undo.page, '0 balls 0 strikes')
        expect(
          await undo.page.$eval(
            '[aria-label="Dictation log"]',
            node => node.textContent
          )
        ).includes('Undid Called strike')
        await waitSaved(undo.page)
        const current = (await stored(scorer, gameId)).currentPlay
        expect(
          ((current?.playEvents ?? []) as Array<Record<string, any>>).filter(
            event => event.details?.call?.code != null
          )
        ).to.have.length(0)
      } finally {
        await undo.browser.close()
      }
    })

    it('E20: where the ball went, a caught foul, a foul tip, and a throw home', async function () {
      // Where a stored ball in play went: its angle from straight away, the
      // saved coordinates being MLB's, with home at (125, 204).
      const spray = (
        play: Record<string, any>
      ): { angle: number; fair: boolean; trajectory?: string } => {
        const hit = (play.playEvents as Array<Record<string, any>>).find(
          event => event.hitData != null
        )!.hitData
        const x = Number(hit.coordinates.coordX) - 125
        const y = 204 - Number(hit.coordinates.coordY)
        return {
          angle: (Math.atan2(x, y) * 180) / Math.PI,
          fair: Math.abs(x) <= y,
          trajectory:
            hit.trajectory == null ? undefined : String(hit.trajectory)
        }
      }
      // Waited for: the play is entered a moment after the reply.
      const undoText = async (page: Page): Promise<string> =>
        String(
          await (await page.waitForSelector('[aria-label^="Undo "]'))!.evaluate(
            node => node.textContent
          )
        )
      {
        const gameId = (await scoringGame()).games[0]
        const { reply, page, browser } = await dictate(
          scorer,
          gameId,
          'singleLeftCenter'
        )
        try {
          expect(reply.kind, JSON.stringify(reply)).equals('actions')
          // "Single to left center." names no trajectory, and gets none.
          expect(await undoText(page)).includes('single to left center')
          expect(await undoText(page)).not.includes('line drive')
          await finishAtBat(page)
          await waitSaved(page)
          const hit = spray(await playOf(scorer, gameId, 'single'))
          expect(hit.angle).within(-20, -10)
          expect(hit.trajectory).equals(undefined)
        } finally {
          await browser.close()
        }
      }
      {
        const gameId = (await scoringGame()).games[0]
        const { reply, page, browser } = await dictate(
          scorer,
          gameId,
          'foulCaughtFirst'
        )
        try {
          expect(reply.kind, JSON.stringify(reply)).equals('actions')
          expect(await undoText(page)).includes('fouls out to first')
          await finishAtBat(page)
          await waitSaved(page)
          const play = await playOf(scorer, gameId, 'field_out')
          expect(play.result.description).equals('Foul ball caught')
          expect(spray(play).fair).equals(false)
        } finally {
          await browser.close()
        }
      }
      // Said with no fielder: a caught foul is the corner infielder's away
      // from the batter, a fly sent left center the center fielder's.
      for (const clip of ['foulCaught', 'flyLeftCenter']) {
        const gameId = (await scoringGame()).games[0]
        const { reply, page, browser } = await dictate(scorer, gameId, clip)
        try {
          expect(reply.kind, JSON.stringify(reply)).equals('actions')
          expect(await summary(page)).includes('1 outs')
          expect(await undoText(page)).includes(
            clip === 'foulCaught' ? 'fouls out' : 'to left center'
          )
          await finishAtBat(page)
          await waitSaved(page)
          const play = await playOf(scorer, gameId, 'field_out')
          expect(
            creditsOf(play).some(credit => credit.startsWith('f_putout'))
          ).equals(true)
          if (clip === 'flyLeftCenter')
            expect(creditsOf(play)).includes('f_putout CF')
        } finally {
          await browser.close()
        }
      }
      {
        const gameId = (await scoringGame()).games[0]
        const setup = await launch()
        try {
          const page = await open(setup, scorer, gameId)
          await tap(page, 'Called Strike')
          await tap(page, 'Called Strike')
          await waitSaved(page)
        } finally {
          await setup.close()
        }
        const {
          reply,
          summary: board,
          browser
        } = await dictate(scorer, gameId, 'foulTip')
        try {
          expect(reply.actions, JSON.stringify(reply)).deep.equals([
            { type: 'pitch', call: 'F' }
          ])
          expect(board).includes('0 balls 2 strikes 0 outs')
        } finally {
          await browser.close()
        }
      }
      {
        const gameId = (await scoringGame()).games[0]
        await runnerOn(scorer, gameId, 'third')
        const { reply, page, browser } = await dictate(
          scorer,
          gameId,
          'tagThrownHome'
        )
        try {
          expect(reply.kind, JSON.stringify(reply)).equals('actions')
          expect(await summary(page)).includes('2 outs')
          await finishAtBat(page)
          await waitSaved(page)
          const play = (await stored(scorer, gameId)).plays
            .map(each => each.gumbo)
            .at(-1)!
          const credits = creditsOf(play)
          for (const credit of ['f_putout CF', 'f_assist CF', 'f_putout C'])
            expect(credits, JSON.stringify(credits)).includes(credit)
          // Gumbo names home 4B.
          expect(endsOf(play)).deep.include({ '3B': 'out 4B' })
        } finally {
          await browser.close()
        }
      }
    })

    it('E21: a steal whose runner scored, and a caught foul with a runner tagging up', async function () {
      {
        const gameId = (await scoringGame()).games[0]
        await runnerOn(scorer, gameId, 'second')
        const { reply, page, browser } = await dictate(
          scorer,
          gameId,
          'stealScores'
        )
        try {
          expect(reply.kind, JSON.stringify(reply)).equals('actions')
          expect(await page.$('[aria-label="Dictation message"]')).equals(null)
          expect(
            await page.$eval('[aria-label^="Undo "]', node => node.textContent)
          ).includes('steals third')
          await waitSaved(page)
          // The steal is of third, and the runner then scores: no steal of
          // home from second.
          const moves = (
            ((await stored(scorer, gameId)).currentPlay?.runners ??
              []) as Array<Record<string, any>>
          ).map(
            runner =>
              `${String(runner.movement.start)}>${String(runner.movement.end ?? 'score')}`
          )
          trace(`stealScores moves ${JSON.stringify(moves)}`)
          expect(moves).includes('2B>3B')
          expect(moves.some(move => /^3B>(4B|score)$/.test(move))).equals(true)
          expect(moves.some(move => /^2B>(4B|score)$/.test(move))).equals(false)
        } finally {
          await browser.close()
        }
      }
      {
        const gameId = (await scoringGame()).games[0]
        await runnerOn(scorer, gameId, 'second')
        const { reply, page, browser } = await dictate(
          scorer,
          gameId,
          'foulPopTagThird'
        )
        // What the model sent, kept in the log: whether a fielder it was not
        // told of comes from it or from the field.
        log(`    foulPopTagThird: ${JSON.stringify(reply)}`)
        try {
          expect(reply.kind, JSON.stringify(reply)).equals('actions')
          await finishAtBat(page)
          await waitSaved(page)
          const play = await playOf(scorer, gameId, 'field_out')
          expect(play.result.description).equals('Foul ball caught')
          // Away from the batter, whatever the runner's "to third".
          const away = play.matchup?.batSide?.code === 'L' ? '3B' : '1B'
          expect(creditsOf(play)).includes(`f_putout ${away}`)
        } finally {
          await browser.close()
        }
      }
    })

    it('E22: a dictated out correction keeps the runners', async function () {
      const gameId = (await scoringGame()).games[0]
      await walks(scorer, gameId, 2)
      const browser = await launch()
      let before: Record<string, string>
      try {
        const page = await open(
          browser,
          scorer,
          gameId,
          clipFile('twoOutsFixIt').path
        )
        before = await strikesOutWithTwoOn(page)
        await switchOn(page)
        await mOf(page).takeScreenshot({
          path: ctx.artifact('one-out-runners-on.png')
        })
        await hold(page)
        const reply = await answered(page)
        trace(`twoOutsFixIt: ${JSON.stringify(reply)}`)
        expect(reply.kind, JSON.stringify(reply)).equals('actions')
        expect(reply.actions, JSON.stringify(reply)).deep.equals([
          { type: 'gameFlow', kind: 'override', outs: 2, keepBases: true }
        ])
        await outsRead(page, 2)
        await waitSaved(page)
        expect(await runnersOn(page)).deep.equals(before)
        expect(await page.$('[aria-label="Dictation message"]')).equals(null)
        await mOf(page).takeScreenshot({
          path: ctx.artifact('two-outs-runners-kept.png')
        })
      } finally {
        await browser.close()
      }
      // Opened again, the game reads the same from the server; then Undo.
      const again = await launch()
      try {
        const page = await open(again, scorer, gameId)
        await outsRead(page, 2)
        expect(await runnersOn(page)).deep.equals(before)
        await page.locator('[aria-label^="Undo "]').click()
        await outsRead(page, 1)
        await waitSaved(page)
        expect(await runnersOn(page)).deep.equals(before)
      } finally {
        await again.close()
      }
    })

    it('E23: a correction that may be a play asks which, and the answer applies', async function () {
      const gameId = (await scoringGame()).games[0]
      await walks(scorer, gameId, 2)
      const browser = await launch()
      let before: Record<string, string>
      try {
        const page = await open(
          browser,
          scorer,
          gameId,
          clipFile('scoreboardTwoOuts').path
        )
        before = await strikesOutWithTwoOn(page)
        await switchOn(page)
        await hold(page)
        const reply = await answered(page)
        trace(`scoreboardTwoOuts: ${JSON.stringify(reply)}`)
        expect(reply.kind, JSON.stringify(reply)).equals('ask')
        expect(reply.question).equals('Set the outs to two, or record a play?')
        expect(reply.options.map((o: any) => o.label)).deep.equals([
          'Set the outs to two',
          'Record the play'
        ])
        expect(await shown(page)).includes(reply.question)
        // Nothing is applied until he answers.
        expect(await summary(page)).includes('1 outs')
        await mOf(page).takeScreenshot({
          path: ctx.artifact('correction-or-play.png')
        })
        const chosen = await settled(page, reply)
        expect(chosen.kind, JSON.stringify(chosen)).equals('actions')
        expect(chosen.actions, JSON.stringify(chosen)).deep.equals([
          { type: 'gameFlow', kind: 'override', outs: 2, keepBases: true }
        ])
        await outsRead(page, 2)
        await nothingToTap(page)
        await waitSaved(page)
        expect(await runnersOn(page)).deep.equals(before)
      } finally {
        await browser.close()
      }
      // Opened again, the game reads the same from the server.
      const again = await launch()
      try {
        const page = await open(again, scorer, gameId)
        await outsRead(page, 2)
        expect(await runnersOn(page)).deep.equals(before)
        await mOf(page).takeScreenshot({
          path: ctx.artifact('outs-set-by-answer.png')
        })
      } finally {
        await again.close()
      }
    })

    it('E3: a play the rules engine refuses is shown and nothing changes', async function () {
      const gameId = (await scoringGame()).games[0]
      const { reply, page, browser } = await dictate(
        scorer,
        gameId,
        'stealThird',
        false
      )
      try {
        // The LLM sees the bases are empty and usually asks; when it sends
        // the steal anyway, the rules engine refuses it. Either way the
        // scorer is told why on screen, and nothing is applied.
        expect(await shown(page), JSON.stringify(reply))
          .is.a('string')
          .and.not.equal('')
        if (reply.kind === 'actions')
          expect(reply.actions.map((a: any) => a.type)).includes('baseRunning')
        expect(await summary(page)).includes('0 balls 0 strikes 0 outs')
        await new Promise(resolve => setTimeout(resolve, 1500))
        expect((await stored(scorer, gameId)).plays).to.have.length(0)
        expect((await stored(scorer, gameId)).currentPlay).equals(null)
      } finally {
        await browser.close()
      }
    })

    it('E3c: a sentence while a play is being drawn is refused whole, with the reason', async function () {
      const gameId = (await scoringGame()).games[0]
      const { path } = clipFile('ball')
      const browser = await launch()
      try {
        const page = await open(browser, scorer, gameId, path)
        await switchOn(page)
        // A single chosen, the fielder not yet placed.
        await tap(page, 'Swing in Play')
        await page.locator('[aria-label="Single"]').click()
        await page.waitForSelector(
          '[aria-label^="Tap or drag a player to where the ball was fielded"]'
        )
        await hold(page)
        const reply = await answered(page)
        expect(reply.kind, JSON.stringify(reply)).equals('actions')
        expect(await shown(page)).equals(
          'Finish what is on screen, then say it again'
        )
        // The ball was not applied: the screen is still asking for the fielder.
        expect(
          await page.$(
            '[aria-label^="Tap or drag a player to where the ball was fielded"]'
          )
        ).not.equal(null)
        // Nothing from the sentence was saved: the play in progress, if the
        // screen has saved it, carries no ball.
        await new Promise(resolve => setTimeout(resolve, 1500))
        const game = await stored(scorer, gameId)
        expect(game.plays).to.have.length(0)
        const balls = (game.currentPlay?.playEvents ?? []).filter(
          (event: any) => event.details?.call?.code === 'B'
        )
        expect(balls).to.have.length(0)
        expect(await summary(page)).not.match(/1 balls/)
      } finally {
        await browser.close()
      }
    })

    it('E3b: "whiffed, K" is one pitch; "beaned" is a hit by pitch; a dropped third strike is the only result strikeout', async function () {
      const fixture = await scoringGame()
      const gameId = fixture.games[0]
      const setup = await launch()
      try {
        const page = await open(setup, scorer, gameId)
        await tap(page, 'Ball')
        await tap(page, 'Called Strike')
        await tap(page, 'Swing and Miss')
        await waitSaved(page)
      } finally {
        await setup.close()
      }
      const k = await dictate(scorer, gameId, 'whiffedK')
      try {
        k.reply = await settled(k.page, k.reply)
        expect(k.reply.actions).deep.equals([{ type: 'pitch', call: 'S' }])
        // The strikeout is recorded from that pitch, and the next batter starts at 0-0.
        await finishAtBat(k.page)
        await waitSaved(k.page)
        expect(await summary(k.page)).includes('0 balls 0 strikes 1 outs')
      } finally {
        await k.browser.close()
      }
      const hbp = await dictate(scorer, gameId, 'beaned')
      try {
        hbp.reply = await settled(hbp.page, hbp.reply)
        expect(hbp.reply.actions).deep.equals([
          { type: 'result', eventType: 'hit_by_pitch' }
        ])
      } finally {
        await hbp.browser.close()
      }
      // A fresh game: two strikes, first base empty.
      const dropped = (await scoringGame()).games[0]
      const two = await launch()
      try {
        const page = await open(two, scorer, dropped)
        await tap(page, 'Called Strike')
        await tap(page, 'Called Strike')
        await waitSaved(page)
      } finally {
        await two.close()
      }
      const d3k = await dictate(scorer, dropped, 'droppedThirdStrike', false)
      try {
        // The LLM may ask whether the batter was safe; each option it offers
        // still carries the strikeout, and that is what is checked.
        d3k.reply = await settled(d3k.page, d3k.reply)
        expect(d3k.reply.kind, JSON.stringify(d3k.reply)).equals('actions')
        expect(
          d3k.reply.actions.map((a: any) => [a.type, a.eventType ?? null])
        ).deep.include(['result', 'strikeout'])
      } finally {
        await d3k.browser.close()
      }
    })

    it('E4: speech outside a hold goes nowhere', async function () {
      const gameId = (await scoringGame()).games[0]
      const { path } = clipFile('ball')
      const browser = await launch()
      try {
        const page = await open(browser, scorer, gameId, path)
        const logBefore = API_LOG == null ? '' : API_LOG.read()
        // Switched off: the clip plays into a microphone nobody opened.
        await page.waitForSelector('[aria-label="Dictation"]', {
          timeout: 30000
        })
        await play(page)
        expect((await heard(page)).sent).to.have.length(0)
        expect(
          await page.evaluate(() => (window as any).__dictation.sockets.length)
        ).equals(0)
        // Switched on, and the scorer speaks without holding the button.
        await switchOn(page)
        await play(page)
        await new Promise(resolve => setTimeout(resolve, 2000))
        const after = await heard(page)
        expect(after.sent.map(f => f.kind)).deep.equals(['keyterms'])
        expect(after.audioFrames).equals(0)
        expect(after.received).to.have.length(0)
        expect(
          await page.$('[aria-label="Dictated text"]'),
          'no transcript'
        ).equals(null)
        expect(await summary(page)).includes('0 balls 0 strikes')
        // No utterance began, so the route logged none.
        if (API_LOG != null)
          expect(API_LOG.read().slice(logBefore.length)).not.match(
            /dictation u/
          )
      } finally {
        await browser.close()
      }
    })

    it('E6: a socket that drops mid-utterance loses that utterance only', async function () {
      const gameId = (await scoringGame()).games[0]
      const { path } = clipFile('ball')
      const browser = await launch()
      try {
        const page = await open(browser, scorer, gameId, path)
        await switchOn(page)
        const button = await page.$('[aria-label="Dictation"]')
        const box = await button!.boundingBox()
        await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2)
        await page.mouse.down()
        const speaking = play(page)
        await new Promise(resolve => setTimeout(resolve, 400))
        // The socket goes mid-sentence; the hook sees the same close a server
        // that dropped it would give.
        await mOf(page).evalBrowserScript({
          script:
            "window.__dictation.sockets.forEach(socket => socket.close(4000, 'dropped')); return true"
        })
        await speaking
        await page.mouse.up()
        await page.waitForFunction(() => {
          const message = document.querySelector(
            '[aria-label="Dictation message"]'
          )
          return (
            message != null &&
            String(message.textContent).includes('connection dropped')
          )
        })
        expect(await summary(page)).includes('0 balls 0 strikes')
        expect((await stored(scorer, gameId)).plays).to.have.length(0)
        // It comes back on its own, key terms first.
        await page.waitForFunction(
          () => (window as any).__dictation.sockets.length === 2,
          { timeout: 15000 }
        )
        await ready(page)
        const keyterms = (await heard(page)).sent.filter(
          f => f.kind === 'keyterms'
        )
        expect(keyterms).to.have.length(2)
        // The next hold, on the socket it reopened, transcribes and applies.
        await hold(page)
        const reply = await answered(page)
        expect(reply.kind, JSON.stringify(reply)).equals('actions')
        expect(reply.actions).deep.equals([{ type: 'pitch', call: 'B' }])
        await waitSaved(page)
        expect(await summary(page)).includes('1 balls 0 strikes')
      } finally {
        await browser.close()
      }
    })

    it('E6b: two players with one first name make the LLM ask, and the answer applies', async function () {
      const fixture = await scoringGame()
      const gameId = fixture.games[0]
      // The first two visitors share a first name, and both walk: a sentence
      // naming only "Chase" could be about either runner.
      await sql(
        `update users set first_name = 'Chase', last_name = 'Lee', display_name = 'Chase Lee' where id = '${fixture.away[0]}'`
      )
      await sql(
        `update users set first_name = 'Chase', last_name = 'Moore', display_name = 'Chase Moore' where id = '${fixture.away[1]}'`
      )
      const setup = await launch()
      try {
        const page = await open(setup, scorer, gameId)
        for (let batter = 0; batter < 2; batter++) {
          for (let n = 0; n < 4; n++) await tap(page, 'Ball')
          await finishAtBat(page)
        }
        await waitSaved(page)
      } finally {
        await setup.close()
      }
      const plays = async (): Promise<number> =>
        (await stored(scorer, gameId)).plays.length
      const before = await plays()
      // Dismissed: nothing is applied, and the button is free again.
      const first = await dictate(scorer, gameId, 'chaseSingled', false)
      try {
        expect(first.reply.kind, JSON.stringify(first.reply)).equals('ask')
        await first.page.locator('[aria-label="Dismiss question"]').click()
        await first.page.waitForFunction(
          () =>
            document.querySelector('[aria-label="Dictation question"]') == null
        )
        expect((await heard(first.page)).sent.at(-1)?.kind).equals('dismiss')
        expect(
          await first.page.$eval(
            '[aria-label="Dictation status"]',
            n => n.textContent
          )
        ).equals('Push to talk')
        expect(await plays()).equals(before)
      } finally {
        await first.browser.close()
      }
      // Answered: the choice applies to that runner.
      const second = await dictate(scorer, gameId, 'chaseSingled', false)
      try {
        expect(second.reply.kind, JSON.stringify(second.reply)).equals('ask')
        expect(second.reply.options.length).within(2, 5)
        const labels = second.reply.options.map((o: any) => o.label).join(' ')
        expect(labels).includes('Chase')
        const choice = second.reply.options[0].label as string
        const replies = (await heard(second.page)).received.length
        await second.page.locator(`[aria-label="${choice}"]`).click()
        await second.page.waitForFunction(
          count =>
            (window as any).__dictation.received
              .slice(count)
              .some((r: any) => r.kind === 'actions' || r.kind === 'error'),
          { timeout: 120000 },
          replies
        )
        const reply = (await heard(second.page)).received.at(-1)!
        expect(reply.kind, JSON.stringify(reply)).equals('actions')
        await waitSaved(second.page)
        expect(await summary(second.page)).includes('1 outs')
      } finally {
        await second.browser.close()
      }
    })

    it('E7: a dictated half inning and a tapped one make the same game', async function () {
      const fixture = await scoringGame(2)
      const [tapped, dictated] = fixture.games
      const setup = await launch()
      try {
        const page = await open(setup, scorer, tapped)
        const field = fieldDriver(mOf(page))
        const hitTo = async (
          outcome: string,
          position: string,
          angle: number
        ): Promise<void> => {
          await tap(page, 'Swing in Play')
          if (['Ground Out', 'Ball Caught'].includes(outcome))
            await page.locator('[aria-label="Batter Out"]').click()
          await page.locator(`[aria-label="${outcome}"]`).click()
          await page.waitForSelector(
            '[aria-label^="Tap or drag a player to where the ball was fielded"]'
          )
          await placeFielder(field, position)
          await setTrajectory(field, angle)
        }
        await tap(page, 'Ball')
        await tap(page, 'Called Strike')
        await hitTo('Single', 'CF', 15)
        await finishAtBat(page)
        await tap(page, 'Called Strike')
        await tap(page, 'Swing and Miss')
        await tap(page, 'Swing and Miss')
        await finishAtBat(page)
        await hitTo('Ground Out', 'SS', -10)
        await page.waitForSelector(
          '[aria-label^="Tap or drag the next defender"]'
        )
        // The shortstop holds the ball: his throw to first.
        await frame(page)
        await frame(page)
        await placeFielder(field, '1B')
        await page.locator('[aria-label="Finish defensive play"]').click()
        await page.waitForSelector('[aria-label="Time to edit play"]', {
          timeout: 30000
        })
        await page.waitForSelector('canvas[data-field-ready="true"]')
        // The ground out takes the runner from first to second by itself
        // (develop 0e36b3ddf).
        await finishAtBat(page)
        await hitTo('Ball Caught', 'LF', 40)
        await finishAtBat(page)
        await waitSaved(page)
      } finally {
        await setup.close()
      }
      for (const clip of [
        'halfInning1',
        'halfInning2',
        'halfInning3',
        'halfInning4'
      ]) {
        const { reply, browser, page } = await dictate(scorer, dictated, clip)
        try {
          expect(reply.kind, `${clip}: ${JSON.stringify(reply)}`).equals(
            'actions'
          )
          if (clip === 'halfInning4') {
            await finishAtBat(page)
            await waitSaved(page)
          }
        } finally {
          await browser.close()
        }
      }
      const a = (await stored(scorer, tapped)).plays.map(p =>
        projection(p.gumbo)
      )
      const b = (await stored(scorer, dictated)).plays.map(p =>
        projection(p.gumbo)
      )
      expect(b).deep.equals(a)
    })

    it('E9: a half inning in one sitting, with a steal, a refusal re-dictated and an undo', async function () {
      const gameId = (await scoringGame()).games[0]
      const say = async (
        clip: string,
        expected: 'actions' | 'refused' = 'actions'
      ): Promise<string> => {
        const { reply, browser, page, summary } = await dictate(
          scorer,
          gameId,
          clip,
          expected === 'actions'
        )
        try {
          if (expected === 'refused') {
            // Refused by the rules engine, or questioned by the LLM first;
            // either way nothing is applied, and the scorer says it again.
            let message: unknown = reply.message
            if (reply.kind === 'actions')
              message = await page.$eval(
                '[aria-label="Dictation message"]',
                n => n.textContent
              )
            if (reply.kind === 'ask') {
              message = reply.question
              expect(await shown(page)).includes(String(reply.question))
              await page.locator('[aria-label="Dismiss question"]').click()
            }
            expect(message, clip).is.a('string').and.not.equal('')
          } else
            expect(reply.kind, `${clip}: ${JSON.stringify(reply)}`).equals(
              'actions'
            )
          return summary
        } finally {
          await browser.close()
        }
      }
      await say('fullPass1')
      await say('fullPass2')
      await say('fullPass3')
      const before = (await stored(scorer, gameId)).plays.length
      await say('fullPass4', 'refused')
      expect((await stored(scorer, gameId)).plays).to.have.length(before)
      await say('fullPass5')
      // The ground out again, undone as one sentence, then said once more.
      const undo = await dictate(scorer, gameId, 'fullPass6')
      try {
        const scored = (await stored(scorer, gameId)).plays.length
        const label = `Undo ${String(undo.reply.transcript)}`
        await undo.page.locator(`[aria-label="${label}"]`).click()
        await waitSaved(undo.page)
        expect((await stored(scorer, gameId)).plays.length).lessThan(scored + 1)
        expect(await summary(undo.page)).includes('1 outs')
      } finally {
        await undo.browser.close()
      }
      await say('fullPass6')
      await say('fullPass7')
      await say('fullPass8')
      const end = await say('fullPass9')
      expect(end).match(/3 outs|Bottom|bottom/)
      const game = await stored(scorer, gameId)
      const runs = game.plays.at(-1)?.gumbo.result?.awayScore
      expect(runs).equals(1)
    })
  }

  it('E5: with the LLM unreachable the transcript shows, the error names it, and tapping still works', async function () {
    needsDictation('providerDown')
    const gameId = (await scoringGame()).games[0]
    const { reply, heard, page, browser } = await dictate(
      scorer,
      gameId,
      'ball',
      false
    )
    try {
      expect(heard.received.some(r => r.kind === 'transcript')).equals(true)
      expect(reply.kind).equals('error')
      const message = await page.$eval(
        '[aria-label="Dictation message"]',
        n => n.textContent
      )
      expect(message).match(/could not be reached|answered|no answer/)
      expect(await summary(page)).includes('0 balls 0 strikes')
      await tap(page, 'Ball')
      expect(await summary(page)).includes('1 balls')
    } finally {
      await browser.close()
    }
  })

  it('E8: with dictation not configured there is no button and no socket, and tapping works', async function () {
    needsDictation('off')
    const health = (await (await fetch(`${API}/health`)).json()) as {
      dictation: boolean
    }
    expect(health.dictation).equals(false)
    // Signed in, so a refusal can only mean there is no route to refuse it.
    const status = await new Promise<number>(resolve => {
      const socket = new NodeSocket(API.replace(/^http/, 'ws') + '/dictation', {
        headers: { authorization: `Bearer ${scorer}` }
      })
      socket.on('open', () => {
        socket.close()
        resolve(101)
      })
      socket.on('unexpected-response', (_request, response) => {
        resolve(response.statusCode ?? 0)
      })
      socket.on('error', () => undefined)
    })
    expect(status).equals(404)
    const gameId = (await scoringGame()).games[0]
    const browser = await launch()
    try {
      const page = await open(browser, scorer, gameId)
      await tap(page, 'Ball')
      await new Promise(resolve => setTimeout(resolve, 1000))
      expect(await page.$('[aria-label="Dictation"]')).equals(null)
      expect(await summary(page)).includes('1 balls')
    } finally {
      await browser.close()
    }
  })
  return suite
}

const TITLES = [
  'E1: one dictated pitch moves the count and writes no play',
  'E1s: holding Space dictates, even with the field focused',
  'E2: a single with a runner scoring arrives in one reply, animates and posts',
  'E2b: "number six" is the fielder wearing 6, not the shortstop',
  'E10: a hit runs the batter and the runner at once, while the ball flies',
  'E11: a tag-up waits for the catch',
  'E12: a throw-out plays its throw after the hit',
  'E13: two dictated pitches play one after the other',
  'E17: settings offers no model, and dictation sends the default',
  'E15: a fielder’s choice finishes itself',
  'E16: a fielder’s choice with two runners asks which were out',
  'E18: a steal names its runner by base, or by being the only one, and a double steal goes lead first',
  'E19: the log has what was said on the right, what was done on the left, and Undo by voice',
  'E20: where the ball went, a caught foul, a foul tip, and a throw home',
  'E21: a steal whose runner scored, and a caught foul with a runner tagging up',
  'E22: a dictated out correction keeps the runners',
  'E23: a correction that may be a play asks which, and the answer applies',
  'E24: a ball in play with no result asks what happened, and a press answers',
  'E3: a play the rules engine refuses is shown and nothing changes',
  'E3c: a sentence while a play is being drawn is refused whole, with the reason',
  'E3b: "whiffed, K" is one pitch; "beaned" is a hit by pitch; a dropped third strike is the only result strikeout',
  'E4: speech outside a hold goes nowhere',
  'E6: a socket that drops mid-utterance loses that utterance only',
  'E6b: two players with one first name make the LLM ask, and the answer applies',
  'E7: a dictated half inning and a tapped one make the same game',
  'E9: a half inning in one sitting, with a steal, a refusal re-dictated and an undo',
  'E5: with the LLM unreachable the transcript shows, the error names it, and tapping still works',
  'E8: with dictation not configured there is no button and no socket, and tapping works'
]

export default defineHarness({
  id: 'scoring/dictation/pipeline',
  title:
    'Dictated pitches and plays reach the server through the real recogniser and model',
  kind: 'e2e',
  covers: [
    'src/app/scoring/DictationButton.tsx',
    'src/app/scoring/dictationHook.ts',
    'src/app/scoring/dictationSocket.ts',
    'src/app/scoring/dictatedCompletion.ts',
    'src/server/dictation/route.ts',
    'src/server/dictation/interpreter.ts',
    'src/server/dictation/gameCorrection.ts',
    'src/server/dictation/stt.ts'
  ],
  stack: 'isolated',
  fixtures: ['scoring-game'],
  exclusive: false,
  surfaces: {
    // The scoring screen draws in 3D: a Mason browser with a GPU.
    'web-chromium': {
      devices: [],
      browser: { role: 'browser', needs: ['gpu'] }
    }
  },
  // The stack's real recogniser and LLM hear the clips.
  services: ['real-dictation'],
  apps: [],
  secrets: ['speech'],
  costUsd: 1,
  minutes: 40,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: Object.fromEntries(
    TITLES.map(title => {
      const name = scenarioOf(title)
      return [
        name,
        async ctx => {
          const suite = pipeline(ctx)
          expect([...suite.tests.keys()], 'the suite runs this test').includes(
            name
          )
          try {
            for (const step of suite.befores) await step()
            await suite.tests.get(name)!()
          } finally {
            writeFileSync(
              ctx.artifact('dictation.log'),
              suite.lines.join('\n') + '\n'
            )
          }
        }
      ]
    })
  )
})

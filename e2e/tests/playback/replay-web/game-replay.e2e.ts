import assert from 'node:assert/strict'
import { AsyncLocalStorage } from 'node:async_hooks'
import { renameSync } from 'node:fs'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { BASES, CATCHER_SPOT } from '../../../../src/app/field/fieldModel'
import {
  CHEER_GAIN,
  CROWD_IDLE_GAIN
} from '../../../../src/app/replay/crowdCheer'
import { stepHalfEnds } from '../../../../src/app/replay/replayGaps'
import { TeamStationClient } from '../../../../src/common/api'
import { narrateTimeline } from '../../../../src/common/replay/narration'
import {
  replayContextOf,
  replayTimelineOf
} from '../../../../src/common/replay/replayTimeline'
import type { ScoringAction } from '../../../../src/common/scoring/actions'
import type { GameState } from '../../../../src/common/scoring/state'
import type { FixtureManifest } from '../../../core/fixtures'
import { eventually } from '../../../core/readback'
import { BlockedError } from '../../../core/result'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import { clipAudio, joinAudio, recordScreen } from '../../../core/video'
import { clearSignInLimits } from '../../../rigs/coach/coachApp'
import { SESSION_COOKIE, tokenOf } from '../../../rigs/eventWeb'
import {
  atRest,
  emptySpots,
  expectRunHome,
  maestroDriver,
  placeFielder,
  runnerAt,
  setTrajectory,
  watchFielder
} from '../../../rigs/fieldPointer'
import { stackControl } from '../../../rigs/media/stackSpace'
import { scriptLiteral } from '../../../rigs/pageScript'
import { fieldDriver } from '../../../rigs/scoring/scoringPage'
import { EMBLEMS } from '../../../rigs/tessWeb'
import { scoreWith } from '../../scoring/runners/scoringWorld'

/**
 * The replay in a browser at a phone's size (and a tablet's and a desktop's
 * where a scenario says), on the stack's web build, against the
 * `replay-league` world: the replay fixture's game final, in progress,
 * imported then scored and imported whole, and the rally game, with a
 * division member, a league member and the home side's scorer to sign in as.
 *
 * - `hero-button`: the game hero's Live / Replay button. None on the game
 *   that has not started; a pulsing red "Live" on the game in progress and a
 *   green "Replay" on the final game, each centred as the hero's last row,
 *   a section pill's height, with no Live or Replay pill and no inline live
 *   label beside it, and a tap opens the replay; the home hero unchanged
 *   (its live label, no button); an outsider's and a signed-out viewer's tap
 *   opens the membership sheet (Request membership, Log in / Sign up), and
 *   neither opens the replay by its address.
 * - `replay`: the final game's replay from its hero's button: the controls, the
 *   pitch pacing (each pitch held for the server's pitch delay, which its
 *   health reports), the first home run, pause and play, the box score's
 *   pitchers, the X, and the imported game's own replay.
 *   `wide-window`: the replay on a wide window, the box score beside it.
 * - `announcer`, `live-announcer`, `final-announcer`, `rewind-announcer`,
 *   `scorers`: the announcer (the server's `speech`); blocked on a stack
 *   whose health says it has no narration. `no-announcer` is the opposite:
 *   with no speech, the volume button asks for no sentence, of the page or
 *   of the server.
 * - `live`: a division member follows the game in progress from its hero's Live button
 *   while the scorer, in a second browser, plays on, through the viewer's
 *   pause and 30 s offline, then ends the game.
 * - `controls`, `board`: where the replay's controls, card, deck and box
 *   score sit at four window sizes, and the field scoreboard's pictures.
 * - `rewind`, `rewind-live`: rewind in the final game's replay and in the
 *   game in progress.
 * - `live-in-play`: nothing on the viewer's card until the scorer places
 *   the ball.
 * - `live-caught-stealing`: the scorer's own session puts a runner out
 *   stealing second, the catcher's throw taken on the bag by the second
 *   baseman. The viewer sees him run back to his place once the throw has
 *   been shown, and every fielder in his own after the next Ball.
 * - `crowd`: the idle crowd's two copies crossfading at equal power, the
 *   cheers at gains rising with the play, pause pausing them.
 *
 * Every step on a page is a maestro-d command or a script maestro-d runs in
 * it; recordings are maestro-d's. What each scenario wrote by hand before
 * (its log, its pictures, the served audio) is in the run directory.
 */

// The browser's maestro-d device, as the web platform answers it.
type Device = any

interface Run {
  ctx: HarnessContext
  world: FixtureManifest
  sessions: Map<Device, WebSession>
}

/**
 * Each scenario's own run. The runner loads this module once and may run
 * several of its scenarios at once, so nothing a scenario holds may live in
 * module state.
 */
const runs = new AsyncLocalStorage<Run>()

/** The scenario running now; set by `scenario` below for its whole run. */
function run(): Run {
  const current = runs.getStore()
  if (current == null) throw new Error('no replay scenario is running')
  return current
}

/** The world's games, by what each one is. */
const worldGame = (
  key:
    | 'finalGame'
    | 'inProgressGame'
    | 'importedGame'
    | 'rallyGame'
    | 'importedThenScoredGame'
    | 'notStartedGame'
): string => run().world.ids[key]
/** The world's people, by role. */
const LEAGUE = 'league'
const DIVISION = 'division'
const SCORER = 'scorer'
const OUTSIDER = 'outsider'
/** The phase the legacy proving runs called `after`: this checkout. */
const PHASE: string = 'after'

const webOrigin = (): string => run().ctx.stack.origin.replace(/\/+$/, '')
const apiBase = (): string => `${webOrigin()}/api/v1`
const artifactsDir = (): string => run().ctx.runDir

/** A session token for one of the world's people. */
async function tokenFor(role: string): Promise<string> {
  const account = run().world.accounts[role]
  assert.ok(account != null, `the world has no ${role}`)
  return await tokenOf(run().ctx, account)
}

/** The stack's health: its pitch delay and whether it narrates. */
async function health(): Promise<{
  narration: boolean
  replayPitchSec: number
}> {
  const answer = await fetch(`${apiBase()}/health`)
  assert.equal(answer.status, 200, 'the API is not healthy')
  return (await answer.json()) as { narration: boolean; replayPitchSec: number }
}

/** How long the replay holds each pitch, as the stack's server sets it. */
async function pitchMsOf(): Promise<number> {
  return (await health()).replayPitchSec * 1000
}

/** The services the stack's handle says it supplies, when it has a handle. */
function stackServices(): string[] | undefined {
  const services = run().ctx.stack.attached?.services
  return Array.isArray(services)
    ? services.filter((name): name is string => typeof name === 'string')
    : undefined
}

/**
 * The announcer reads its sentences only on a server with `speech`. Health's
 * `narration` says only that the server has a key to speak with, and the
 * server falls back to dictation's key when `speech` has none
 * (src/server/replay/speech.ts). On a stack whose dictation is the
 * stand-ins' (`dictation-model`), that key is their placeholder and the
 * sentences go to xAI's text to speech with it, which no stand-in answers:
 * every narration is a 503. The real voice is on a stack brought up with
 * `real-dictation`, as the legacy module's server had `speech` set.
 */
async function needsNarration(): Promise<void> {
  if (!(await health()).narration) {
    throw new BlockedError(
      "the stack's API has no `speech` (the replay announcer's text to speech) configured, so it narrates nothing"
    )
  }
  const services = stackServices()
  if (
    services?.includes('dictation-model') === true &&
    !services.includes('real-dictation')
  ) {
    throw new BlockedError(
      "the stack's `speech` key is the dictation stand-ins' placeholder (dictation-model) and no stand-in answers text to speech, so every narration is a 503: the announcer needs a stack with real-dictation or a text to speech stand-in"
    )
  }
}

/** A browser of this run at `size`, which plays H.264 and AAC. */
async function attachWeb(size = '402x874', _name = 'web'): Promise<Device> {
  const [width, height] = size.split('x').map(Number)
  const session = await run().ctx.browser({ width, height }, { h264: true })
  run().sessions.set(session.m, session)
  return session.m
}

async function closeWeb(m: Device): Promise<void> {
  const session = run().sessions.get(m)
  run().sessions.delete(m)
  await (session?.close() ?? m?.detach())
}

/** Signs the page in as one of the world's people, with its session cookie. */
async function signInWeb(m: Device, role: string): Promise<void> {
  await m.openBrowser({ url: webOrigin() })
  await m.setCookies({
    cookies: [
      {
        name: SESSION_COOKIE,
        value: await tokenFor(role),
        domain: new URL(webOrigin()).hostname,
        path: '/'
      }
    ]
  })
}

/** The screen, kept in the run directory as `<name>.png`. */
async function shot(m: Device, name: string): Promise<string> {
  const path = run().ctx.artifact(`${name}.png`)
  await writeFile(path, await m.screenshot())
  return path
}

interface Recorder {
  stop: (path: string) => Promise<void>
}

/** A maestro-d recording of the page from now until `stop`, kept at its path. */
function startRecorder(m: Device): Recorder {
  const name = `recording-${Date.now()}`
  let release = (): void => undefined
  const gate = new Promise<void>(resolve => {
    release = resolve
  })
  const done = recordScreen(m, artifactsDir(), name, async () => {
    await gate
  })
  // A recording that never started fails the stop, not the run before it.
  done.catch(() => undefined)
  return {
    async stop(path) {
      release()
      const { file } = await done
      if (file !== path) renameSync(file, path)
    }
  }
}

const wait = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

/** A script's JSON result, whatever envelope the daemon wraps it in. */
async function evalJson<T>(m: Device, body: string): Promise<T> {
  const result = await m.evalBrowserScript({
    script: `return '<<' + JSON.stringify((() => { ${body} })()) + '>>'`
  })
  let text = JSON.stringify(result)
  // Unwrap however many times the result was encoded as a string.
  while (!/<<(.*)>>/s.test(text) || text.includes('\\"')) {
    const inner = /"<<(.*)>>"/s.exec(text)
    if (inner == null) break
    text = JSON.parse(`"<<${inner[1]}>>"`) as string
  }
  const match = /<<(.*)>>/s.exec(text)
  assert.ok(match != null, `no result in ${text.slice(0, 200)}`)
  return JSON.parse(match[1]) as T
}

/**
 * What the card says now, as a page expression: its newest line, the
 * sentence or the rewind's words, then the detail below the words. The
 * lines said before it stay above in the words area, and are not read.
 */
const CARD_TEXT = `((document.querySelector('[data-testid="replay-play-card-line"]')?.textContent ?? '') + (document.querySelector('[data-testid="replay-play-card-detail"]')?.textContent ?? ''))`

/** Logs every change of the card's text in the page, with its time. */
const CARD_LOG = `
  if (!window.__cards) {
    window.__cards = [];
    let last = null;
    const read = () => {
      const text = ${CARD_TEXT};
      if (text !== last) { last = text; window.__cards.push({ t: Date.now(), text }); }
    };
    new MutationObserver(read).observe(document.body, { subtree: true, childList: true, characterData: true });
    read();
  }
  return true;
`

const CARD = CARD_TEXT

/**
 * The card's first words, and the box score as they show, waited for in the
 * page: "Play ball!" shows for two seconds, which one look after another from
 * here can miss on a slow machine. Answers at once when the card has words,
 * and waits up to 15 s for them.
 */
const FIRST_CARD = (press = false): string => `
  return JSON.stringify(await new Promise(resolve => {
    const read = () => ${CARD};
    const box = () => document.querySelector('[data-testid="replay-box-score"]')?.textContent ?? '';
    // With \`press\`, the rewind is pressed in the same moment, at "Play ball!".
    const answer = () => {
      const card = read(), at = Date.now();
      if (${scriptLiteral(press)} && card.startsWith('Play ball!'))
        document.querySelector('[data-testid="replay-rewind"]').click();
      return { card, box: box(), at };
    };
    if (read() !== '') return resolve(answer());
    const observer = new MutationObserver(() => {
      if (read() === '') return;
      observer.disconnect();
      resolve(answer());
    });
    observer.observe(document.body, { subtree: true, childList: true, characterData: true });
    setTimeout(() => { observer.disconnect(); resolve(answer()); }, 15000);
  }));
`

async function firstCard(
  m: Device,
  press = false
): Promise<{ card: string; box: string; at: number }> {
  const result = (await m.evalBrowserScript({ script: FIRST_CARD(press) })) as {
    data?: unknown
  }
  return typeof result.data === 'string'
    ? (JSON.parse(result.data) as { card: string; box: string; at: number })
    : { card: '', box: '', at: 0 }
}

/**
 * Opens a game's page at its top. `steadyHero` is for the hero goldens alone
 * (`STEADY_HERO_DATE`): every other scenario sees the hero's date and time
 * wrap as the app draws them.
 */
async function openGame(
  m: Device,
  gameId: string,
  { steadyHero = false }: { steadyHero?: boolean } = {}
): Promise<void> {
  await m.openBrowser({ url: `${webOrigin()}/games/${gameId}` })
  await m.assertVisible({ text: 'Box score', timeout: 20000 })
  if (steadyHero) await m.evalBrowserScript({ script: STEADY_HERO_DATE })
  await m.evalBrowserScript({ script: 'window.scrollTo(0, 0)' })
}

/** The labels of the game page's section pills, in order. */
async function pillLabels(m: Device): Promise<string[]> {
  return await evalJson<string[]>(
    m,
    `
      const row = document.querySelector('[aria-label="Game sections"]');
      if (!row) throw new Error('No game section pills');
      return [...row.querySelectorAll('[role="tab"], [role="button"]')]
        .map(node => node.textContent.trim()).filter(Boolean);
    `
  )
}

/** Asserts the game's section pills hold neither Live nor Replay. */
async function noReplayPill(m: Device, what: string): Promise<string[]> {
  const labels = await pillLabels(m)
  assert.ok(labels.length >= 1, `${what}: no section pills read`)
  for (const label of ['Live', 'Replay'])
    assert.ok(!labels.includes(label), `${what}: pills ${labels.join(', ')}`)
  return labels
}

interface Box {
  top: number
  bottom: number
  left: number
  right: number
  height: number
  width: number
}

/** The hero's Live / Replay button as the page draws it. */
interface HeroRead {
  label: string
  background: string
  color: string
  face: Box
  card: Box
  actions: Box | null
  pill: Box | null
  inHero: boolean
  lastRow: boolean
  liveNow: boolean
}

/**
 * The hero's Live / Replay button as the page draws it: its label, fill and
 * label colour, the pill face's rectangle beside the card's, the actions
 * row's and a "Game sections" pill's, and whether the hero still has its
 * inline live label. Null with no button.
 */
async function heroButton(m: Device): Promise<HeroRead | null> {
  return await evalJson<HeroRead | null>(
    m,
    `
      const box = node => {
        if (!node) return null;
        const r = node.getBoundingClientRect();
        return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, height: r.height, width: r.width };
      };
      const button = document.querySelector('[data-testid="game-hero-replay"]');
      if (!button) return null;
      const face = button.querySelector('[data-testid="settings-pill-tab"]');
      const label = [...face.querySelectorAll('*')].find(node => node.children.length === 0 && node.textContent.trim() !== '');
      const card = document.querySelector('[data-testid="event-hero"]');
      const row = document.querySelector('[data-testid="game-hero-replay-row"]');
      return {
        label: button.textContent.trim(),
        background: getComputedStyle(face).backgroundColor,
        color: getComputedStyle(label).color,
        face: box(face),
        card: box(card),
        actions: box(card && card.querySelector('[data-testid="game-hero-actions"]')),
        pill: box(document.querySelector('[aria-label="Game sections"] [data-testid="glass-tab-pill"]')),
        inHero: card != null && card.contains(button),
        lastRow: card != null && row != null && card.lastElementChild === row,
        liveNow: card != null && card.querySelector('[aria-label="Live now"]') != null
      };
    `
  )
}

/** The theme's liveActionColor and replayActionColor (`src/app/theme/tsBallpark.ts`). */
const HERO_FILL = { Live: 'rgb(210, 43, 43)', Replay: 'rgb(46, 125, 50)' }

/**
 * The hero's button reads `label` in its tone, white on the fill, centred
 * in the card's last row, below its actions, a section pill's height, and
 * the hero has no inline live label beside it. Answers what it read.
 */
async function heroButtonPlaced(
  m: Device,
  what: string,
  label: 'Live' | 'Replay'
): Promise<HeroRead> {
  const read = await heroButton(m)
  assert.ok(read != null, `${what}: no game-hero-replay`)
  assert.equal(read.label, label, `${what}: label`)
  assert.equal(read.background, HERO_FILL[label], `${what}: fill`)
  assert.equal(read.color, 'rgb(255, 255, 255)', `${what}: label colour`)
  assert.ok(read.inHero, `${what}: not in the hero`)
  assert.ok(read.lastRow, `${what}: not the hero's last row`)
  const centre = (read.face.left + read.face.right) / 2
  const cardCentre = (read.card.left + read.card.right) / 2
  assert.ok(
    Math.abs(centre - cardCentre) <= 2,
    `${what}: centre ${centre} against the card's ${cardCentre}`
  )
  assert.ok(read.face.bottom <= read.card.bottom, `${what}: below the card`)
  if (read.actions != null)
    assert.ok(
      read.face.top >= read.actions.bottom,
      `${what}: above the actions`
    )
  assert.ok(read.pill != null, `${what}: no section pill to compare`)
  assert.ok(
    Math.abs(read.face.height - read.pill.height) <= 0.5,
    `${what}: height ${read.face.height} against a pill's ${read.pill.height}`
  )
  assert.ok(!read.liveNow, `${what}: an inline live label on the hero`)
  return read
}

/**
 * Opens the replay from the game hero's Live / Replay button, as a member
 * comes to it: the section pills offer neither. It returns as the replay
 * mounts, with no further look at the page: "Play ball!" shows for two
 * seconds from then, and a caller reading it must have them. The hero
 * button scenario checks the address the tap opened afterwards.
 */
async function tapHeroReplay(
  m: Device,
  label: 'Live' | 'Replay'
): Promise<void> {
  await m.assertVisible({ id: 'game-hero-replay', timeout: 20000 })
  await noReplayPill(m, label)
  const read = await heroButton(m)
  assert.equal(read?.label, label, `the hero's button reads ${read?.label}`)
  await m.tapOn({ id: 'game-hero-replay' })
  await m.assertVisible({ id: 'game-replay', timeout: 20000 })
}

/** Opens the replay from the hero's button, and checks the address it opened. */
async function tapHeroReplayAt(
  m: Device,
  gameId: string,
  label: 'Live' | 'Replay'
): Promise<string> {
  await tapHeroReplay(m, label)
  const path = await pathname(m)
  assert.equal(path, `/games/${gameId}/replay`)
  return path
}

/**
 * Waits until the hero's button takes a tap: while the session is being
 * restored it is drawn disabled, and a tap then does nothing.
 */
async function heroButtonEnabled(m: Device): Promise<void> {
  await eventually(async () => {
    const disabled = await evalJson<string | null>(
      m,
      `const button = document.querySelector('[data-testid="game-hero-replay"]'); return button == null ? 'missing' : (button.getAttribute('aria-disabled') ?? '')`
    )
    assert.ok(
      disabled !== 'true' && disabled !== 'missing',
      `the hero's button is ${disabled === 'missing' ? 'not drawn' : 'disabled'}`
    )
  }, 20000)
}

async function pathname(m: Device): Promise<string> {
  return await evalJson<string>(m, 'return location.pathname')
}

/**
 * The button's opacity every 100 ms for three seconds, read in the page:
 * the pulse's own measure, not a wait.
 */
async function opacitySamples(m: Device): Promise<number[]> {
  const result = (await m.evalBrowserScript({
    script: `
      return JSON.stringify(await new Promise(resolve => {
        const samples = [];
        const read = () => Number(getComputedStyle(document.querySelector('[data-testid="game-hero-replay"]').parentElement).opacity);
        const timer = setInterval(() => {
          samples.push(read());
          if (samples.length >= 30) { clearInterval(timer); resolve(samples); }
        }, 100);
      }));
    `
  })) as { data?: unknown }
  assert.equal(typeof result.data, 'string', 'no opacity samples')
  return JSON.parse(result.data as string) as number[]
}

/**
 * Waits until the membership sheet has stopped moving: it slides up over a
 * fading scrim, and a picture of it mid-slide is no picture of it.
 */
async function sheetSettled(m: Device): Promise<void> {
  let last = ''
  await eventually(async () => {
    const now = await evalJson<string>(
      m,
      `
        const offer = [...document.querySelectorAll('*')].find(node => node.children.length === 0 && node.textContent.includes('to watch this game live or its replay'));
        if (!offer) return '';
        let node = offer, frame = [];
        for (let i = 0; node && i < 8; i++, node = node.parentElement) {
          const r = node.getBoundingClientRect();
          frame.push(Math.round(r.top), getComputedStyle(node).opacity);
        }
        return frame.join(',');
      `
    )
    const same = now !== '' && now === last
    last = now
    assert.ok(same, 'the membership sheet is still moving')
  }, 10000)
}

/** The game page's date and time, which follow the world's seeding. */
const HERO_MASK = [{ id: 'event-hero-date' }, { id: 'event-hero-time' }]

/**
 * A hero golden: the date and time masked, the team emblems and the account
 * picture too (their colours follow the world's ids, fresh each run), and
 * `mask` beside them.
 */
const heroGolden = (
  mask: Array<Record<string, unknown>> = []
): { mask: Array<Record<string, unknown>> } => ({
  mask: [...HERO_MASK, ...EMBLEMS, ...mask]
})

/**
 * Draws the hero's date and time on one line each. The world's games are set
 * from the hour it is seeded, so a game's time runs over one line or two (a
 * game that crosses midnight names both days); masked, the text is not
 * compared, but a second line would move everything below it.
 */
const STEADY_HERO_DATE = `
  const style = document.createElement('style');
  style.textContent = '[data-testid="event-hero-date"], [data-testid="event-hero-time"] { white-space: nowrap !important; overflow: hidden !important; }';
  document.head.appendChild(style);
  return '';
`

/** The membership sheet's words for the live game and its replay. */
const REPLAY_SHEET =
  'You need to be a member of one of the teams to watch this game live or its replay.'

/**
 * The game hero's Live / Replay button, as members, a non-member and the
 * signed out see it, at a phone's size:
 *
 * - the game that has not started: no button, and no Live or Replay pill;
 * - the game in progress: a pulsing red "Live", white on its fill, centred
 *   as the hero's last row, a section pill's height, with no inline live
 *   label beside it; a tap opens its live replay;
 * - the final game: a green "Replay", placed the same; a tap opens it;
 * - home: the hero is the game in progress, the newest played game, with
 *   its live label and no button, as before;
 * - an outsider: the button, whose tap opens the membership sheet offering
 *   Request membership, and the replay's address refused;
 * - signed out: the button, whose tap opens the sheet offering Log in /
 *   Sign up, and the replay's address asking for a sign-in.
 */
async function heroButtonScenario(): Promise<void> {
  const { ctx } = run()
  const log: string[] = ['# playback/replay-web/game-replay#hero-button']
  const note = (line: string): void => {
    log.push(line)
    console.log(line)
  }
  const describe = (what: string, read: HeroRead | null): void => {
    note(
      read == null
        ? `${what}: no game-hero-replay`
        : `${what}: label ${read.label}, fill ${read.background}, label colour ${read.color}, face ${JSON.stringify(read.face)}, card ${JSON.stringify(read.card)}, actions ${JSON.stringify(read.actions)}, section pill ${JSON.stringify(read.pill)}, last row ${read.lastRow}, inline live label ${read.liveNow}`
    )
  }
  const notStarted = worldGame('notStartedGame')
  const live = worldGame('inProgressGame')
  const final = worldGame('finalGame')

  const m = await attachWeb()
  await m.openBrowser({ url: `${webOrigin()}/` })
  await ctx.signIn(LEAGUE, m)

  // 1. The game that has not started: no button, no Live or Replay pill.
  await openGame(m, notStarted, { steadyHero: true })
  await ctx.checkpoint(
    'game-not-started',
    {
      expect: [{ id: 'event-hero' }, { id: 'game-hero-replay', absent: true }],
      readBack: async () => {
        describe('not started', await heroButton(m))
        note(
          `not started: pills ${(await noReplayPill(m, 'not started')).join(', ')}`
        )
      },
      // Its Info tab's map draws tiles from the network as they come.
      golden: heroGolden([{ id: 'event-location-map' }])
    },
    m
  )
  await shot(m, 'game-notStarted-after')

  // 2. The game in progress: the pulsing red Live button.
  await openGame(m, live, { steadyHero: true })
  await ctx.checkpoint(
    'game-live',
    {
      expect: [{ id: 'game-hero-replay' }, { text: 'Live' }],
      readBack: async () => {
        describe('live', await heroButtonPlaced(m, 'live', 'Live'))
        note(`live: pills ${(await noReplayPill(m, 'live')).join(', ')}`)
      },
      // The button's opacity follows the pulse: its pixels are the samples'.
      golden: heroGolden([{ id: 'game-hero-replay' }])
    },
    m
  )
  await shot(m, 'game-live-after')
  let samples: number[] = []
  const { file } = await recordScreen(
    m,
    artifactsDir(),
    'game-live-pulse',
    async () => {
      samples = await opacitySamples(m)
    }
  )
  renameSync(file, join(artifactsDir(), 'game-live-pulse-after.mp4'))
  note(`live: opacity every 100 ms: ${samples.join(', ')}`)
  assert.ok(
    samples.some(value => value < 0.8),
    'live: the button never dimmed'
  )
  assert.ok(
    samples.some(value => value > 0.99),
    'live: the button never came back to full'
  )
  note(`live: the tap opened ${await tapHeroReplayAt(m, live, 'Live')}`)

  // 3. The final game: the green Replay button.
  await openGame(m, final, { steadyHero: true })
  await ctx.checkpoint(
    'game-final',
    {
      expect: [{ id: 'game-hero-replay' }, { text: 'Replay' }],
      readBack: async () => {
        describe('final', await heroButtonPlaced(m, 'final', 'Replay'))
        note(`final: pills ${(await noReplayPill(m, 'final')).join(', ')}`)
      },
      golden: heroGolden()
    },
    m
  )
  await shot(m, 'game-final-after')
  note(`final: the tap opened ${await tapHeroReplayAt(m, final, 'Replay')}`)

  // 4. Home: the newest played game, the one in progress, as before: its
  // inline live label, and no button.
  await m.openBrowser({ url: `${webOrigin()}/` })
  await ctx.checkpoint(
    'home-hero',
    {
      expect: [{ text: 'Live now' }, { id: 'game-hero-replay', absent: true }],
      readBack: async () => {
        // The card under "Recent game" itself: the game in progress, its
        // teams and score, with its inline live label and no button.
        const game = await new TeamStationClient({
          baseUrl: apiBase(),
          token: await tokenFor(LEAGUE)
        }).game(live)
        const card = await evalJson<{
          text: string
          liveNow: boolean
          button: boolean
        } | null>(
          m,
          `
            const header = [...document.querySelectorAll('*')].find(node => node.children.length === 0 && /^recent game$/i.test(node.textContent.trim()));
            // Up to the section: the first ancestor that holds the card's own
            // Box Score button, and so nothing of the next section.
            let section = header;
            while (section && !/Box Score/.test(section.textContent)) section = section.parentElement;
            if (!section || section === document.body) return null;
            return {
              text: section.textContent,
              liveNow: section.querySelector('[aria-label="Live now"]') != null,
              button: section.querySelector('[data-testid="game-hero-replay"]') != null
            };
          `
        )
        assert.ok(card != null, 'home: no Recent game card')
        note(
          `home: the Recent game card reads ${game.awayTeamName} ${game.awayScore}, ${game.homeTeamName} ${game.homeScore}; inline live label ${card.liveNow}, button ${card.button}`
        )
        assert.ok(card.liveNow, 'home: no inline live label on the card')
        assert.ok(!card.button, 'home: a Live / Replay button on the card')
        for (const part of [
          game.awayTeamName,
          game.homeTeamName,
          String(game.awayScore),
          String(game.homeScore)
        ])
          assert.ok(
            card.text.includes(part),
            `home: the card does not show ${part}: ${card.text}`
          )
        assert.notEqual(
          game.awayScore,
          null,
          'home: the live game has no score'
        )
      }
    },
    m
  )
  await shot(m, 'home-hero-after')
  await closeWeb(m)

  // 5. An outsider, in no team of the game's: the button opens the sheet.
  const outsider = await attachWeb()
  await outsider.openBrowser({ url: `${webOrigin()}/` })
  await ctx.signIn(OUTSIDER, outsider)
  await openGame(outsider, final, { steadyHero: true })
  const outsiderRead = await heroButton(outsider)
  describe('outsider final', outsiderRead)
  assert.equal(outsiderRead?.label, 'Replay', 'outsider: no Replay button')
  await heroButtonEnabled(outsider)
  await outsider.tapOn({ id: 'game-hero-replay' })
  await outsider.assertVisible({ text: REPLAY_SHEET, timeout: 10000 })
  await sheetSettled(outsider)
  await ctx.checkpoint(
    'membership-outsider',
    {
      expect: [
        { text: REPLAY_SHEET },
        { text: 'Request membership' },
        { id: 'game-replay', absent: true }
      ],
      readBack: async () => {
        assert.equal(await pathname(outsider), `/games/${final}`)
      },
      golden: heroGolden()
    },
    outsider
  )
  note('outsider: the replay sheet, offering Request membership')
  await shot(outsider, 'membership-outsider-after')
  // The replay's address by link: refused, the game shows.
  await outsider.openBrowser({ url: `${webOrigin()}/games/${final}/replay` })
  await ctx.checkpoint(
    'replay-link-outsider',
    {
      expect: [{ text: 'Box score' }, { id: 'game-replay', absent: true }],
      readBack: async () => {
        assert.equal(await pathname(outsider), `/games/${final}`)
      }
    },
    outsider
  )
  note('outsider: the replay by link refused, the game shown')
  await closeWeb(outsider)

  // 6. Signed out, a browser of its own: the button opens the sheet.
  const out = await attachWeb()
  await openGame(out, live, { steadyHero: true })
  const outRead = await heroButton(out)
  describe('signed out live', outRead)
  assert.equal(outRead?.label, 'Live', 'signed out: no Live button')
  await heroButtonEnabled(out)
  await out.tapOn({ id: 'game-hero-replay' })
  await out.assertVisible({ text: REPLAY_SHEET, timeout: 10000 })
  await sheetSettled(out)
  await ctx.checkpoint(
    'membership-signed-out',
    {
      expect: [
        { text: REPLAY_SHEET },
        { text: 'Log in / Sign up' },
        { id: 'game-replay', absent: true }
      ],
      readBack: async () => {
        assert.equal(await pathname(out), `/games/${live}`)
      },
      golden: heroGolden([{ id: 'game-hero-replay' }])
    },
    out
  )
  note('signed out: the replay sheet, offering Log in / Sign up')
  await shot(out, 'membership-signedOut-after')

  // 7. The replay's address, signed out: refused, it asks for a sign-in.
  await out.openBrowser({ url: `${webOrigin()}/games/${final}/replay` })
  await ctx.checkpoint(
    'replay-link-signed-out',
    {
      expect: [
        { text: 'Sign in to TeamStation' },
        { id: 'game-replay', absent: true }
      ]
    },
    out
  )
  note(
    `signed out: the replay by link refused, sign-in shown at ${await pathname(out)}`
  )

  await writeFile(
    join(artifactsDir(), 'hero-button-e2e.log'),
    `${log.join('\n')}\n`
  )
}

/** Waits until `ready` holds for the card's text, and returns it. */
async function cardUntil(
  m: Device,
  what: string,
  ready: (text: string) => boolean,
  ms: number
): Promise<string> {
  const deadline = Date.now() + ms
  for (;;) {
    const text = await evalJson<string>(m, `return ${CARD}`)
    if (ready(text)) return text
    if (Date.now() > deadline)
      throw new Error(`Timed out waiting for ${what}; the card says ${text}`)
    await wait(200)
  }
}

/** The final game's steps, each one's kind and whether it ends a half. */
async function finalSteps(): Promise<{
  kinds: string[]
  halfEnds: boolean[]
}> {
  const client = new TeamStationClient({
    baseUrl: apiBase(),
    token: await tokenFor(LEAGUE)
  })
  const [game, stored] = await Promise.all([
    client.game(worldGame('finalGame')),
    client.gameEvents(worldGame('finalGame'))
  ])
  const context = replayContextOf(game, stored)
  assert.ok(context != null, 'no context')
  const timeline = replayTimelineOf(stored, context)
  return {
    kinds: timeline.steps.map(step => step.kind),
    halfEnds: stepHalfEnds(timeline)
  }
}

async function replay(m: Device): Promise<void> {
  await signInWeb(m, LEAGUE)
  await openGame(m, worldGame('finalGame'))
  await tapHeroReplay(m, 'Replay')
  // Read before anything else: "Play ball!" shows for two seconds.
  const opening = (await firstCard(m)).card
  assert.ok(
    opening.startsWith('Play ball!'),
    `the replay opens on Play ball!, not ${opening}`
  )
  assert.equal(await pathname(m), `/games/${worldGame('finalGame')}/replay`)
  await m.assertVisible({ id: 'replay-exit' })
  await m.assertVisible({ id: 'replay-speaker' })
  await m.assertVisible({ id: 'replay-pause' })
  const video = join(artifactsDir(), 'replay-first-inning-web.mp4')
  const recorder = startRecorder(m)

  // The steps' pacing: when the card's sentence changes, for eight steps.
  // The announcer is off as the replay opens, so no step waits for speech.
  const pitchMs = await pitchMsOf()
  const { kinds, halfEnds } = await finalSteps()
  await evalJson<boolean>(
    m,
    `
    window.__pacing = [];
    let previous = null;
    new MutationObserver(() => {
      const text = ${CARD};
      if (text !== previous) {
        previous = text;
        window.__pacing.push({ text, at: Date.now() });
      }
    }).observe(document.body, { subtree: true, childList: true, characterData: true });
    return true;
  `
  )
  const changes: number[] = []
  let last = await cardUntil(m, 'the card', text => text !== '', 15000)
  await shot(m, 'replay-open')
  while (changes.length < 8) {
    const before = last
    last = await cardUntil(
      m,
      'the next step',
      text => text !== before,
      pitchMs + 15000
    )
    // Timestamp the DOM change itself; 200ms polling can observe two
    // equally spaced pitches with an apparent gap shorter than the slot.
    changes.push(
      await evalJson<number>(
        m,
        `return window.__pacing.findLast(change => change.text === ${scriptLiteral(last)}).at`
      )
    )
  }
  // The n-th change starts the n-th step: a gap is a pitch's when its step
  // is a pitch that does not end a half.
  const gaps = changes.slice(1).map((at, i) => at - changes[i])
  console.log(`step gaps (ms): ${gaps.join(', ')}`)
  const pitchGaps = gaps.filter(
    (gap, i) => kinds[i] === 'pitch' && !halfEnds[i]
  )
  console.log(`pitch gaps (ms): ${pitchGaps.join(', ')}`)
  assert.ok(pitchGaps.length >= 3, `few pitch gaps: ${gaps.join(', ')}`)
  for (const gap of pitchGaps) {
    assert.ok(gap >= pitchMs - 100, `a pitch came after ${gap} ms`)
    assert.ok(gap < pitchMs + 1000, `a pitch held ${gap} ms`)
  }

  const homer = await cardUntil(
    m,
    'the first home run',
    text => /home run|grand slam/i.test(text),
    150000
  )
  console.log(`home run card: ${homer}`)
  await wait(1500)
  await shot(m, 'replay-home-run')
  await recorder.stop(video)

  // Pause holds the card; play moves on.
  await m.tapOn({ id: 'replay-pause' })
  const paused = await cardUntil(
    m,
    'Paused',
    text => text.includes('Paused'),
    5000
  )
  await m.assertVisible({ text: 'Play replay' })
  await shot(m, 'replay-paused')
  await wait(10000)
  assert.equal(await evalJson<string>(m, `return ${CARD}`), paused)
  await m.tapOn({ id: 'replay-pause' })
  await cardUntil(m, 'play to resume', text => !text.includes('Paused'), 5000)
  await cardUntil(
    m,
    'the step after play',
    text => text !== paused.replace('Paused', ''),
    20000
  )

  // The pitchers, in the order they pitched: once Gil has relieved Cole,
  // the visitors' pitching lists Cole first. The box score names them as the
  // card does, by first name and last initial.
  // Gil and Garcia both read "Luis G" (develop 2971c5fd7); in the visitors'
  // pitching lines only Gil pitches.
  const pitching = `
    const deck = document.querySelector('[data-testid="replay-box-score"]');
    const text = deck.textContent;
    const after = text.slice(text.indexOf('Harbor Hawks pitching'), text.indexOf('Valley Pines batting'));
    return { cole: after.indexOf('Gerrit C'), gil: after.indexOf('Luis G'), text: after.slice(0, 200) };
  `
  const deadline = Date.now() + 120000
  let order = await evalJson<{ cole: number; gil: number; text: string }>(
    m,
    pitching
  )
  while (order.gil < 0) {
    assert.ok(Date.now() < deadline, `Gil never pitched: ${order.text}`)
    await wait(1000)
    order = await evalJson<{ cole: number; gil: number; text: string }>(
      m,
      pitching
    )
  }
  console.log(`pitching: ${order.text}`)
  assert.ok(
    order.cole >= 0 && order.cole < order.gil,
    'Cole is not listed before Gil'
  )
  await m.tapOn({ id: 'replay-pause' })
  // The last row clears the pause button.
  const clear = await evalJson<boolean>(
    m,
    `
    const deck = document.querySelector('[data-testid="replay-box-score"]');
    deck.scrollTop = deck.scrollHeight;
    const rows = [...deck.querySelectorAll('[dir="auto"]')];
    const lastRow = rows[rows.length - 1].getBoundingClientRect();
    const button = document.querySelector('[data-testid="replay-pause"]').getBoundingClientRect();
    return lastRow.bottom <= button.top || lastRow.right <= button.left;
  `
  )
  assert.ok(clear, 'the last row is under the pause button')
  await evalJson<boolean>(
    m,
    `
    const deck = document.querySelector('[data-testid="replay-box-score"]');
    const title = [...deck.querySelectorAll('[dir="auto"]')].find(n => n.textContent === 'Harbor Hawks pitching');
    deck.scrollTop += title.getBoundingClientRect().top - deck.getBoundingClientRect().top - 8;
    return true;
  `
  )
  await wait(400)
  await shot(m, 'replay-box-pitchers')
  await m.tapOn({ id: 'replay-pause' })

  await m.tapOn({ id: 'replay-exit' })
  await m.assertVisible({ text: 'Box score', timeout: 10000 })
  const path = await evalJson<string>(m, 'return location.pathname')
  assert.equal(path, `/games/${worldGame('finalGame')}`)

  // An imported game is given its records: its hero's button opens its
  // replay, which steps through its pitches as the scored game's does.
  await openGame(m, worldGame('importedGame'))
  await tapHeroReplayAt(m, worldGame('importedGame'), 'Replay')
  await m.assertVisible({ id: 'replay-pause', timeout: 20000 })
  await m.tapOn({ id: 'replay-exit' })
}

/** The replay on a wide window: the box score in a column on the right. */
async function desktop(m: Device): Promise<void> {
  await signInWeb(m, LEAGUE)
  await m.openBrowser({
    url: `${webOrigin()}/games/${worldGame('finalGame')}/replay`
  })
  await m.assertVisible({ id: 'game-replay', timeout: 20000 })
  await cardUntil(
    m,
    'the second step',
    text => !text.startsWith('Play ball') && text !== '',
    20000
  )
  // The play card heads the column, three lines of words tall, and the box
  // score starts just below it.
  const side = await evalJson<boolean>(
    m,
    `
    const deck = document.querySelector('[data-testid="replay-box-score"]').getBoundingClientRect();
    const card = document.querySelector('[data-testid="replay-play-card"]').getBoundingClientRect();
    return deck.left > window.innerWidth / 2 && card.left > window.innerWidth / 2 &&
      card.top < 100 && deck.top >= card.bottom && deck.top < card.bottom + 20;
  `
  )
  assert.ok(side, 'the box score is not beside the field, below the card')
  await shot(m, 'replay-desktop')
}

/**
 * Records the announcer's element in the page: it is never in the document,
 * so its play, pause and end are caught on the element's prototype. The
 * field cues (data URLs) and the crowd's bed and cheers (/crowd-idle-…,
 * /cheer-…) are not the announcer and are left out; the crowd scenario
 * records those itself.
 */
const MEDIA_LOG = `
  if (!window.__narrated) {
    window.__narrated = [];
    const card = () => ${CARD_TEXT};
    const log = (type, el) => {
      const src = String(el.src);
      if (src.startsWith('data:')) return;
      if (/\\/(crowd-idle|cheer)-/.test(src)) return;
      window.__narrated.push({ type, t: Date.now(), src: String(el.src), card: card() });
    };
    const proto = HTMLMediaElement.prototype;
    const play = proto.play, pause = proto.pause;
    proto.play = function () {
      if (!this.__logged) {
        this.__logged = true;
        this.addEventListener('ended', () => log('ended', this));
        this.addEventListener('error', () => log('error', this));
      }
      log('play', this);
      return play.apply(this, arguments);
    };
    proto.pause = function () {
      if (!this.paused) log('pause', this);
      return pause.apply(this, arguments);
    };
  }
  return true;
`

interface MediaEvent {
  type: 'play' | 'pause' | 'ended' | 'error'
  t: number
  src: string
  card: string
}

const mediaEvents = async (m: Device): Promise<MediaEvent[]> =>
  await evalJson<MediaEvent[]>(m, 'return window.__narrated ?? []')

/** Checks no sentence starts while another is still sounding. */
function overlaps(events: readonly MediaEvent[]): string[] {
  const problems: string[] = []
  let sounding: string | null = null
  for (const event of events) {
    if (event.type === 'play') {
      if (sounding != null && sounding !== event.src)
        problems.push(`${event.src} started over ${sounding}`)
      sounding = event.src
    } else if (event.src === sounding) sounding = null
  }
  return problems
}

/**
 * Logs the card's words area at every change: its height, and whether its
 * last line is the newest, the sentence being read.
 */
const WORDS_LOG = `
  if (!window.__words) {
    window.__words = [];
    let last = null;
    const read = () => {
      const words = document.querySelector('[data-testid="replay-play-card-words"]');
      const line = document.querySelector('[data-testid="replay-play-card-line"]');
      if (!words || !line) return;
      const text = line.textContent;
      if (text === last) return;
      last = text;
      const lines = words.firstElementChild?.children ?? [];
      window.__words.push({
        t: Date.now(),
        text,
        height: Math.round(words.getBoundingClientRect().height * 10) / 10,
        lines: lines.length,
        lastIsNewest: lines[lines.length - 1] === line
      });
    };
    new MutationObserver(read).observe(document.body, { subtree: true, childList: true, characterData: true });
    read();
  }
  return true;
`

interface WordsChange {
  t: number
  text: string
  height: number
  lines: number
  lastIsNewest: boolean
}

async function announcer(m: Device): Promise<void> {
  await signInWeb(m, LEAGUE)
  await m.openBrowser({
    url: `${webOrigin()}/games/${worldGame('finalGame')}/replay`
  })
  await m.assertVisible({ id: 'game-replay', timeout: 20000 })
  await evalJson<boolean>(m, MEDIA_LOG)
  await evalJson<boolean>(m, WORDS_LOG)
  const started = Date.now()
  await m.tapOn({ id: 'replay-speaker' })
  await m.assertVisible({ text: 'Mute game sounds' })
  // The words area through the half: three lines, the new ones sliding in.
  const out = artifactsDir()
  const recorder = startRecorder(m)

  // Pause in the middle of the third sentence, then play.
  const deadline = Date.now() + 60000
  for (;;) {
    const events = await mediaEvents(m)
    const plays = events.filter(event => event.type === 'play')
    const last = events.at(-1)
    if (plays.length >= 3 && last?.type === 'play') break
    assert.ok(Date.now() < deadline, 'no third sentence')
    await wait(150)
  }
  await m.tapOn({ id: 'replay-pause' })
  const pausedAt = (await mediaEvents(m)).length
  await wait(3000)
  const whilePaused = (await mediaEvents(m)).slice(pausedAt - 1)
  assert.equal(whilePaused[0]?.type, 'pause', 'pause did not stop speech')
  assert.ok(
    whilePaused.slice(1).every(event => event.type !== 'play'),
    'speech went on while paused'
  )
  await m.tapOn({ id: 'replay-pause' })

  // Through the visitors' half, until the home side's first batter.
  await cardUntil(
    m,
    'the bottom of the 1st',
    text => text.startsWith('Mookie B steps in'),
    180000
  )
  await recorder.stop(join(out, 'announcer-scroll.mp4'))
  // Every sentence shown in a words area three lines tall, the newest last.
  const words = await evalJson<WordsChange[]>(m, 'return window.__words ?? []')
  assert.ok(words.length >= 5, `few sentences: ${words.length}`)
  for (const change of words) {
    assert.equal(change.height, 60, `the words were ${change.height} tall`)
    assert.ok(change.lastIsNewest, `not the last line: ${change.text}`)
  }
  assert.ok(
    words.some(change => change.lines >= 3),
    'the words never held three sentences'
  )
  await m.tapOn({ id: 'replay-speaker' })
  const mutedAt = Date.now()
  await m.assertVisible({ text: 'Unmute game sounds' })
  await wait(6000)
  const events = await mediaEvents(m)
  const afterMute = events.filter(event => event.t > mutedAt + 300)
  assert.ok(
    afterMute.every(event => event.type !== 'play'),
    'speech after muting'
  )
  const stoppedAtMute = events.filter(
    event => event.type === 'pause' && event.t >= mutedAt - 50
  )
  console.log(`muted: ${stoppedAtMute.length} sentence(s) stopped at once`)
  const problems = overlaps(events)
  assert.deepEqual(problems, [], problems.join('; '))

  // The served audio of the half-inning, step by step, and the log.
  const token = await tokenFor(LEAGUE)
  const client = new TeamStationClient({
    baseUrl: apiBase(),
    token
  })
  const [game, stored] = await Promise.all([
    client.game(worldGame('finalGame')),
    client.gameEvents(worldGame('finalGame'))
  ])
  const context = replayContextOf(game, stored)
  assert.ok(context != null, 'no context')
  const steps = replayTimelineOf(stored, context).steps.filter(
    step => step.atBatIndex < 4
  )
  const dir = await mkdtemp(join(artifactsDir(), 'narration-'))
  const files: string[] = []
  for (const step of steps) {
    const file = join(dir, `${step.key}.mp3`)
    await writeFile(
      file,
      Buffer.from(
        await (
          await client.narrationAudio(worldGame('finalGame'), {
            key: step.key,
            count: step.actions.length
          })
        ).arrayBuffer()
      )
    )
    files.push(file)
  }
  const mp3 = join(out, 'narration-first-half.mp3')
  joinAudio(files, mp3, artifactsDir())
  const lines = [
    '# playback/replay-web/game-replay#announcer',
    `# words area: ${words.length} sentences shown, every one 60 tall with the newest last -> announcer-scroll.mp4`,
    `# ${steps.length} steps in the top of the 1st; the announcer's element, seconds from unmuting:`,
    ...events.map(
      event =>
        `${((event.t - started) / 1000).toFixed(2).padStart(7)}s  ${event.type.padEnd(6)} ${event.src.slice(-8)}  card: ${event.card}`
    ),
    `# plays: ${events.filter(event => event.type === 'play').length}, overlaps: ${problems.length}, speech after muting: 0`,
    `# served audio: ${steps.map(step => step.key).join(' ')} -> narration-first-half.mp3`
  ]
  await writeFile(
    join(out, 'narration-first-half.log'),
    `${lines.join('\n')}\n`
  )
  console.log(lines.slice(-2).join('\n'))
}

/** How long the stand-in for the idle crowd's file runs: as long as the file. */
const CROWD_STAND_IN_SECONDS = 22

/**
 * Records the crowd's sounds in the page: every play and pause of an `.m4a`
 * element, with its file, whether it is a copy of the idle crowd, its
 * volume, Web Audio gain and muting, and the card at the time. The elements
 * are never in the document, so their prototype is watched. The crowd sets
 * its gains on a GainNode per element, as iPhone Safari ignores `volume`, so
 * the AudioContext's `createMediaElementSource` is watched as well: each
 * element's source count, and the node its source connects to, whose gain
 * is read at each play. Every 100 ms the idle crowd's copies are sampled:
 * each one's state and gain, into `window.__crowdSamples`. The app exposes
 * nothing for this; the test watches the browser's own API, as it does
 * `play`.
 *
 * A Chromium built without AAC cannot decode the idle crowd's `.m4a`, so
 * its copies would never move on and never cross. There, each copy is given
 * a stand-in of the same length the browser can play, 22 s of quiet noise
 * as a WAV, set in place of the file the page asked for, which is what is
 * recorded and fetched.
 */
const CROWD_LOG = `
  if (!window.__crowd) {
    window.__crowd = [];
    window.__crowdElements = [];
    window.__crowdSamples = [];
    const card = () => ${CARD_TEXT};
    const asked = el => String(el.__crowdAsked ?? el.src);
    const isBed = el => /\\/crowd-idle-[^/]*\\.m4a$/.test(asked(el));
    const gainOf = el => el.__crowdGain ? el.__crowdGain.gain.value : null;
    const log = (type, el) => {
      const src = asked(el);
      if (!src.includes('.m4a')) return;
      if (!window.__crowdElements.includes(el)) window.__crowdElements.push(el);
      window.__crowd.push({ type, t: Date.now(), src, bed: isBed(el), muted: el.muted, volume: el.volume, gain: gainOf(el), sources: el.__crowdSources ?? 0, card: card() });
    };
    const aac = document.createElement('audio').canPlayType('audio/mp4; codecs="mp4a.40.2"') !== '';
    window.__crowdStandIn = !aac;
    if (!aac) {
      const seconds = ${scriptLiteral(CROWD_STAND_IN_SECONDS)}, rate = 8000, n = seconds * rate;
      const wav = new DataView(new ArrayBuffer(44 + n));
      const text = (at, value) => { for (let i = 0; i < value.length; i++) wav.setUint8(at + i, value.charCodeAt(i)); };
      text(0, 'RIFF'); wav.setUint32(4, 36 + n, true); text(8, 'WAVEfmt ');
      wav.setUint32(16, 16, true); wav.setUint16(20, 1, true); wav.setUint16(22, 1, true);
      wav.setUint32(24, rate, true); wav.setUint32(28, rate, true); wav.setUint16(32, 1, true); wav.setUint16(34, 8, true);
      text(36, 'data'); wav.setUint32(40, n, true);
      for (let i = 0; i < n; i++) wav.setUint8(44 + i, 128 + Math.round((Math.random() - 0.5) * 8));
      const standIn = URL.createObjectURL(new Blob([wav], { type: 'audio/wav' }));
      const src = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'src');
      Object.defineProperty(HTMLMediaElement.prototype, 'src', {
        configurable: true,
        get() { return src.get.call(this); },
        set(value) {
          const url = new URL(String(value), location.href).href;
          if (/\\/crowd-idle-[^/]*\\.m4a$/.test(url)) { this.__crowdAsked = url; value = standIn; }
          src.set.call(this, value);
        }
      });
    }
    setInterval(() => {
      const copies = window.__crowdElements.filter(isBed);
      if (copies.length === 0) return;
      window.__crowdSamples.push({ t: Date.now(), copies: copies.map(el => ({ paused: el.paused, ended: el.ended, time: el.currentTime, gain: gainOf(el), volume: el.volume })) });
    }, 100);
    for (const Context of [window.AudioContext, window.webkitAudioContext]) {
      if (Context == null || Context.prototype.__crowdWatched) continue;
      Context.prototype.__crowdWatched = true;
      const route = Context.prototype.createMediaElementSource;
      Context.prototype.createMediaElementSource = function (el) {
        const source = route.call(this, el);
        el.__crowdSources = (el.__crowdSources ?? 0) + 1;
        const connect = source.connect;
        source.connect = function (to) { el.__crowdGain = to; return connect.apply(this, arguments); };
        return source;
      };
    }
    const proto = HTMLMediaElement.prototype;
    const play = proto.play, pause = proto.pause;
    proto.play = function () { log('play', this); return play.apply(this, arguments); };
    proto.pause = function () { log('pause', this); return pause.apply(this, arguments); };
  }
  return true;
`

/**
 * Whether the browser decodes AAC. A Chromium built without the licensed
 * codecs does not, though Chrome, Safari, Edge and Firefox do: it is asked
 * to play the crowd and cannot, and only what the page asked is checked.
 */
const PLAYS_AAC = `return document.createElement('audio').canPlayType('audio/mp4; codecs="mp4a.40.2"') !== ''`

/**
 * Fetches each sound's file as the page does, into `window.__crowdFiles`:
 * its status and size.
 */
const CROWD_FILES = `
  const files = [...new Set((window.__crowd ?? []).map(event => event.src))];
  window.__crowdFiles = null;
  Promise.all(files.map(async src => {
    const answer = await fetch(src);
    return { src, status: answer.status, bytes: (await answer.arrayBuffer()).byteLength };
  })).then(read => { window.__crowdFiles = read; }, error => { window.__crowdFiles = String(error); });
  return true;
`

/** A sound's file as the page fetched it. */
interface CrowdFile {
  src: string
  status: number
  bytes: number
}

interface CrowdEvent {
  type: 'play' | 'pause'
  t: number
  src: string
  /** Whether it is one of the idle crowd's copies. */
  bed: boolean
  muted: boolean
  volume: number
  /** Its GainNode's gain, if its element was routed through Web Audio. */
  gain: number | null
  /** How many Web Audio sources were made on its element. */
  sources: number
  card: string
}

/** The idle crowd's copies as they stand: each one's file, gain and state. */
const CROWD_BED = `
  const copies = (window.__crowdElements ?? []).filter(el => /\\/crowd-idle-[^/]*\\.m4a$/.test(String(el.__crowdAsked ?? el.src)));
  return copies.map(bed => ({ src: String(bed.__crowdAsked ?? bed.src), loop: bed.loop, volume: bed.volume, gain: bed.__crowdGain ? bed.__crowdGain.gain.value : null, sources: bed.__crowdSources ?? 0, paused: bed.paused, time: bed.currentTime, duration: bed.duration, error: bed.error?.code ?? null }));
`

interface CrowdBed {
  src: string
  loop: boolean
  volume: number
  gain: number | null
  sources: number
  paused: boolean
  time: number
  duration: number
  error: number | null
}

/** The idle crowd's copies, sampled every 100 ms. */
interface CrowdSample {
  t: number
  copies: Array<{
    paused: boolean
    ended: boolean
    time: number
    gain: number | null
    volume: number
  }>
}

async function crowd(m: Device): Promise<void> {
  await signInWeb(m, LEAGUE)
  await m.openBrowser({
    url: `${webOrigin()}/games/${worldGame('finalGame')}/replay`
  })
  await m.assertVisible({ id: 'game-replay', timeout: 20000 })
  await evalJson<boolean>(m, CROWD_LOG)
  const started = Date.now()
  await m.tapOn({ id: 'replay-speaker' })
  await m.assertVisible({ text: 'Mute game sounds' })
  const homer = await cardUntil(
    m,
    'the first home run',
    text => /home run|grand slam/i.test(text),
    180000
  )
  await wait(3000)
  const aac = await evalJson<boolean>(m, PLAYS_AAC)
  const standIn = await evalJson<boolean>(m, 'return window.__crowdStandIn')
  const copies = await evalJson<CrowdBed[]>(m, CROWD_BED)
  assert.equal(copies.length, 2, `${copies.length} copies of the idle crowd`)
  const origin = new URL(webOrigin()).origin
  for (const copy of copies) {
    assert.equal(copy.loop, false, 'a copy of the idle crowd loops')
    // Through Web Audio: its node holds the gain, its element plays at 1.
    assert.equal(
      copy.sources,
      1,
      'a copy of the idle crowd was not routed once'
    )
    assert.equal(
      copy.volume,
      1,
      "a copy of the idle crowd's element is not at 1"
    )
    assert.equal(
      copy.error,
      null,
      `a copy of the idle crowd failed: ${copy.error}`
    )
    assert.match(copy.src, /\/crowd-idle-[^/]*\.m4a$/)
    assert.ok(copy.src.startsWith(`${origin}/crowd-idle-`), copy.src)
  }
  assert.equal(copies[1].src, copies[0].src, 'the copies play different files')
  const length = copies[0].duration
  assert.ok(
    Math.abs(length - 22) < 0.1,
    `the idle crowd's file is ${length} s long`
  )
  // Past a minute, the copies have each played: the crossfades.
  const sounding = copies.filter(copy => !copy.paused)
  assert.ok(sounding.length >= 1, 'no copy of the idle crowd is playing')
  // Where an AudioParam is a 32-bit float, the gains read back rounded.
  const full = CROWD_IDLE_GAIN ** 2
  const samples = await evalJson<CrowdSample[]>(
    m,
    'return window.__crowdSamples ?? []'
  )
  const playingIn = (sample: CrowdSample): number[] =>
    sample.copies.flatMap((copy, i) => (copy.paused || copy.ended ? [] : [i]))
  const power = (sample: CrowdSample): number =>
    sample.copies.reduce(
      (sum, copy) =>
        copy.paused || copy.ended ? sum : sum + (copy.gain ?? 0) ** 2,
      0
    )
  // Each copy's first play out loud, after the tap's muted one.
  const bedEvents = (
    await evalJson<CrowdEvent[]>(m, 'return window.__crowd ?? []')
  ).filter(event => event.bed)
  const startsOf = bedEvents.filter(
    event => event.type === 'play' && !event.muted
  )
  assert.ok(startsOf.length >= 3, `${startsOf.length} starts of the idle crowd`)
  const firstStart = startsOf[0].t
  const secondStart = startsOf[1].t
  const handover = (secondStart - firstStart) / 1000
  assert.ok(
    handover > 19 && handover < 21.5,
    `the second copy started ${handover.toFixed(2)} s after the first`
  )
  // The first overlap: the samples with both copies playing.
  const both = samples.filter(sample => playingIn(sample).length === 2)
  assert.ok(both.length > 0, 'the copies never played together')
  const overlaps: CrowdSample[][] = []
  for (const sample of both) {
    const run = overlaps.at(-1)
    if (run != null && sample.t - run[run.length - 1].t <= 250) run.push(sample)
    else overlaps.push([sample])
  }
  const firstOverlap = overlaps[0]
  const overlapSeconds =
    (firstOverlap[firstOverlap.length - 1].t - firstOverlap[0].t) / 1000 + 0.1
  assert.ok(
    overlapSeconds > 1.6 && overlapSeconds < 2.4,
    `the copies played together for ${overlapSeconds.toFixed(2)} s`
  )
  // Through the overlap, the summed power holds at the idle gain's square.
  const powers = both.map(sample => power(sample) / full)
  const low = Math.min(...powers)
  const high = Math.max(...powers)
  assert.ok(
    low > 0.95 && high < 1.05,
    `the summed power ran ${low.toFixed(3)}–${high.toFixed(3)} of the idle gain's`
  )
  // And the gains crossed: one fell as the other rose.
  const [outgoing, incoming] = [0, 1].map(i =>
    firstOverlap.map(sample => sample.copies[i].gain ?? 0)
  )
  assert.ok(
    outgoing[0] > incoming[0] &&
      outgoing[outgoing.length - 1] < incoming[incoming.length - 1],
    `the gains did not cross: ${outgoing.map(g => g.toFixed(2)).join(' ')} / ${incoming.map(g => g.toFixed(2)).join(' ')}`
  )
  // Alone, a copy plays at the idle gain.
  const alone = samples.filter(
    sample =>
      playingIn(sample).length === 1 &&
      sample.copies[playingIn(sample)[0]].time > 2.5 &&
      sample.copies[playingIn(sample)[0]].time < length - 2.5
  )
  assert.ok(alone.length > 0, 'no copy played alone')
  for (const sample of alone)
    assert.equal(
      sample.copies[playingIn(sample)[0]].gain,
      Math.fround(CROWD_IDLE_GAIN),
      'a copy alone is not at the idle gain'
    )
  // Pause pauses the crowd; play plays it on.
  const asked = async (
    type: 'play' | 'pause',
    since: number
  ): Promise<boolean> =>
    (await evalJson<CrowdEvent[]>(m, 'return window.__crowd ?? []')).some(
      event => event.bed && event.type === type && event.t >= since
    )
  const pausedAt = Date.now()
  let since = pausedAt
  await m.tapOn({ id: 'replay-pause' })
  await wait(500)
  assert.ok(await asked('pause', since), 'pause did not pause the crowd')
  const paused = await evalJson<CrowdBed[]>(m, CROWD_BED)
  assert.ok(
    paused.every(copy => copy.paused),
    'pause left the crowd playing'
  )
  const playedAt = Date.now()
  since = playedAt
  await m.tapOn({ id: 'replay-pause' })
  await wait(500)
  assert.ok(await asked('play', since), 'play did not play the crowd')
  const playing = await evalJson<CrowdBed[]>(m, CROWD_BED)
  assert.ok(
    playing.some(copy => !copy.paused),
    'play left the crowd paused'
  )
  // Every sound is served where the page asks for it.
  await evalJson<boolean>(m, CROWD_FILES)
  let fetched: CrowdFile[] | string | null = null
  for (let i = 0; i < 50 && fetched == null; i++) {
    await wait(100)
    fetched = await evalJson<CrowdFile[] | string | null>(
      m,
      'return window.__crowdFiles ?? null'
    )
  }
  assert.ok(
    Array.isArray(fetched),
    `the sounds were not fetched: ${JSON.stringify(fetched)}`
  )
  const files: CrowdFile[] = fetched
  // The idle crowd and the three sizes of cheer heard before the home run.
  assert.equal(files.length, 4, `${files.length} sounds fetched`)
  for (const file of files) {
    assert.equal(file.status, 200, `${file.src} answered ${file.status}`)
    assert.ok(file.bytes > 10000, `${file.src} is ${file.bytes} bytes`)
  }
  const events = await evalJson<CrowdEvent[]>(m, 'return window.__crowd ?? []')
  // Each cheer as it started: playing on after the pause plays the cheers
  // still sounding again, which are not new ones.
  const cheers = events.filter(
    event => event.type === 'play' && !event.bed && event.t < pausedAt
  )
  // Pause paused the cheers sounding, and play played the same ones on.
  const cheerFiles = (
    type: 'play' | 'pause',
    from: number,
    to: number
  ): string[] =>
    events
      .filter(
        event =>
          event.type === type && !event.bed && event.t >= from && event.t < to
      )
      .map(event => event.src)
      .sort()
  const heldCheers = cheerFiles('pause', pausedAt, playedAt)
  const playedOn = cheerFiles('play', playedAt, playedAt + 500)
  assert.deepEqual(
    playedOn,
    heldCheers,
    'play did not play on the cheers pause held'
  )
  const size = (src: string): string =>
    /\/cheer-([a-z]+)-[^/]*\.m4a$/.exec(src)?.[1] ?? src
  const sizes = cheers.map(event => size(event.src))
  // The seed's strikeout, single, double play and home run, in that order.
  assert.deepEqual(sizes, ['small', 'small', 'medium', 'huge'])
  for (const cheer of cheers)
    assert.ok(cheer.src.startsWith(`${origin}/cheer-`), cheer.src)
  // Each cheer at its size's gain on its element's node, the element at 1,
  // each element routed once though the pool's are reused.
  for (const cheer of cheers) {
    const name = size(cheer.src) as keyof typeof CHEER_GAIN
    assert.equal(
      cheer.gain,
      Math.fround(CHEER_GAIN[name]),
      `${name} cheer's gain`
    )
    assert.equal(cheer.volume, 1, `${name} cheer's element volume`)
    assert.equal(cheer.sources, 1, `${name} cheer's element sources`)
  }
  const gain = (name: string): number =>
    cheers.find(event => size(event.src) === name)?.gain ?? NaN
  assert.ok(
    gain('small') < gain('medium') && gain('medium') < gain('huge'),
    `gains ${cheers.map(event => event.gain).join(', ')}`
  )
  const out = artifactsDir()
  const lines = [
    '# playback/replay-web/game-replay#crowd',
    "# the crowd's sounds, seconds from turning the sound on:",
    ...events.map(
      event =>
        `${((event.t - started) / 1000).toFixed(2).padStart(7)}s  ${event.type.padEnd(5)} ${event.src.slice(origin.length).padEnd(34)} bed=${event.bed} muted=${event.muted} volume=${event.volume.toFixed(2)} gain=${event.gain?.toFixed(2) ?? '-'} sources=${event.sources}  card: ${event.card}`
    ),
    `# the browser: ${aac ? 'plays AAC' : standIn ? `a Chromium without AAC: the idle crowd's copies played a ${CROWD_STAND_IN_SECONDS} s WAV stand-in for its file, so they moved on and crossed; the cheers were asked for but not heard` : 'a Chromium without AAC'}`,
    "# the idle crowd's first crossfade, sampled every 100 ms (seconds from the sound on: each copy's position and gain, and g1² + g2² over the idle gain's square):",
    ...firstOverlap.map(
      sample =>
        `${((sample.t - started) / 1000).toFixed(2).padStart(7)}s  ${sample.copies.map(copy => `${copy.time.toFixed(2).padStart(5)} s ${(copy.gain ?? 0).toFixed(3)}`).join('  ')}  power ${(power(sample) / full).toFixed(3)}`
    ),
    `# idle crowd: ${copies.length} copies of ${copies[0].src.slice(origin.length)}, ${length.toFixed(2)} s, loop=false, each routed once at volume 1; the second started ${handover.toFixed(2)} s after the first; ${overlaps.length} crossfades seen, the first ${overlapSeconds.toFixed(2)} s long; summed power ${low.toFixed(3)}–${high.toFixed(3)} of ${CROWD_IDLE_GAIN}² across ${both.length} samples in the overlaps; alone at gain ${Math.fround(CROWD_IDLE_GAIN)}; paused with the replay, played again on play`,
    ...files.map(
      file =>
        `# served ${file.src.slice(origin.length)}: ${file.status}, ${file.bytes} bytes`
    ),
    `# cheers: ${sizes.join(', ')} at Web Audio gains ${cheers.map(event => event.gain).join(', ')}, element volume ${cheers.map(event => event.volume).join(', ')}`,
    `# cheers paused with the replay and played on: ${heldCheers.length === 0 ? 'none still sounding' : heldCheers.map(src => size(src)).join(', ')}`,
    `# home run card: ${homer}`
  ]
  await writeFile(join(out, 'crowd-web.log'), `${lines.join('\n')}\n`)
  console.log(lines.slice(-3).join('\n'))
}

/**
 * Taps the scorer's button by its accessible name, never text elsewhere that
 * matches; a name ending in `*` matches its start.
 */
async function tapButton(m: Device, name: string): Promise<void> {
  const label = name.endsWith('*')
    ? `[aria-label^=${JSON.stringify(name.slice(0, -1))}]`
    : `[aria-label=${JSON.stringify(name)}]`
  const css = `:is(button, [role="button"])${label}`
  try {
    await m.tapOn({ css })
  } catch (error) {
    // The scorer redraws its controls as the game moves: a button replaced
    // as it was tapped is tapped again, once, as it is now.
    if (!String(error).includes('detached')) throw error
    await wait(500)
    await m.tapOn({ css })
  }
}

/**
 * Taps Finish at-bat when the scorer shows it, and says whether it did. An
 * at-bat can close by itself between the look and the tap (a walk does): a
 * button gone by then was nothing to finish.
 */
async function finishIfOpen(m: Device): Promise<boolean> {
  if (!(await hasControl(m, 'Finish at-bat'))) return false
  try {
    await m.tapOn({
      css: ':is(button, [role="button"])[aria-label="Finish at-bat"]',
      timeout: 3000
    })
    return true
  } catch (error) {
    if (await hasControl(m, 'Finish at-bat')) throw error
    return false
  }
}

/** Whether a control the scorer can tap is on the page, and enabled. */
async function hasControl(m: Device, label: string): Promise<boolean> {
  return await evalJson<boolean>(
    m,
    `return [...document.querySelectorAll('[aria-label]')].some(n =>
       n.getAttribute('aria-label') === ${scriptLiteral(label)} &&
       !n.disabled && n.getAttribute('aria-disabled') !== 'true')`
  )
}

async function untilControl(
  m: Device,
  prefix: string,
  ms = 20000
): Promise<void> {
  const deadline = Date.now() + ms
  while (
    !(await evalJson<boolean>(
      m,
      `return [...document.querySelectorAll('[aria-label]')].some(n => n.getAttribute('aria-label').startsWith(${scriptLiteral(prefix)}))`
    ))
  ) {
    assert.ok(Date.now() < deadline, `no ${prefix}`)
    await wait(200)
  }
}

/** The scorer records a hit up the middle, at the angle the screen offers. */
async function hit(m: Device, outcome: 'Single' | 'Double'): Promise<void> {
  await tapButton(m, 'Swing in Play')
  await tapButton(m, outcome)
  await untilControl(m, 'Tap or drag a player to where the ball was fielded')
  const field = maestroDriver(m)
  await placeFielder(field, 'CF')
  await setTrajectory(field)
}

async function live(): Promise<void> {
  const out = artifactsDir()
  const log: string[] = ['# playback/replay-web/game-replay#live']
  const started = Date.now()
  const note = (line: string): void => {
    const entry = `${((Date.now() - started) / 1000).toFixed(1).padStart(6)}s  ${line}`
    log.push(entry)
    console.log(entry)
  }
  const viewer = await attachWeb('402x874', 'viewer')
  const scorer = await attachWeb('402x874', 'scorer')
  let recorder: Recorder | undefined
  try {
    await signInWeb(scorer, SCORER)
    await scorer.openBrowser({
      url: `${webOrigin()}/games/${worldGame('inProgressGame')}/score`
    })
    await scorer.assertVisible({ text: 'Ball', timeout: 30000 })

    await signInWeb(viewer, DIVISION)
    await openGame(viewer, worldGame('inProgressGame'))
    await shot(viewer, 'game-hero-live-after')
    await tapHeroReplay(viewer, 'Live')
    recorder = startRecorder(viewer)
    await evalJson<boolean>(viewer, CARD_LOG)
    const opened = await cardUntil(
      viewer,
      'the card',
      text => text !== '',
      15000
    )
    note(`opened on: ${opened}`)
    await wait(3000)
    assert.equal(
      await evalJson<string>(viewer, `return ${CARD}`),
      opened,
      'the open moved'
    )

    /** One pitch from the scorer, and how long the viewer took to show it. */
    const pitch = async (control: string): Promise<void> => {
      const before = await evalJson<string>(viewer, `return ${CARD}`)
      await tapButton(scorer, control)
      const tapped = Date.now()
      const shown = await cardUntil(
        viewer,
        control,
        text => text !== before,
        10000
      )
      const lag = Date.now() - tapped
      note(`${control}: shown after ${lag} ms: ${shown}`)
      assert.ok(lag < 2500, `${control} took ${lag} ms`)
      await wait(1500)
    }
    await pitch('Ball')
    await pitch('Called Strike')

    // A double, then the scorer takes it back and records a single.
    const beforeHit = await evalJson<string>(viewer, `return ${CARD}`)
    await hit(scorer, 'Double')
    note('scorer: double placed')
    const double = await cardUntil(
      viewer,
      'the double',
      text => /double/i.test(text) && text !== beforeHit,
      15000
    )
    note(`viewer: ${double}`)
    await wait(2500)
    await shot(viewer, 'live-double')
    // Back to the strike before the hit: the undo button names it.
    const undoing = async (): Promise<string> =>
      await evalJson<string>(
        scorer,
        `return [...document.querySelectorAll('[aria-label^="Undo "]')].map(n => n.getAttribute('aria-label'))[0] ?? ''`
      )
    for (let i = 0; i < 8 && (await undoing()) !== 'Undo Called Strike'; i++) {
      await tapButton(scorer, 'Undo*')
      await wait(800)
    }
    assert.equal(
      await undoing(),
      'Undo Called Strike',
      'undo did not reach the pitch'
    )
    note('scorer: double undone')
    const changed = await cardUntil(
      viewer,
      'the correction',
      text => text.includes('Play changed by the scorer'),
      15000
    )
    note(`viewer: ${changed}`)
    await hit(scorer, 'Single')
    await untilControl(scorer, 'Finish at-bat', 30000)
    await tapButton(scorer, 'Finish at-bat')
    note('scorer: single recorded')
    await cardUntil(viewer, 'the single', text => /single/i.test(text), 20000)

    // Pitches while the viewer is paused come out quickly after play.
    await wait(6000)
    await viewer.tapOn({ id: 'replay-pause' })
    note('viewer: paused')
    for (const control of ['Ball', 'Called Strike', 'Ball', 'Foul Ball']) {
      await tapButton(scorer, control)
      await wait(1500)
    }
    const held = await evalJson<string>(viewer, `return ${CARD}`)
    await wait(30000 - 4 * 1500)
    assert.equal(
      await evalJson<string>(viewer, `return ${CARD}`),
      held,
      'moved while paused'
    )
    const played = Date.now()
    await viewer.tapOn({ id: 'replay-pause' })
    note('viewer: playing')
    /**
     * The card's sentences since `from`, one a step: a card that comes back
     * after "Paused" is the step it was, not a new one.
     */
    const cardsSince = async (
      from: number
    ): Promise<Array<{ t: number; text: string }>> => {
      const all = await evalJson<Array<{ t: number; text: string }>>(
        viewer,
        'return window.__cards'
      )
      return all.filter(
        (card, i) =>
          card.t >= from &&
          !card.text.includes('Paused') &&
          !(
            all[i - 1]?.text.includes('Paused') &&
            all[i - 2]?.text === card.text
          )
      )
    }
    const catchUp = async (
      what: string,
      steps: number,
      from: number,
      /** The scorer's saves retry with backoff, up to 30 s apart. */
      ms = 20000
    ): Promise<void> => {
      const deadline = Date.now() + ms
      let cards = await cardsSince(from)
      while (cards.length < steps) {
        assert.ok(
          Date.now() < deadline,
          `${what}: ${cards.length} of ${steps} steps`
        )
        await wait(250)
        cards = await cardsSince(from)
      }
      const gaps = cards.slice(1, steps).map((card, i) => card.t - cards[i].t)
      note(
        `${what}: ${cards
          .slice(0, steps)
          .map(card => card.text.split('.')[0])
          .join(' | ')}; gaps ${gaps.join(', ')} ms`
      )
      assert.ok(
        gaps.every(gap => gap < 1500),
        `${what} did not hurry: ${gaps.join(', ')}`
      )
    }
    await catchUp('catching up after play', 4, played)

    // Thirty seconds offline: the pitches arrive together, then hurry.
    await wait(5000)
    // The emulated offline network only tells the page it is offline: its
    // requests still reach the server. Failing them as well is what keeps
    // the pitches on the scorer's phone until the network is back.
    await scorer.setNetworkConditions({ offline: true })
    await scorer.command('blockNetwork', { patterns: ['*/api/v1/*'] })
    note('scorer: offline')
    // Each pitch writes a different card: ball three, a foul, ball four and
    // the next batter's first pitch.
    for (const control of ['Ball', 'Foul Ball', 'Ball', 'Called Strike']) {
      await finishIfOpen(scorer)
      await tapButton(scorer, control)
      await wait(1500)
    }
    await wait(30000 - 4 * 1500)
    const online = Date.now()
    await scorer.command('clearNetworkMocks')
    await scorer.setNetworkConditions({ offline: false })
    note('scorer: online')
    await catchUp('catching up after the network', 4, online, 45000)

    // The scorer strikes the batter out and, with no at-bat open, ends the
    // game from the scoring menu.
    let ended = false
    for (let i = 0; i < 12 && !ended; i++) {
      await wait(1500)
      if (await finishIfOpen(scorer)) continue
      await tapButton(scorer, 'Open scoring menu')
      await wait(500)
      if (await hasControl(scorer, 'End Game')) {
        await tapButton(scorer, 'End Game')
        await tapButton(scorer, 'Confirm End Game')
        ended = true
      } else {
        await tapButton(scorer, 'Open scoring menu')
        await wait(500)
        if (await hasControl(scorer, 'Called Strike'))
          await tapButton(scorer, 'Called Strike')
      }
    }
    if (!ended) await shot(scorer, 'scorer-could-not-end')
    assert.ok(ended, 'the scorer could not end the game')
    note('scorer: game ended')
    const final = await cardUntil(
      viewer,
      'the final',
      text => text.includes("That's the ballgame"),
      60000
    )
    note(`viewer: ${final}`)
    await wait(1500)
    await viewer.assertNotVisible({ id: 'replay-pause', timeout: 5000 })
    await shot(viewer, 'live-final')
    await recorder.stop(join(out, 'live-follow-web.mp4'))
    recorder = undefined
  } finally {
    await writeFile(join(out, 'live-follow.log'), `${log.join('\n')}\n`)
    if (recorder != null)
      await recorder
        .stop(join(out, 'live-follow-web.mp4'))
        .catch(() => undefined)
    await scorer.command('clearNetworkMocks').catch(() => undefined)
    await scorer.setNetworkConditions({ offline: false }).catch(() => undefined)
    await closeWeb(scorer)
    await closeWeb(viewer)
  }
}

async function liveAnnouncer(): Promise<void> {
  const viewer = await attachWeb('402x874', 'viewer')
  const scorer = await attachWeb('402x874', 'scorer')
  try {
    await signInWeb(scorer, SCORER)
    await scorer.openBrowser({
      url: `${webOrigin()}/games/${worldGame('inProgressGame')}/score`
    })
    await scorer.assertVisible({ text: 'Ball', timeout: 30000 })
    await signInWeb(viewer, DIVISION)
    await viewer.openBrowser({
      url: `${webOrigin()}/games/${worldGame('inProgressGame')}/replay`
    })
    await viewer.assertVisible({ id: 'game-replay', timeout: 20000 })
    await evalJson<boolean>(viewer, MEDIA_LOG)
    await evalJson<boolean>(viewer, CARD_LOG)
    const started = Date.now()
    await viewer.tapOn({ id: 'replay-speaker' })
    // Swing and miss until the bottom of the 2nd is over; then the end, as
    // a regulation game ends at the end of a half.
    let ended = false
    for (let i = 0; i < 40 && !ended; i++) {
      await wait(1500)
      if (await finishIfOpen(scorer)) continue
      // The scorer's own summary says when the bottom of the 2nd is over.
      const summary = await evalJson<string>(
        scorer,
        `return [...document.querySelectorAll('[aria-label]')].map(n => n.getAttribute('aria-label')).find(l => / · (Top|Bottom) \\d/.test(l)) ?? ''`
      )
      if (summary.includes(' · Top 3rd')) {
        await tapButton(scorer, 'Open scoring menu')
        await wait(500)
        if (await hasControl(scorer, 'End Game')) {
          await tapButton(scorer, 'End Game')
          await tapButton(scorer, 'Confirm End Game')
          ended = true
          continue
        }
        await tapButton(scorer, 'Open scoring menu')
        await wait(500)
        continue
      }
      if (await hasControl(scorer, 'Swing and Miss'))
        await tapButton(scorer, 'Swing and Miss')
    }
    if (!ended) await shot(scorer, 'scorer-could-not-end')
    assert.ok(ended, 'the scorer could not end the game')
    await cardUntil(
      viewer,
      'the final',
      text => text.includes("That's the ballgame"),
      60000
    )
    const halves = (
      await evalJson<Array<{ t: number; text: string }>>(
        viewer,
        'return window.__cards'
      )
    ).filter(card => card.text.includes("That's three outs"))
    assert.match(
      halves.at(-1)?.text ?? '',
      /End of the 2nd/,
      'the game did not end at the end of the bottom of the 2nd'
    )
    await wait(8000)
    const media = await mediaEvents(viewer)
    const cards = await evalJson<Array<{ t: number; text: string }>>(
      viewer,
      'return window.__cards'
    )
    const plays = media.filter(event => event.type === 'play')
    const sentences = plays.map(event =>
      event.card.replace(/(\d–\d|Paused).*$/, '')
    )
    const repeats = sentences.filter(
      (text, i) => i > 0 && text === sentences[i - 1]
    )
    const impossible = cards.filter(card =>
      /[0-3]–3 ·|4–[0-2] ·/.test(card.text)
    )
    const lines = [
      '# playback/replay-web/game-replay#live-announcer',
      ...media.map(
        event =>
          `${((event.t - started) / 1000).toFixed(2).padStart(7)}s  ${event.type.padEnd(6)} card: ${event.card}`
      ),
      `# sentences read: ${plays.length}; read twice in a row: ${repeats.length}; cards with an impossible count: ${impossible.length}`
    ]
    await writeFile(
      join(artifactsDir(), 'live-announcer.log'),
      `${lines.join('\n')}\n`
    )
    console.log(lines.at(-1))
    assert.deepEqual(repeats, [], `read twice: ${repeats.join(' | ')}`)
    assert.deepEqual(
      impossible.map(card => card.text),
      [],
      'an impossible count'
    )
    assert.equal(
      plays.filter(event => event.card.includes("That's the ballgame")).length,
      1,
      'the final call should be read exactly once'
    )
    assert.deepEqual(overlaps(media), [])
  } finally {
    await closeWeb(scorer)
    await closeWeb(viewer)
  }
}

async function finalAnnouncer(m: Device): Promise<void> {
  await signInWeb(m, LEAGUE)
  await m.openBrowser({
    url: `${webOrigin()}/games/${worldGame('finalGame')}/replay`
  })
  await m.assertVisible({ id: 'game-replay', timeout: 20000 })
  await evalJson<boolean>(m, MEDIA_LOG)
  const started = Date.now()
  await m.tapOn({ id: 'replay-speaker' })
  await cardUntil(
    m,
    'the final',
    text => text.includes("That's the ballgame"),
    600000
  )
  await wait(12000)
  const media = await mediaEvents(m)
  const plays = media.filter(event => event.type === 'play')
  const lines = [
    '# playback/replay-web/game-replay#final-announcer',
    ...media
      .slice(-8)
      .map(
        event =>
          `${((event.t - started) / 1000).toFixed(2).padStart(7)}s  ${event.type.padEnd(6)} card: ${event.card}`
      ),
    `# sentences read: ${plays.length}; the last: ${plays.at(-1)?.card ?? ''}`
  ]
  await writeFile(
    join(artifactsDir(), 'final-announcer.log'),
    `${lines.join('\n')}\n`
  )
  console.log(lines.slice(-4).join('\n'))
  assert.ok(
    (plays.at(-1)?.card ?? '').includes("That's the ballgame"),
    'the final call was not read'
  )
  assert.deepEqual(overlaps(media), [])
}

/**
 * With no speech on the server, the replay still offers its volume button,
 * and turning it on asks for no sentence.
 */
async function noAnnouncer(m: Device): Promise<void> {
  await signInWeb(m, LEAGUE)
  await m.openBrowser({
    url: `${webOrigin()}/games/${worldGame('finalGame')}/replay`
  })
  await m.assertVisible({ id: 'game-replay', timeout: 20000 })
  await evalJson<boolean>(m, RESOURCE_LOG)
  await m.assertVisible({ id: 'replay-exit' })
  await m.assertVisible({ id: 'replay-speaker' })
  await m.tapOn({ id: 'replay-speaker' })
  await m.assertVisible({ text: 'Mute game sounds' })
  // Long enough for the next steps' sentences to have been fetched ahead.
  await wait(8000)
  const requests = await evalJson<NarrationRequest[]>(m, NARRATION_REQUESTS)
  assert.deepEqual(requests, [], 'the page asked for a sentence')
  // Nor did the server hear of one: the API requests the stack's fault
  // server forwarded for this world's game, ever.
  const forwarded = (await stackControl(run().ctx).call(
    'GET',
    `requests?since=0&path=${encodeURIComponent(`/api/v1/games/${worldGame('finalGame')}/narrations`)}`
  )) as { requests: Array<{ path: string }> }
  assert.ok(
    !forwarded.requests.some(request => request.path.includes('/narrations')),
    'the server was asked for a sentence'
  )
  await shot(m, 'replay-no-announcer')
}

/** A game's replay, or its live view, straight from its address. */
async function openReplay(m: Device, gameId: string): Promise<void> {
  await m.openBrowser({
    url: `${webOrigin()}/games/${gameId}/replay`
  })
  await m.assertVisible({ id: 'game-replay', timeout: 30000 })
}

interface Card {
  t: number
  text: string
}

const cards = async (m: Device): Promise<Card[]> =>
  await evalJson<Card[]>(m, 'return window.__cards ?? []')

/** A sentence of the game, not "Play ball!", a rewind's words or nothing. */
const isEvent = (text: string): boolean =>
  text !== '' && !text.startsWith('Play ball!') && !text.startsWith('Rewind to')

/** Waits until `count` more game sentences have been shown, and returns the last. */
async function eventsAfter(
  m: Device,
  from: number,
  count: number,
  ms = 120000
): Promise<Card> {
  const deadline = Date.now() + ms
  for (;;) {
    const seen = (await cards(m)).filter(
      card => card.t > from && isEvent(card.text)
    )
    if (seen.length >= count) return seen[count - 1]
    assert.ok(Date.now() < deadline, `fewer than ${count} sentences`)
    await wait(200)
  }
}

/** Taps rewind and returns the card's words and when they showed. */
async function tapRewind(m: Device): Promise<Card> {
  const tapped = Date.now()
  await m.tapOn({ id: 'replay-rewind' })
  const deadline = Date.now() + 5000
  for (;;) {
    const words = (await cards(m)).find(
      card => card.t >= tapped - 50 && card.text.startsWith('Rewind to')
    )
    if (words != null) return words
    assert.ok(Date.now() < deadline, 'the card never said where it went')
    await wait(100)
  }
}

/** The card's newest line: the sentence or the rewind's words. */
const LINE = `document.querySelector('[data-testid="replay-play-card-line"]')?.textContent ?? ''`

/** The card and the box score's places, and the two buttons' margins. */
const GEOMETRY = `
  const rect = id => document.querySelector('[data-testid="' + id + '"]')?.getBoundingClientRect();
  const card = rect('replay-play-card'), box = rect('replay-box-score');
  const rewind = rect('replay-rewind'), pause = rect('replay-pause');
  return {
    cardHeight: card ? Math.round(card.height * 10) / 10 : null,
    boxTop: box ? Math.round(box.top * 10) / 10 : null,
    rewind: rewind ? [Math.round(rewind.left), Math.round(innerHeight - rewind.bottom), Math.round(rewind.width)] : null,
    pause: pause ? [Math.round(innerWidth - pause.right), Math.round(innerHeight - pause.bottom), Math.round(pause.width)] : null
  };
`

interface Geometry {
  cardHeight: number | null
  boxTop: number | null
  rewind: number[] | null
  pause: number[] | null
}

/**
 * The drawn box score against the scrolling element's client box: the gap
 * from its left edge to the leftmost cell and from the rightmost cell to its
 * right edge, which leaves out the scrollbar.
 */
const CENTRING = `
  const scroll = document.querySelector('[data-testid="replay-box-score"]');
  const column = document.querySelector('[data-testid="replay-box-score-column"]');
  const box = scroll.getBoundingClientRect();
  const left = box.left + scroll.clientLeft, right = left + scroll.clientWidth;
  const cells = [...column.querySelectorAll('[dir="auto"]')].map(n => n.getBoundingClientRect()).filter(r => r.width > 0);
  const minLeft = Math.min(...cells.map(r => r.left)), maxRight = Math.max(...cells.map(r => r.right));
  const note = [...scroll.querySelectorAll('[dir="auto"]')].find(n => (n.textContent ?? '').startsWith('Stats from'));
  const noteRect = note?.getBoundingClientRect();
  const sideways = [...scroll.querySelectorAll('*')].find(n => n.scrollWidth > n.clientWidth + 1 && ['auto', 'scroll'].includes(getComputedStyle(n).overflowX));
  return {
    left: Math.round((minLeft - left) * 10) / 10,
    right: Math.round((right - maxRight) * 10) / 10,
    overflow: sideways ? sideways.scrollWidth - sideways.clientWidth : 0,
    note: noteRect ? { inColumn: column.contains(note), align: getComputedStyle(note).textAlign } : null
  };
`

interface Centring {
  left: number
  right: number
  /** How far the stats scroll sideways, when they are wider than the box. */
  overflow: number
  note: { inColumn: boolean; align: string } | null
}

async function centred(m: Device, what: string): Promise<Centring> {
  const measured = await evalJson<Centring>(m, CENTRING)
  console.log(
    `${what}: gaps ${measured.left} / ${measured.right}, sideways ${measured.overflow}`
  )
  // Centred when it fits. Wider than the window (develop 3e0e1d4a7 added
  // its pitch and strike columns, and a droplet's fonts set wider), it
  // scrolls sideways from the left edge instead (7447e7314).
  if (measured.overflow > 0)
    assert.ok(
      measured.left >= 0,
      `${what}: the box score scrolls sideways but starts off the left, ${measured.left}`
    )
  else
    assert.ok(
      Math.abs(measured.left - measured.right) <= 1,
      `${what}: the box score is off centre, ${measured.left} against ${measured.right}`
    )
  return measured
}

/**
 * The replay's controls and box score at the first pitch, paused, at a
 * phone's size and a tablet's, and at two phone browsers' with their
 * toolbars. (`PHASE` is `after`, this checkout's; the base build without
 * rewind was captured as `before` once, and is not a test.)
 */
async function controls(): Promise<void> {
  const phase = PHASE
  const sizes: Array<readonly [string, string, string | null]> = [
    ['402x874', `replay-controls-${phase}`, `box-score-end-${phase}`],
    ['1024x1366', `box-score-centred-${phase}`, null]
  ]
  // A phone's browser with its toolbars: too short for three lines of card.
  if (phase === 'after')
    for (const size of ['393x660', '375x667'])
      sizes.push([
        size,
        `replay-controls-${size}-after`,
        `box-score-end-${size}-after`
      ])
  for (const [size, name, end] of sizes) {
    const m = await attachWeb(size, `controls${size}`)
    try {
      await signInWeb(m, LEAGUE)
      await openReplay(m, worldGame('finalGame'))
      await evalJson<boolean>(m, CARD_LOG)
      // A window too short for one line of the card draws none: the first
      // pitch is then waited for by the replay's pace.
      await wait(3000)
      const drawn = await evalJson<boolean>(
        m,
        `return document.querySelector('[data-testid="replay-play-card"]') != null`
      )
      if (drawn) await eventsAfter(m, 0, 1, 30000)
      else await wait(6000)
      await m.tapOn({ id: 'replay-pause' })
      await wait(1000)
      await shot(m, name)
      const has = await evalJson<boolean>(
        m,
        `return document.querySelector('[data-testid="replay-rewind"]') != null`
      )
      assert.ok(has, `rewind button on ${phase}`)
      if (phase === 'after') await controlPlaces(m, size)
      if (end != null) await boxScoreEnd(m, phase, end)
    } finally {
      await closeWeb(m)
    }
  }
}

/**
 * Where `after` puts the replay's controls, in a browser with no insets: the
 * volume button at the top left and the X at the top right, both 48 square;
 * rewind at the bottom left and pause at the bottom right, 16 from the
 * bottom and their sides; and the field's canvas from the window's top.
 * On a tall window, the play card, when it is drawn, ends above the buttons'
 * tops, and the deck below it is at least DECK_MIN tall; with no card, the
 * deck starts below the catcher's nameplate. The play card's and
 * the deck's places, and the card's lines, are logged with them.
 */
async function controlPlaces(m: Device, size: string): Promise<void> {
  const places = await evalJson<{
    width: number
    height: number
    rects: Record<
      string,
      { left: number; top: number; right: number; bottom: number } | null
    >
  }>(
    m,
    `const rect = selector => {
      const node = document.querySelector(selector)
      if (node == null) return null
      const { left, top, right, bottom } = node.getBoundingClientRect()
      return { left, top, right, bottom }
    }
    return {
      width: window.innerWidth,
      height: window.innerHeight,
      rects: {
        speaker: rect('[data-testid="replay-speaker"]'),
        exit: rect('[data-testid="replay-exit"]'),
        rewind: rect('[data-testid="replay-rewind"]'),
        pause: rect('[data-testid="replay-pause"]'),
        canvas: rect('[data-testid="replay-field"] canvas') ??
          rect('[data-testid="replay-field"]'),
        card: rect('[data-testid="replay-play-card"]'),
        words: rect('[data-testid="replay-play-card-words"]'),
        deck: rect('[data-testid="replay-deck"]')
      }
    }`
  )
  console.log(`controls ${size}: ${JSON.stringify(places)}`)
  const { width, height, rects } = places
  const at = (name: string): NonNullable<(typeof rects)[string]> => {
    const found = rects[name]
    assert.ok(found != null, `no ${name} at ${size}`)
    return found
  }
  const near = (actual: number, expected: number, what: string): void => {
    assert.ok(
      Math.abs(actual - expected) <= 1,
      `${what} at ${size}: ${actual}, not ${expected}`
    )
  }
  const speaker = at('speaker')
  const exit = at('exit')
  for (const [name, button] of [
    ['the volume button', speaker],
    ['the X', exit]
  ] as const) {
    near(button.right - button.left, 48, `${name}'s width`)
    near(button.bottom - button.top, 48, `${name}'s height`)
    near(button.top, 8, `${name}'s top`)
  }
  near(speaker.left, 8, "the volume button's left")
  // The X ends the field's column: the window, or the window less the box
  // score's column on a wide window or a tablet.
  near(at('canvas').right - exit.right, 8, "the X's right")
  const rewind = at('rewind')
  const pause = at('pause')
  near(rewind.left, 16, "rewind's left")
  near(width - pause.right, 16, "pause's right")
  near(height - rewind.bottom, 16, "rewind's bottom")
  near(height - pause.bottom, 16, "pause's bottom")
  near(at('canvas').top, 0, "the canvas's top")
  const deck = rects.deck
  if (deck == null) return
  // A tall window: with a card, the card ends above the buttons and the box
  // score keeps DECK_MIN; with none, the deck starts below the catcher's
  // nameplate, under DECK_MIN, leaving the plate in view.
  const buttons = Math.min(rewind.top, pause.top)
  const { card, words } = rects
  const lines =
    words == null ? 0 : Math.round((words.bottom - words.top) / LINE_HEIGHT)
  console.log(
    `controls ${size}: card ${card == null ? 'none' : `${card.top}–${card.bottom}, ${lines} lines`}, deck from ${deck.top} (${height - deck.top} tall), buttons from ${buttons}`
  )
  if (card == null)
    assert.ok(
      height - deck.top <= DECK_MIN + 0.5,
      `the deck at ${size} is ${height - deck.top} tall with no card, over ${DECK_MIN}`
    )
  else {
    assert.ok(
      height - deck.top >= DECK_MIN - 0.5,
      `the deck at ${size} is ${height - deck.top} tall, under ${DECK_MIN}`
    )
    assert.ok(
      card.bottom <= buttons,
      `the card at ${size} ends at ${card.bottom}, below the buttons' top ${buttons}`
    )
    assert.ok(
      lines >= 1 && lines <= 3,
      `the card at ${size} has ${lines} lines`
    )
  }
}

/** The replay deck's least height (GameReplayScreen's DECK_MIN). */
const DECK_MIN = 160
/** One line of the card's words (ReplayPlayCard's ANNOUNCER_LINE_HEIGHT). */
const LINE_HEIGHT = 20

/**
 * The box score scrolled to its end: the screenshot `name`, and the last
 * row's bottom against the tops of rewind and pause, which `after` requires
 * it to clear.
 */
async function boxScoreEnd(
  m: Device,
  phase: string,
  name: string
): Promise<void> {
  const edges = await evalJson<{ last: number; buttons: number }>(
    m,
    `const box = document.querySelector('[data-testid="replay-box-score"]')
    box.scrollTop = box.scrollHeight
    const content = box.firstElementChild
    const padding = parseFloat(getComputedStyle(content).paddingBottom)
    const tops = ['replay-rewind', 'replay-pause'].map(id =>
      document.querySelector('[data-testid="' + id + '"]').getBoundingClientRect().top)
    return {
      last: content.getBoundingClientRect().bottom - padding,
      buttons: Math.min(...tops)
    }`
  )
  await wait(500)
  await shot(m, name)
  console.log(
    `${name}: last row bottom ${edges.last}, buttons top ${edges.buttons}`
  )
  if (phase === 'after')
    assert.ok(edges.last <= edges.buttons, 'the last row clears the buttons')
}

async function board(): Promise<void> {
  const phase = PHASE
  const scorer = await attachWeb('402x874', 'boardScorer')
  try {
    await signInWeb(scorer, SCORER)
    await scorer.openBrowser({
      url: `${webOrigin()}/games/${worldGame('inProgressGame')}/score`
    })
    await scorer.assertVisible({ text: 'Ball', timeout: 30000 })
    // The board is drawn in a task after the render that brought it.
    await wait(2000)
    await shot(scorer, `scoring-board-${phase}`)
    await tapButton(scorer, 'Ball')
    await wait(2000)
    const ball = join(artifactsDir(), `scoring-board-${phase}-ball.png`)
    await writeFile(ball, await scorer.screenshot())
    console.log(`after one ball: ${ball}`)
  } finally {
    await closeWeb(scorer)
  }
  const m = await attachWeb('402x874', 'boardReplay')
  try {
    await signInWeb(m, LEAGUE)
    await openReplay(m, worldGame('finalGame'))
    await evalJson<boolean>(m, CARD_LOG)
    await eventsAfter(m, 0, 1, 30000)
    await m.tapOn({ id: 'replay-pause' })
    await wait(1000)
    await shot(m, `replay-board-${phase}`)
  } finally {
    await closeWeb(m)
  }
}

async function rewind(): Promise<void> {
  const out = artifactsDir()
  const log: string[] = ['# playback/replay-web/game-replay#rewind']
  const started = Date.now()
  const note = (line: string): void => {
    const entry = `${((Date.now() - started) / 1000).toFixed(1).padStart(6)}s  ${line}`
    log.push(entry)
    console.log(entry)
  }
  const m = await attachWeb('402x874', 'rewind')
  try {
    await signInWeb(m, LEAGUE)
    await openReplay(m, worldGame('finalGame'))
    await evalJson<boolean>(m, CARD_LOG)
    // The box score at "Play ball!", read by R4 for R13: on a droplet the
    // first pitch can come before a look straight after the replay opens.
    let boxAtStart = ''
    const geometry = await evalJson<Geometry>(m, GEOMETRY)
    note(
      `buttons: rewind [left, bottom, width] ${JSON.stringify(geometry.rewind)}, pause [right, bottom, width] ${JSON.stringify(geometry.pause)}`
    )
    // The same distance from the bottom and from their side, the same size.
    assert.ok(geometry.rewind != null && geometry.pause != null)
    assert.deepEqual(geometry.rewind, geometry.pause)
    assert.equal(geometry.rewind[2], 56)
    const phone = await centred(m, 'box score at 402 x 874')
    note(`box score at 402: left gap ${phone.left}, right gap ${phone.right}`)

    // R4: at "Play ball!", a tap starts the game again from its first pitch.
    // The replay plays on by itself from "Play ball!", which it shows only for
    // a moment: opened again and tapped at once, and the page's own log of
    // the card says whether the tap came while it showed. A droplet can be
    // slower than that moment, so a tap that came after it opens it again.
    let words: Card | undefined
    for (let attempt = 1; words == null; attempt++) {
      assert.ok(attempt <= 4, 'R4: no tap came while the card said Play ball!')
      // From the game hero's Replay button, as a reader comes to it: the
      // replay starts as it mounts, where a load of its own address spends
      // the moment on loading the app.
      await openGame(m, worldGame('finalGame'))
      await tapHeroReplay(m, 'Replay')
      await evalJson<boolean>(m, CARD_LOG)
      // Pressed from the page as the card first says "Play ball!": its two
      // seconds are shorter than a driver's tap on a droplet. What a tap at
      // "Play ball!" does is the check; the rewinds after it are tapped.
      const { card: now, box, at } = await firstCard(m, true)
      note(`R4 attempt ${attempt}: opened at ${now}`)
      if (!now.startsWith('Play ball!')) continue
      const deadline = Date.now() + 5000
      for (;;) {
        words = (await cards(m)).find(
          card => card.t >= at && card.text.startsWith('Rewind to')
        )
        if (words != null) break
        assert.ok(Date.now() < deadline, 'the card never said where it went')
        await wait(100)
      }
      boxAtStart = box
    }
    note(`R4 at Play ball!: ${words.text}`)
    assert.ok(words.text.startsWith('Rewind to top of first'))

    // R13 and R1: paused after two sentences, a tap; the card keeps its
    // height and the box score its place, and the box score is back to zero.
    const second = await eventsAfter(m, words.t, 2)
    note(`two sentences in: ${second.text}`)
    await m.tapOn({ id: 'replay-pause' })
    await wait(500)
    const before = await evalJson<Geometry>(m, GEOMETRY)
    words = await tapRewind(m)
    const during = await evalJson<Geometry>(m, GEOMETRY)
    note(`R13 paused tap: ${words.text}`)
    assert.ok(words.text.startsWith('Rewind to top of first'))
    assert.ok(words.text.includes('Paused'))
    await wait(2600)
    const afterwards = await evalJson<Geometry>(m, GEOMETRY)
    const line = await evalJson<string>(m, `return ${LINE}`)
    note(
      `R13 after the words: ${line}; card heights ${before.cardHeight} / ${during.cardHeight} / ${afterwards.cardHeight}; box tops ${before.boxTop} / ${during.boxTop} / ${afterwards.boxTop}`
    )
    assert.equal(line, 'Play ball!')
    assert.equal(during.cardHeight, before.cardHeight)
    assert.equal(afterwards.cardHeight, before.cardHeight)
    assert.equal(during.boxTop, before.boxTop)
    assert.equal(afterwards.boxTop, before.boxTop)
    const boxNow = await evalJson<string>(
      m,
      `return document.querySelector('[data-testid="replay-box-score"]').textContent`
    )
    assert.equal(boxNow, boxAtStart, 'the box score is not back at the start')
    await m.tapOn({ id: 'replay-pause' })

    // R1 unpaused: the first pitch about two seconds after the tap.
    await eventsAfter(m, Date.now(), 2)
    words = await tapRewind(m)
    const first = await eventsAfter(m, words.t, 1, 15000)
    note(
      `R1 tap: ${words.text}; then after ${first.t - words.t} ms: ${first.text}`
    )
    assert.ok(words.text.startsWith('Rewind to top of first'))
    assert.ok(first.t - words.t >= 1700 && first.t - words.t <= 3500)

    // R2: one sentence into the bottom of the 1st goes back to the top.
    const bottom = await cardUntil(
      m,
      'the bottom of the 1st',
      text => text.startsWith('Mookie B steps in'),
      240000
    )
    note(`one sentence into the bottom: ${bottom}`)
    words = await tapRewind(m)
    note(`R2 tap: ${words.text}`)
    assert.ok(words.text.startsWith('Rewind to top of first'))

    // R3: two sentences into the top of the 2nd, a tap, then another.
    const ended = await cardUntil(
      m,
      'the end of the 1st',
      text => text.includes('End of the 1st'),
      480000
    )
    const endedAt = (await cards(m)).findLast(card => card.text === ended)!.t
    await eventsAfter(m, endedAt, 2, 60000)
    const recorder = startRecorder(m)
    words = await tapRewind(m)
    note(`R3 tap: ${words.text}`)
    assert.ok(words.text.startsWith('Rewind to top of second'))
    await shot(m, 'rewind-notice')
    await wait(700)
    words = await tapRewind(m)
    note(`R3 second tap: ${words.text}`)
    assert.ok(words.text.startsWith('Rewind to bottom of first'))
    const resumed = await eventsAfter(m, words.t, 1, 15000)
    note(`then after ${resumed.t - words.t} ms: ${resumed.text}`)
    await wait(1500)
    await recorder.stop(join(out, 'rewind-fade.mp4'))

    // R5: paused two sentences into the top of the 2nd, a tap; the words
    // fade while paused, leaving the last sentence of the bottom of the 1st.
    const endedAgain = await cardUntil(
      m,
      'the end of the 1st again',
      text => text.includes('End of the 1st'),
      240000
    )
    const endedAgainAt = (await cards(m)).findLast(
      card => card.text === endedAgain
    )!.t
    await eventsAfter(m, endedAgainAt, 2, 60000)
    await m.tapOn({ id: 'replay-pause' })
    words = await tapRewind(m)
    note(`R5 paused tap: ${words.text}`)
    assert.ok(words.text.startsWith('Rewind to top of second'))
    await wait(2600)
    const left = await evalJson<string>(m, `return ${CARD}`)
    note(`R5 after the words: ${left}`)
    assert.ok(left.includes('End of the 1st') && left.includes('Paused'))
    // On play the detail turns from "Paused" back to the count; the next
    // sentence comes after the words' two seconds.
    const sentence = left.slice(0, left.lastIndexOf('Paused'))
    const played = Date.now()
    await m.tapOn({ id: 'replay-pause' })
    const next = await cardUntil(
      m,
      'the next sentence',
      text => isEvent(text) && !text.startsWith(sentence),
      15000
    )
    const nextAt = Date.now()
    note(`R5 play: after ${nextAt - played} ms: ${next}`)
    assert.ok(nextAt - played >= 1700)

    // R6: at the end, the pause button goes and rewind stays.
    const deadline = Date.now() + 900000
    while (
      await evalJson<boolean>(
        m,
        `return document.querySelector('[data-testid="replay-pause"]') != null`
      )
    ) {
      assert.ok(Date.now() < deadline, 'the replay never ended')
      await wait(1000)
    }
    note(`R6 ended: ${await evalJson<string>(m, `return ${CARD}`)}`)
    words = await tapRewind(m)
    note(`R6 tap: ${words.text}`)
    assert.ok(words.text.startsWith('Rewind to top of third'))
    await m.assertVisible({ id: 'replay-pause', timeout: 5000 })
  } finally {
    await closeWeb(m)
  }

  // R13 at a tablet's size, on the final game and on the game whose first
  // innings were imported: posted before the scorer took over, they carry
  // records, so it replays from its first play with no imported-innings note.
  const tablet = await attachWeb('1024x1366', 'rewindTablet')
  try {
    await signInWeb(tablet, LEAGUE)
    for (const gameId of [
      worldGame('finalGame'),
      worldGame('importedThenScoredGame')
    ]) {
      await openReplay(tablet, gameId)
      await evalJson<boolean>(tablet, CARD_LOG)
      await eventsAfter(tablet, 0, 1, 30000)
      const measured = await centred(tablet, `${gameId} at 1024 x 1366`)
      note(
        `${gameId} at 1024: left gap ${measured.left}, right gap ${measured.right}, note ${JSON.stringify(measured.note)}`
      )
      assert.equal(measured.note, null, `${gameId}: an imported-innings note`)
      const geometry = await evalJson<Geometry>(tablet, GEOMETRY)
      assert.deepEqual(geometry.rewind, geometry.pause)
    }
  } finally {
    await closeWeb(tablet)
  }
  await writeFile(join(out, 'rewind-e2e.log'), `${log.join('\n')}\n`)
}

async function rewindLive(): Promise<void> {
  const out = artifactsDir()
  const log: string[] = ['# playback/replay-web/game-replay#rewind-live']
  const started = Date.now()
  const note = (line: string): void => {
    const entry = `${((Date.now() - started) / 1000).toFixed(1).padStart(6)}s  ${line}`
    log.push(entry)
    console.log(entry)
  }
  const viewer = await attachWeb('402x874', 'rewindViewer')
  const scorer = await attachWeb('402x874', 'rewindScorer')
  try {
    await signInWeb(scorer, SCORER)
    await scorer.openBrowser({
      url: `${webOrigin()}/games/${worldGame('inProgressGame')}/score`
    })
    await scorer.assertVisible({ text: 'Ball', timeout: 30000 })
    await signInWeb(viewer, DIVISION)
    await openReplay(viewer, worldGame('inProgressGame'))
    await evalJson<boolean>(viewer, CARD_LOG)
    const opened = await cardUntil(
      viewer,
      'the card',
      text => text !== '',
      15000
    )
    note(`opened on: ${opened}`)
    const words = await tapRewind(viewer)
    note(`R7 tap: ${words.text}`)
    assert.ok(words.text.startsWith('Rewind to bottom of second'))
    // The scorer goes on meanwhile.
    await tapButton(scorer, 'Ball')
    const ballAt = Date.now()
    note('the scorer throws a ball')
    // The rewound steps at replay pace, then the scorer's ball.
    const played: Card[] = []
    const deadline = Date.now() + 300000
    for (;;) {
      const seen = (await cards(viewer)).filter(
        card => card.t > words.t && isEvent(card.text)
      )
      played.splice(0, played.length, ...seen)
      const last = seen.at(-1)
      if (last != null && Date.now() - last.t > 8000) break
      assert.ok(Date.now() < deadline, 'the rewound steps never ended')
      await wait(500)
    }
    const gaps = played.slice(1).map((card, i) => card.t - played[i].t)
    note(`R7: ${played.length} steps after the tap, gaps ${gaps.join(', ')} ms`)
    for (const card of played) note(`  ${card.text}`)
    // Replay pace: a lineup change's two seconds, a pitch's four and a half;
    // never a live slot (a second and a half) or a hurried one.
    assert.ok(Math.min(...gaps) >= 1900, 'the rewound steps were hurried')
    assert.ok(Math.max(...gaps) >= 4000, 'no pitch took a replay slot')
    assert.ok(played.at(-1)!.t > ballAt, "the scorer's ball never played")
    // Live again: the next pitch within a live slot.
    const before = await evalJson<string>(viewer, `return ${CARD}`)
    await tapButton(scorer, 'Called Strike')
    const tapped = Date.now()
    const shown = await cardUntil(
      viewer,
      'the strike',
      text => text !== before,
      10000
    )
    note(`live again: the strike after ${Date.now() - tapped} ms: ${shown}`)
    assert.ok(Date.now() - tapped < 3000)
  } finally {
    await closeWeb(viewer)
    await closeWeb(scorer)
  }
  await writeFile(join(out, 'rewind-live.log'), `${log.join('\n')}\n`)
}

/**
 * The played span of each sentence in a media log: from its play to its
 * pause or end, by the card it was played for.
 */
function playedSpans(
  events: readonly MediaEvent[]
): Array<{ card: string; seconds: number | null }> {
  const spans: Array<{ card: string; seconds: number | null }> = []
  for (const [index, event] of events.entries()) {
    if (event.type !== 'play') continue
    const stop = events
      .slice(index + 1)
      .find(other => other.src === event.src && other.type !== 'play')
    spans.push({
      card: event.card,
      seconds:
        stop == null || stop.type === 'ended' ? null : (stop.t - event.t) / 1000
    })
  }
  return spans
}

/** A game's timeline and the announcer's sentences, as the server reads them. */
async function narratedGame(gameId: string): Promise<{
  client: TeamStationClient
  timeline: ReturnType<typeof replayTimelineOf>
  narrations: ReturnType<typeof narrateTimeline>
}> {
  const token = await tokenFor(LEAGUE)
  const client = new TeamStationClient({
    baseUrl: apiBase(),
    token
  })
  const [game, stored] = await Promise.all([
    client.game(gameId),
    client.gameEvents(gameId)
  ])
  const context = replayContextOf(game, stored)
  assert.ok(context != null, 'no context')
  const timeline = replayTimelineOf(stored, context)
  return { client, timeline, narrations: narrateTimeline(timeline) }
}

/** The audio heard, clip by clip, each cut where it was stopped. */
async function heardAudio(
  gameId: string,
  spans: ReadonlyArray<{ card: string; seconds: number | null }>,
  path: string
): Promise<string[]> {
  const { client, timeline, narrations } = await narratedGame(gameId)
  const dir = await mkdtemp(join(artifactsDir(), 'heard-'))
  const files: string[] = []
  const keys: string[] = []
  for (const [index, span] of spans.entries()) {
    const step = timeline.steps.find(candidate => {
      const text = narrations.get(candidate.key)?.text ?? ''
      return text !== '' && span.card.startsWith(text)
    })
    assert.ok(step != null, `no step reads ${span.card}`)
    keys.push(step.key)
    const whole = join(dir, `${index}-whole.mp3`)
    await writeFile(
      whole,
      Buffer.from(
        await (
          await client.narrationAudio(gameId, {
            key: step.key,
            count: step.actions.length
          })
        ).arrayBuffer()
      )
    )
    const cut = join(dir, `${index}.mp3`)
    clipAudio(whole, cut, span.seconds)
    files.push(cut)
  }
  joinAudio(files, path, artifactsDir())
  return keys
}

/**
 * Keeps every request the page makes in its resource timing buffer: the
 * app's client holds its own copy of `fetch`, so a wrapper would see none.
 */
const RESOURCE_LOG = `
  performance.setResourceTimingBufferSize(100000);
  return true;
`

/** The page's narration requests so far: each step key and count, with its time. */
const NARRATION_REQUESTS = `
  return performance.getEntriesByType('resource')
    .map(entry => ({ entry, found: /\\/narrations\\/([^?]+)\\?count=(\\d+)/.exec(entry.name) }))
    .filter(({ found }) => found != null)
    .map(({ entry, found }) => ({ t: Math.round(performance.timeOrigin + entry.startTime), key: found[1], count: Number(found[2]) }));
`

interface NarrationRequest {
  t: number
  key: string
  count: number
}

async function rewindAnnouncer(m: Device): Promise<void> {
  const out = artifactsDir()
  await signInWeb(m, LEAGUE)
  await openReplay(m, worldGame('finalGame'))
  await evalJson<boolean>(m, MEDIA_LOG)
  await evalJson<boolean>(m, CARD_LOG)
  await evalJson<boolean>(m, RESOURCE_LOG)
  const started = Date.now()
  await m.tapOn({ id: 'replay-speaker' })
  await m.assertVisible({ text: 'Mute game sounds' })
  // Through the 1st, read aloud, to two sentences into the top of the 2nd.
  const ended = await cardUntil(
    m,
    'the end of the 1st',
    text => text.includes('End of the 1st'),
    480000
  )
  const endedAt = (await cards(m)).findLast(card => card.text === ended)!.t
  const deadline = Date.now() + 120000
  let second: MediaEvent | undefined
  for (;;) {
    const plays = (await mediaEvents(m)).filter(
      event =>
        event.type === 'play' &&
        event.t > endedAt &&
        !event.card.includes('End of the 1st')
    )
    if (plays.length >= 2) {
      second = plays[1]
      break
    }
    assert.ok(Date.now() < deadline, 'no second sentence in the 2nd')
    await wait(100)
  }
  await wait(1000)
  const words = await tapRewind(m)
  assert.ok(words.text.startsWith('Rewind to top of second'), words.text)
  // The rewound steps read again: three more sentences.
  for (;;) {
    const plays = (await mediaEvents(m)).filter(
      event => event.type === 'play' && event.t > words.t
    )
    if (plays.length >= 3) break
    assert.ok(Date.now() < deadline + 120000, 'nothing read after the tap')
    await wait(200)
  }
  await m.tapOn({ id: 'replay-speaker' })
  const events = await mediaEvents(m)
  const requests = await evalJson<NarrationRequest[]>(m, NARRATION_REQUESTS)
  assert.ok(
    requests.some(request => request.t > words.t),
    'no narration request seen after the tap'
  )
  const stopped = events.find(
    event =>
      event.type === 'pause' &&
      event.src === second.src &&
      event.t >= words.t - 100 &&
      event.t <= words.t + 800
  )
  assert.ok(stopped != null, 'the tap did not stop the sentence')
  const after = events.filter(
    event => event.type === 'play' && event.t > words.t
  )
  const firstOfSecond = events.find(
    event =>
      event.type === 'play' &&
      event.t > endedAt &&
      !event.card.includes('End of the 1st')
  )!
  assert.equal(
    after[0].card.split('·')[0].slice(0, 30),
    firstOfSecond.card.split('·')[0].slice(0, 30),
    'the half was not read again from its first sentence'
  )
  assert.ok(
    after.every(event => !event.card.includes('End of the 1st')),
    'the sentence before the half was read again'
  )
  const { timeline, narrations } = await narratedGame(worldGame('finalGame'))
  const endKey = timeline.steps.find(step =>
    (narrations.get(step.key)?.text ?? '').includes('End of the 1st')
  )!.key
  assert.ok(
    requests.every(request => request.t <= words.t || request.key !== endKey),
    'the sentence before the half was fetched again'
  )
  const spans = playedSpans(events.filter(event => event.t >= endedAt - 50))
  const keys = await heardAudio(
    worldGame('finalGame'),
    spans,
    join(out, 'rewind-announcer.mp3')
  )
  const at = (t: number): string =>
    `${((t - started) / 1000).toFixed(2).padStart(7)}s`
  const lines = [
    '# playback/replay-web/game-replay#rewind-announcer',
    `# the tap: ${at(words.t).trim()}, two sentences into the top of the 2nd: ${words.text}`,
    `# the step before the half, the end of the 1st: ${endKey}; requested after the tap: no; read after the tap: no`,
    "# the announcer's element:",
    ...events.map(
      event =>
        `${at(event.t)}  ${event.type.padEnd(6)} ${event.src.slice(-8)}  card: ${event.card}`
    ),
    '# narration requests from the page (step key, count):',
    ...requests.map(
      request =>
        `${at(request.t)}  GET narrations/${request.key}?count=${request.count}${request.t > words.t ? '   (after the tap)' : ''}`
    ),
    `# heard from the end of the 1st on, in order (cut where stopped): ${keys.map((key, i) => `${key}${spans[i].seconds == null ? '' : ` (${spans[i].seconds.toFixed(2)} s)`}`).join(' ')} -> rewind-announcer.mp3`
  ]
  await writeFile(join(out, 'rewind-announcer.log'), `${lines.join('\n')}\n`)
  console.log(lines.slice(1, 3).concat(lines.slice(-1)).join('\n'))
}

/**
 * The scorer puts a ball in play while a division member follows: nothing
 * shows until the ball is placed, then the hit and its result. (`PHASE` is
 * `after`; the base build was only recorded, as `before`.)
 */
async function liveInPlay(): Promise<void> {
  const phase = PHASE
  const out = artifactsDir()
  const log: string[] = [
    `# playback/replay-web/game-replay#live-in-play (${phase})`
  ]
  const started = Date.now()
  const note = (line: string): void => {
    const entry = `${((Date.now() - started) / 1000).toFixed(1).padStart(6)}s  ${line}`
    log.push(entry)
    console.log(entry)
  }
  const viewer = await attachWeb('402x874', 'inPlayViewer')
  const scorer = await attachWeb('402x874', 'inPlayScorer')
  let recorder: Recorder | undefined
  try {
    await signInWeb(scorer, SCORER)
    await scorer.openBrowser({
      url: `${webOrigin()}/games/${worldGame('inProgressGame')}/score`
    })
    await scorer.assertVisible({ text: 'Ball', timeout: 30000 })
    await signInWeb(viewer, DIVISION)
    await openReplay(viewer, worldGame('inProgressGame'))
    await evalJson<boolean>(viewer, CARD_LOG)
    const opened = await cardUntil(
      viewer,
      'the card',
      text => text !== '',
      15000
    )
    note(`opened on: ${opened}`)
    recorder = startRecorder(viewer)
    await wait(1500)
    await tapButton(scorer, 'Swing in Play')
    await tapButton(scorer, 'Single')
    const chosen = Date.now()
    note('the scorer chooses Single; the ball is not placed yet')
    await wait(5000)
    const meanwhile = (await cards(viewer)).filter(card => card.t > chosen)
    note(
      `while unplaced: ${meanwhile.length === 0 ? 'the card did not change' : meanwhile.map(card => card.text).join(' | ')}`
    )
    // Out to left field, well away from where an unplaced ball is aimed.
    await untilControl(
      scorer,
      'Tap or drag a player to where the ball was fielded'
    )
    const field = maestroDriver(scorer)
    await placeFielder(field, 'LF')
    await setTrajectory(field)
    const accepted = Date.now()
    note('the scorer places the ball in left field and accepts its trajectory')
    const shown = await cardUntil(
      viewer,
      'the single',
      text => text.includes('single'),
      10000
    )
    note(`shown after ${Date.now() - accepted} ms: ${shown}`)
    await wait(6000)
    if (phase === 'after') {
      assert.equal(
        meanwhile.length,
        0,
        'the card changed before the ball was placed'
      )
      assert.ok(shown.includes('left'), `not to left field: ${shown}`)
      assert.ok(Date.now() - accepted < 12000)
    }
  } finally {
    await recorder?.stop(join(out, `live-in-play-${phase}.mp4`))
    await closeWeb(viewer)
    await closeWeb(scorer)
  }
  await writeFile(join(out, `live-in-play-${phase}.log`), `${log.join('\n')}\n`)
}

/**
 * A division member follows the game in progress while the scorer's own
 * session puts a runner out stealing second, then throws a Ball.
 */
async function liveCaughtStealing(): Promise<void> {
  const viewer = await attachWeb('402x874', 'viewer')
  const gameId = worldGame('inProgressGame')
  await signInWeb(viewer, DIVISION)
  await openGame(viewer, gameId)
  await tapHeroReplay(viewer, 'Live')
  await cardUntil(viewer, 'the card', text => text !== '', 15000)
  const field = fieldDriver(viewer)
  await atRest(field)
  const client = new TeamStationClient({
    baseUrl: apiBase(),
    token: await tokenFor(SCORER)
  })
  /** Scores `action`, and waits until the viewer has been shown it. */
  const score = async (
    action: (game: GameState) => ScoringAction
  ): Promise<void> => {
    const before = await evalJson<string>(viewer, `return ${CARD}`)
    await scoreWith(client, gameId, game => [action(game)])
    const shown = await cardUntil(
      viewer,
      'the next step',
      text => text !== before,
      20000
    )
    console.log(`card: ${shown}`)
  }
  const everyoneHome = async (after: string): Promise<void> => {
    assert.deepEqual(
      await emptySpots(field),
      [],
      `places are empty after ${after}`
    )
  }
  let runner = 0
  await scoreWith(client, gameId, game => {
    const side = game.liveData.linescore.isTopInning ? 'away' : 'home'
    const batter = game.liveData.plays.currentPlay!.matchup.batter.id
    const order = game.liveData.boxscore.teams[side].battingOrder
    runner = order.filter(id => id !== batter).at(-1)!
    return [
      {
        type: 'gameFlow',
        kind: 'override',
        outs: 0,
        bases: [runner, null, null]
      }
    ]
  })
  // The viewer has him on first.
  await eventually(async () => {
    await runnerAt(field, 1)
  }, 20000)
  await atRest(field)
  await recordScreen(
    viewer,
    artifactsDir(),
    'replay-fielder-runs-home',
    async () => {
      const samples = await watchFielder(field, '2B')
      await score(game => {
        const { C, '2B': second } = game.liveData.linescore.defense
        return {
          type: 'runnerMovement',
          runner,
          to: '2B',
          out: true,
          reason: 'Caught Stealing',
          fielders: [C!.id, second!.id],
          locations: [{ ...CATCHER_SPOT }, { ...BASES[2] }],
          runnerLocation: { ...BASES[2] }
        }
      })
      await everyoneHome('the out')
      expectRunHome(await samples(), '2B', BASES[2])
      await score(() => ({ type: 'pitch', call: 'B' }))
      await everyoneHome('the pitch')
    }
  )
  await shot(viewer, 'replay-fielders-home')
}

async function scorers(m: Device): Promise<void> {
  const out = artifactsDir()
  await signInWeb(m, LEAGUE)
  await openReplay(m, worldGame('rallyGame'))
  await evalJson<boolean>(m, MEDIA_LOG)
  await evalJson<boolean>(m, CARD_LOG)
  await m.tapOn({ id: 'replay-speaker' })
  const slam = await cardUntil(
    m,
    'the grand slam',
    text => text.includes('A grand slam!'),
    240000
  )
  console.log(`grand slam card: ${slam}`)
  assert.match(slam, /A grand slam! \w+ \w, \w+ \w and \w+ \w all score!/)
  // Its sentence read to the end.
  const deadline = Date.now() + 30000
  for (;;) {
    const events = await mediaEvents(m)
    const play = events.find(
      event => event.type === 'play' && event.card.includes('A grand slam!')
    )
    if (
      play != null &&
      events.some(
        event =>
          event.src === play.src && event.t > play.t && event.type === 'ended'
      )
    )
      break
    assert.ok(Date.now() < deadline, 'the grand slam was not read to its end')
    await wait(200)
  }
  const all = await cards(m)
  for (const card of all)
    assert.ok(card.text.split('scores!').length < 3, `twice: ${card.text}`)
  const events = await mediaEvents(m)
  const spans = playedSpans(events).filter(span =>
    span.card.includes('A grand slam!')
  )
  assert.equal(spans[0]?.seconds, null, 'the grand slam was cut off')
  await heardAudio(
    worldGame('rallyGame'),
    spans,
    join(out, 'scorers-after.mp3')
  )
  const lines = [
    '# playback/replay-web/game-replay#scorers',
    `# the grand slam's card: ${slam}`,
    `# cards in the replay: ${all.length}, none with "scores!" twice`,
    '# heard: the grand slam sentence, played to its end -> scorers-after.mp3'
  ]
  await writeFile(join(out, 'scorers-after-e2e.log'), `${lines.join('\n')}\n`)
  console.log(lines.join('\n'))
}

/** Runs `body` on a fresh `replay-league` world, its browsers closed after. */
function scenario(
  body: () => Promise<void>,
  options: { narration?: boolean } = {}
): (ctx: HarnessContext) => Promise<void> {
  return async ctx => {
    if (options.narration === true) {
      await runs.run(
        { ctx, world: undefined as never, sessions: new Map() },
        needsNarration
      )
    }
    await clearSignInLimits(ctx)
    const world = await ctx.fixture('replay-league')
    const current: Run = { ctx, world, sessions: new Map() }
    await runs.run(current, async () => {
      try {
        await body()
      } finally {
        for (const m of [...current.sessions.keys()]) {
          await closeWeb(m).catch(() => undefined)
        }
      }
    })
  }
}

/** With no speech on the server: blocked where the stack narrates. */
function withoutNarration(
  body: () => Promise<void>
): (ctx: HarnessContext) => Promise<void> {
  const inner = scenario(body)
  return async ctx => {
    const narrates = await runs.run(
      { ctx, world: undefined as never, sessions: new Map() },
      async () => (await health()).narration
    )
    if (narrates) {
      throw new BlockedError(
        "the stack's API has `speech` configured: this scenario needs a server without it"
      )
    }
    await inner(ctx)
  }
}

/**
 * The scenarios the announcer reads aloud. They need real text to speech,
 * so game-replay-announcer runs them on a stack with real-dictation.
 */
export const narratedScenarios = {
  announcer: scenario(
    async () => {
      await announcer(await attachWeb())
    },
    { narration: true }
  ),
  'live-announcer': scenario(liveAnnouncer, { narration: true }),
  'final-announcer': scenario(
    async () => {
      await finalAnnouncer(await attachWeb())
    },
    { narration: true }
  ),
  'rewind-announcer': scenario(
    async () => {
      await rewindAnnouncer(await attachWeb())
    },
    { narration: true }
  ),
  scorers: scenario(
    async () => {
      await scorers(await attachWeb())
    },
    { narration: true }
  )
}

export default defineHarness({
  id: 'playback/replay-web/game-replay',
  title:
    'A game replays and follows live in the browser: pacing, controls, rewind and crowd',
  kind: 'e2e',
  covers: [
    'src/app/replay/**',
    'src/common/replay/**',
    'src/server/replay/**',
    'src/app/components/HeroReplayButton.tsx',
    'src/app/components/GameHeroCard.tsx',
    'src/app/screens/GameScreen.tsx',
    'src/app/screens/gameTabs.ts',
    'src/server/dev/fixtures/replayLeague.ts'
  ],
  stack: 'isolated',
  fixtures: ['replay-league'],
  exclusive: false,
  surfaces: {
    // The replay draws the field in 3D (gpu) and plays its sounds (the
    // announcer's MP3s, the crowd's AAC): the Mac's Chrome for Testing.
    'web-chromium': {
      devices: [],
      browser: { role: 'browser', needs: ['video', 'gpu'], codecs: ['aac'] }
    }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 12,
  guards: [],
  faults: [
    'api-500',
    'api-hang',
    'api-garbage',
    'wrong-data',
    'missing-font',
    'layout-shift',
    'hidden-element',
    'blank-screen'
  ],
  manual: false,
  sendsNoMail: true,
  quarantine: {
    reason:
      'maestro-d#13: an offline network condition does not apply to a web page since maestro-d 3.2.0, so the scorer keeps writing while it should be offline',
    since: '2026-11-27',
    scenarios: ['live']
  },
  scenarios: {
    'hero-button': scenario(heroButtonScenario),
    replay: scenario(async () => {
      await replay(await attachWeb())
    }),
    'wide-window': scenario(async () => {
      await desktop(await attachWeb('1440x900'))
    }),
    live: scenario(live),
    'no-announcer': withoutNarration(async () => {
      await noAnnouncer(await attachWeb())
    }),
    controls: scenario(controls),
    board: scenario(board),
    rewind: scenario(rewind),
    'rewind-live': scenario(rewindLive),
    'live-in-play': scenario(liveInPlay),
    'live-caught-stealing': scenario(liveCaughtStealing),
    crowd: scenario(async () => {
      await crowd(await attachWeb())
    })
  }
})

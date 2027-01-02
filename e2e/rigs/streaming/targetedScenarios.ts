import { type Disabled, issueLabel } from '../../core/spec'
import { IPAD_TILE_DRIFT } from './knownAppBugs'
import { tvCodeIn } from './soakSignIn'
import { TILE_NOTICE } from './surfaces/surface'
import { TV_PICTURE_GAP } from './surfaces/tv'
import {
  type Look,
  type LookTile,
  medianMs,
  spreadMs,
  type TargetedSession,
  type TargetedSetup,
  waitFor,
  type Watcher,
  type WatcherRole
} from './targeted'

/**
 * The eight targeted scenarios' steps (`e2e/tests/streaming/targeted/`). Each
 * acts on the synthetic cameras or a watcher, then looks, and records what it
 * saw against what the streaming fixes claim. Times come from the session's
 * clock, so the steps run against a fake session in their unit tests.
 */

export const MIN = 60_000
export const THREE = ['SynthA', 'SynthB', 'SynthC']
const WATCHERS = ['iphone', 'android', 'ipad', 'chrome'] as const

/** A scenario: what it needs, and its steps. */
export interface TargetedScenario {
  setup: TargetedSetup
  run: (session: TargetedSession) => Promise<void>
}

function tile(look: Look, angle: string): LookTile | undefined {
  return look.tiles?.find(t => t.angle === angle)
}

function others(look: Look, angle: string): LookTile[] {
  return (look.tiles ?? []).filter(t => t.angle !== angle)
}

export function moments(tiles: LookTile[]): number[] {
  return tiles.map(t => t.wallMs).filter((at): at is number => at != null)
}

/** What a look saw, tile by tile, for a step's record. */
export function describeLook(look: Look): string {
  if (look.tiles == null) return `no tiles (${look.reason ?? 'no answer'})`
  const tiles = look.tiles
    .map(
      t =>
        `${t.angle}: ${t.advancing === true ? 'moving' : t.advancing === false ? 'still' : '?'}${t.wallMs == null ? '' : ` @${new Date(t.wallMs).toISOString().slice(11, 23)}`}${t.notice == null ? '' : ` "${t.notice}"`}`
    )
    .join('; ')
  return look.reason == null ? tiles : `${tiles} (${look.reason})`
}

/** Why the TV's capture card gave a look no picture, or undefined: no other watcher's look carries this. */
function cardGap(look: Look): string | undefined {
  return look.reason?.includes(TV_PICTURE_GAP) === true
    ? look.reason
    : undefined
}

/**
 * Records a check on a look only where the look can bear it: a player with
 * no tiles, or without the `angle` the check is about, fails; a check that
 * needs clock readings (`read`) and has none is blocked, since the harness
 * could not tell.
 */
async function checkLook(
  session: TargetedSession,
  watcher: Watcher,
  step: string,
  expected: string,
  observed: string,
  look: Look,
  ok: boolean,
  needs: { angle?: string; read?: number[] } = {}
): Promise<void> {
  if ((look.tiles ?? []).length === 0) {
    await session.record.step(watcher, step, expected, observed, 'failed')
  } else if (needs.angle != null && tile(look, needs.angle) == null) {
    await session.record.step(
      watcher,
      step,
      expected,
      `no ${needs.angle} tile; ${observed}`,
      'failed'
    )
  } else if (needs.read?.length === 0) {
    await session.record.step(
      watcher,
      step,
      expected,
      `no tile clock read; ${observed}`,
      'blocked'
    )
  } else {
    await session.record.check(watcher, step, expected, observed, ok)
  }
}

/**
 * Starts `work` now and gives a way to await it later: a rejection that
 * comes meanwhile is kept for that await, never left unheard.
 */
function started(work: PromiseLike<void>): () => Promise<void> {
  const settled = Promise.resolve(work).then(
    () => null,
    (error: unknown) => ({ error })
  )
  return async () => {
    const outcome = await settled
    if (outcome != null) throw outcome.error
  }
}

/** Waits until the session's clock reaches `atMs`. */
async function until(session: TargetedSession, atMs: number): Promise<void> {
  const wait = atMs - session.now()
  if (wait > 0) await session.sleep(wait)
}

/** Waits up to `ms` for every tile to move; gives the last look and whether they did. */
export async function untilMoving(
  session: TargetedSession,
  watcher: Watcher,
  ms: number,
  also: (look: Look) => boolean = () => true
): Promise<{ ok: boolean; value: Look }> {
  return await waitFor(
    async () => {
      const look = await session.look(watcher)
      const moving =
        look.tiles != null &&
        look.tiles.length > 0 &&
        look.tiles.every(t => t.advancing === true)
      return { ok: moving && also(look), value: look }
    },
    { timeoutMs: ms, everyMs: 5000, sleep: session.sleep, now: session.now }
  )
}

/** How long SynthA is out in the publisher outage, in seconds. */
const OUTAGE_S = 45

/** How long a watcher's view may take to reach a moment: its live delay, and a rewind's minute. */
const VIEW_WAIT_MS = 3 * 60_000

/** How far a watcher's view trails the clock, from one look; null when its tiles are unread. */
export async function viewDelay(
  session: TargetedSession,
  watcher: Watcher,
  except: string
): Promise<number | null> {
  const look = await session.look(watcher)
  const at = medianMs(moments(others(look, except)))
  return at == null ? null : look.atMs - at
}

/**
 * Looks at each watcher once its view, which trails the clock by its delay
 * in `delays`, should show `fromMs`: earliest first, and again every 2 s
 * while it shows less, for at most VIEW_WAIT_MS. A watcher's entry is the
 * look that got there, `inside` when it is still no later than `toMs`.
 */
export async function lookWhenAt(
  session: TargetedSession,
  delays: Map<Watcher, number>,
  except: string,
  fromMs: number,
  toMs: number
): Promise<Map<Watcher, { look: Look; inside: boolean }>> {
  const seen = new Map<Watcher, { look: Look; inside: boolean }>()
  const order = [...delays].sort((a, b) => a[1] - b[1])
  for (const [watcher, delay] of order) {
    await until(session, fromMs + delay)
    const deadline = session.now() + VIEW_WAIT_MS
    for (;;) {
      const look = await session.look(watcher)
      const at = medianMs(moments(others(look, except)))
      const reached = at != null && at >= fromMs
      if (reached || session.now() >= deadline) {
        seen.set(watcher, {
          look,
          inside: at != null && at >= fromMs && at <= toMs
        })
        break
      }
      await session.sleep(2000)
    }
  }
  return seen
}

export function pausable(watcher: Watcher): boolean {
  return watcher.surface.togglePause != null
}

/** How far inside a hole's edges a paused seek must land to look at the hole. */
export const HOLE_MARGIN_MS = 2000

/** S06, WEB16, WEB06: a paused seek into a hole, then a skip before the take. */
export const gapSeek: TargetedScenario = {
  setup: { synthetic: THREE, watchers: [...WATCHERS] },
  run: async session => {
    await until(session, session.takeStartMs + 3 * MIN)
    const holeStart = session.now()
    await session.publishers.get('SynthB')!.cut(20)
    const holeEnd = session.now()
    const holeMid = holeStart + (holeEnd - holeStart) / 2
    await session.sleep(2 * MIN)
    for (const watcher of session.watchers) {
      if (!pausable(watcher)) {
        await session.record.step(
          watcher,
          'gap-seek-paused',
          'pause and seek into the hole',
          'the surface cannot pause',
          'blocked'
        )
        continue
      }
      await watcher.surface.togglePause!()
      // Aimed at the hole's middle, but any landing well inside it will do:
      // refining towards the middle from inside only overshoots it.
      const { landed, reached } = await session.seekTo(watcher, holeMid, {
        fromMs: holeStart + HOLE_MARGIN_MS,
        toMs: holeEnd - HOLE_MARGIN_MS
      })
      const look = await session.look(watcher)
      const expected = `SynthB shows a notice and no frame past the hole's start; the others hold where the seek landed, at least ${HOLE_MARGIN_MS / 1000} s inside the hole, ± 1.5 s`
      const where = `landed ${landed == null ? 'unread' : new Date(landed).toISOString().slice(11, 23)}; ${describeLook(look)}`
      if (landed == null || !reached) {
        // The bar never got there: what the watcher shows says nothing of the hole.
        await session.record.step(
          watcher,
          'gap-seek-paused-in-hole',
          expected,
          `the seek did not reach the hole: ${where}`,
          'blocked'
        )
      } else {
        const hole = tile(look, 'SynthB')
        const holeShown =
          hole?.notice != null &&
          TILE_NOTICE.test(hole.notice) &&
          (hole.wallMs == null || hole.wallMs <= holeStart + 1000)
        const rest = moments(others(look, 'SynthB'))
        const aligned = rest.every(at => Math.abs(at - landed) <= 1500)
        await checkLook(
          session,
          watcher,
          'gap-seek-paused-in-hole',
          expected,
          where,
          look,
          holeShown && aligned,
          { angle: 'SynthB', read: rest }
        )
      }
      await watcher.surface.togglePause!()
      const resumed = await untilMoving(session, watcher, 30_000)
      await session.record.check(
        watcher,
        'gap-seek-resumed',
        'every tile moves within 30 s of playing again',
        describeLook(resumed.value),
        resumed.ok
      )
      await session.seekTo(watcher, session.takeStartMs - 5000)
      const early = await session.look(watcher)
      const shown = moments(early.tiles ?? [])
      const beforeTake = shown.some(at => at < session.takeStartMs - 1000)
      const notYet = (early.tiles ?? []).some(
        t => t.wallMs != null && /not recording yet/i.test(t.notice ?? '')
      )
      await checkLook(
        session,
        watcher,
        'gap-seek-before-take',
        'no tile shows a moment before the take, nor "Not recording yet" over footage',
        describeLook(early),
        early,
        !beforeTake && !notYet,
        { read: shown }
      )
      await watcher.surface.jumpToPresent().catch(() => undefined)
    }
  }
}

/** IPAD15, S05, S08: a camera that ends, then the finished game. */
/**
 * An ended camera's tile notice: the app's "Stopped recording"
 * (`angles_stopped`, a tile parked after its end), or one that says ended.
 */
export const ENDED_TILE = /stopped recording|\bended\b/i

export const angleEnds: TargetedScenario = {
  setup: { synthetic: THREE, watchers: [...WATCHERS] },
  run: async session => {
    await until(session, session.takeStartMs + 4 * MIN)
    const delays = new Map<Watcher, number>()
    for (const watcher of session.watchers) {
      const delay = await viewDelay(session, watcher, 'SynthC')
      if (delay != null) delays.set(watcher, delay)
    }
    await session.publishers.get('SynthC')!.stop()
    await session.owner.endCamera(
      session.world.world.gameId,
      session.streamId('SynthC')
    )
    const endAt = session.now()
    const caughtUp = new Map<Watcher, boolean>()
    const end = session.now() + MIN
    while (session.now() < end) {
      for (const watcher of session.watchers) {
        const look = await session.look(watcher)
        if (/catching up/i.test(tile(look, 'SynthC')?.notice ?? ''))
          caughtUp.set(watcher, true)
      }
      await session.sleep(10_000)
    }
    // Judged once each watcher's own view is past the camera's end.
    const past = await lookWhenAt(
      session,
      delays,
      'SynthC',
      endAt + 10_000,
      Infinity
    )
    const expected =
      'the ended camera says it ended, never "catching up"; the others keep moving'
    for (const watcher of session.watchers) {
      // A watcher with no tiles had no view to wait for: judged as it is.
      const seen = delays.has(watcher)
        ? past.get(watcher)
        : { look: await session.look(watcher), inside: true }
      if (seen?.inside !== true) {
        await session.record.step(
          watcher,
          'angle-ends',
          expected,
          `the view did not get past the camera's end${seen == null ? '' : `: ${describeLook(seen.look)}`}`,
          'blocked'
        )
        continue
      }
      const look = seen.look
      const ended = tile(look, 'SynthC')
      const rest = others(look, 'SynthC')
      await checkLook(
        session,
        watcher,
        'angle-ends',
        expected,
        `${caughtUp.get(watcher) === true ? 'said catching up; ' : ''}${describeLook(look)}`,
        look,
        caughtUp.get(watcher) !== true &&
          ENDED_TILE.test(ended?.notice ?? '') &&
          rest.length > 0 &&
          rest.every(t => t.advancing === true),
        { angle: 'SynthC' }
      )
    }
    for (const label of ['SynthA', 'SynthB']) {
      await session.publishers.get(label)!.stop()
      await session.owner.endCamera(
        session.world.world.gameId,
        session.streamId(label)
      )
    }
    const finishedAt = session.now()
    await session.sleep(30_000)
    const middle = session.takeStartMs + (finishedAt - session.takeStartMs) / 2
    for (const watcher of session.watchers) {
      await watcher.surface.relaunch().catch(() => undefined)
      const { landed, reached } = await session.seekTo(watcher, middle)
      const played = await untilMoving(session, watcher, MIN, look =>
        (look.tiles ?? []).every(t => !/retry/i.test(t.notice ?? ''))
      )
      const expected =
        'the finished game seeks to its middle within 2 s and plays on, with no Retry'
      const observed = `landed ${landed == null ? 'unread' : `${Math.round((landed - middle) / 100) / 10} s from the middle`}; ${describeLook(played.value)}`
      if (!reached) {
        await session.record.step(
          watcher,
          'finished-game-seek',
          expected,
          `the seek did not reach the middle: ${observed}`,
          'blocked'
        )
      } else {
        await session.record.check(
          watcher,
          'finished-game-seek',
          expected,
          observed,
          played.ok
        )
      }
    }
  }
}

/** IPAD02, S07: a publisher's outage, live and while rewound. */
export const publisherOutage: TargetedScenario = {
  setup: { synthetic: THREE, watchers: [...WATCHERS] },
  run: async session => {
    const during =
      'the camera that is out says so, rather than freezing silently'
    // How far each watcher's live view trails the publisher.
    const liveDelay = new Map<Watcher, number>()
    // A watcher whose rewind never got there cannot show the rewound moment kept.
    const unrewound = new Set<Watcher>()
    const outage = async (step: string, rewound: boolean): Promise<void> => {
      const delays = new Map<Watcher, number>()
      for (const watcher of session.watchers) {
        const delay = await viewDelay(session, watcher, 'SynthA')
        if (delay != null) delays.set(watcher, delay)
        if (!rewound && delay != null) liveDelay.set(watcher, delay)
      }
      // The cut takes out SynthA's moments from now on; each watcher's view
      // gets to them its own delay later.
      const cutStart = session.now()
      const cut = started(session.publishers.get('SynthA')!.cut(OUTAGE_S))
      const seen = await lookWhenAt(
        session,
        delays,
        'SynthA',
        cutStart + 5000,
        cutStart + (OUTAGE_S - 5) * 1000
      )
      for (const watcher of session.watchers) {
        // A watcher with no tiles had no view to wait for: judged as it is.
        const at = delays.has(watcher)
          ? seen.get(watcher)
          : { look: await session.look(watcher), inside: true }
        if (at?.inside !== true) {
          await session.record.step(
            watcher,
            `${step}-during`,
            during,
            `the view did not come to the cut's moments while they were on screen${at == null ? '' : `: ${describeLook(at.look)}`}`,
            'blocked'
          )
          continue
        }
        await checkLook(
          session,
          watcher,
          `${step}-during`,
          during,
          describeLook(at.look),
          at.look,
          tile(at.look, 'SynthA')?.notice != null,
          { angle: 'SynthA' }
        )
      }
      await cut()
      const cutEnd = cutStart + OUTAGE_S * 1000
      const expected = rewound
        ? 'within 30 s the camera rejoins the rewound moment, a minute behind the live view ± 5 s'
        : 'within 30 s the camera moves again, within 1 s of the others'
      for (const watcher of session.watchers) {
        if (rewound && unrewound.has(watcher)) {
          await session.record.step(
            watcher,
            `${step}-after`,
            expected,
            'the seek did not reach a minute behind the live view',
            'blocked'
          )
          continue
        }
        const delay = delays.get(watcher)
        const past =
          delay == null
            ? undefined
            : (
                await lookWhenAt(
                  session,
                  new Map([[watcher, delay]]),
                  'SynthA',
                  cutEnd + 5000,
                  Infinity
                )
              ).get(watcher)
        if (past?.inside !== true) {
          await session.record.step(
            watcher,
            `${step}-after`,
            expected,
            `the view did not get past the cut's end${past == null ? '' : `: ${describeLook(past.look)}`}`,
            'blocked'
          )
          continue
        }
        const back = await untilMoving(session, watcher, 30_000, look => {
          const a = tile(look, 'SynthA')
          const rest = medianMs(moments(others(look, 'SynthA')))
          return (
            a?.wallMs != null &&
            rest != null &&
            Math.abs(a.wallMs - rest) <= 1000
          )
        })
        const rest = medianMs(moments(back.value.tiles ?? []))
        const live = liveDelay.get(watcher)
        const kept =
          !rewound ||
          (rest != null &&
            live != null &&
            Math.abs(back.value.atMs - live - MIN - rest) <= 5000)
        await session.record.check(
          watcher,
          `${step}-after`,
          expected,
          describeLook(back.value),
          back.ok && kept
        )
      }
    }
    await until(session, session.takeStartMs + 3 * MIN)
    await outage('publisher-outage-live', false)
    await until(session, session.takeStartMs + 8 * MIN)
    for (const watcher of session.watchers) {
      const live = liveDelay.get(watcher)
      if (live == null) {
        unrewound.add(watcher)
        continue
      }
      // A minute behind what the watcher sees live, not behind the clock.
      const { reached } = await session.seekTo(
        watcher,
        session.now() - live - MIN
      )
      if (!reached) unrewound.add(watcher)
    }
    await outage('publisher-outage-rewound', true)
  }
}

/** The spec's limit on how far apart the tiles are, and on how much that grows. */
export const DRIFT_MS = 500

/** A watcher's temporary limit above `DRIFT_MS` while its app bug is open. */
export interface DriftAllowance {
  bug: Disabled
  allowedMs: number
}

/** The warning every run prints for a watcher judged on an allowance. */
export function driftAllowanceWarning(
  role: WatcherRole,
  allowance: DriftAllowance
): string {
  const label = issueLabel(allowance.bug.issue)
  return `WARNING allowance: drift on ${role} — app bug ${label} (${allowance.bug.issue}): ${allowance.allowedMs} ms allowed until ${label} is fixed; the spec's limit is ${DRIFT_MS} ms`
}

/**
 * IPADSYNC08, S10: how far apart the angles are, every minute for 30
 * minutes, against `DRIFT_MS`, or a watcher's allowance while its app bug
 * is open.
 */
export function driftScenario(
  allowances: Partial<Record<WatcherRole, DriftAllowance>>,
  warn: (line: string) => void = line => {
    console.warn(line)
  }
): TargetedScenario {
  return {
    setup: { synthetic: THREE, watchers: [...WATCHERS] },
    run: async session => {
      for (const watcher of session.watchers) {
        const allowance = allowances[watcher.role]
        if (allowance != null)
          warn(driftAllowanceWarning(watcher.role, allowance))
      }
      await driftRun(session, allowances)
    }
  }
}

export const drift = driftScenario({ ipad: IPAD_TILE_DRIFT })

async function driftRun(
  session: TargetedSession,
  allowances: Partial<Record<WatcherRole, DriftAllowance>>
): Promise<void> {
  await session.sleep(2 * MIN)
  const spreads = new Map<Watcher, Array<number | null>>()
  for (let minute = 0; minute <= 30; minute++) {
    for (const watcher of session.watchers) {
      const look = await session.look(watcher)
      const spread = spreadMs(moments(look.tiles ?? []))
      spreads.set(watcher, [...(spreads.get(watcher) ?? []), spread])
    }
    if (minute < 30) await session.sleep(MIN)
  }
  for (const watcher of session.watchers) {
    const all = spreads.get(watcher)!
    const read = all.filter((s): s is number => s != null)
    if (read.length < all.length / 2) {
      await session.record.step(
        watcher,
        'drift',
        'tile clocks read at least half the minutes',
        `read ${read.length} of ${all.length}`,
        'blocked'
      )
      continue
    }
    const worst = Math.max(...read)
    const growth = read[read.length - 1] - read[0]
    const allowance = allowances[watcher.role]
    const limit = allowance?.allowedMs ?? DRIFT_MS
    const why =
      allowance == null
        ? ''
        : ` (an allowance for app bug ${issueLabel(allowance.bug.issue)} until it is fixed; the spec's limit is ${DRIFT_MS} ms)`
    await session.record.check(
      watcher,
      'drift',
      `every minute the tiles are within ${limit} ms of each other, and the spread grows no more than ${limit} ms${why}`,
      `spreads ms: ${all.map(s => (s == null ? '-' : String(s))).join(',')}; worst ${worst}, growth ${growth}`,
      worst <= limit && growth <= limit
    )
  }
}

/** ANDROID04, IPAD03: a cold start opens the grid with every tile moving, no seek. */
export const coldJoin: TargetedScenario = {
  setup: { synthetic: THREE, watchers: [...WATCHERS] },
  run: async session => {
    for (const watcher of session.watchers) {
      for (let round = 1; round <= 5; round++) {
        await watcher.surface.relaunch()
        const opened = await untilMoving(session, watcher, 20_000)
        await session.record.check(
          watcher,
          `cold-join-${round}`,
          'within 20 s of a cold start every tile moves, without any seek',
          describeLook(opened.value),
          opened.ok
        )
      }
    }
  }
}

/**
 * Runs in Chrome's page: the text of the camera panel's row for a label. The
 * row is the shortest element naming the camera that also holds its "Stream
 * status" line; the bare label and the player's angle chip name it too, but
 * say nothing of its state. A page with no such line falls back to the
 * shortest element naming the camera.
 */
export function panelRowScript(label: string): string {
  return `(() => {
    const rows = [...document.querySelectorAll('li, [role="listitem"], [role="row"], div')]
      .filter(el => (el.innerText || '').includes(${JSON.stringify(label)}) && (el.innerText || '').length < 200)
    rows.sort((a, b) => a.innerText.length - b.innerText.length)
    const panel = rows.filter(el => /stream status/i.test(el.innerText))
    const pick = panel.length > 0 ? panel : rows
    return pick.length === 0 ? null : pick[0].innerText
  })()`
}

/** How long the held camera read waits at most: a backstop, since the scenario releases it after about 90 s. */
export const PANEL_HOLD_MS = 180_000

/**
 * WEB11: the owner's camera panel reads on after a request that is never
 * answered. The stack's fault server holds the panel's next read of the
 * game's cameras (`live-streams`) while SynthC ends, then lets it through.
 */
export const ownerPanel: TargetedScenario = {
  setup: { synthetic: THREE, watchers: ['chrome'], chromeAs: 'owner' },
  run: async session => {
    const chrome = session.watchers.find(w => w.role === 'chrome')!
    const rules = session.rules
    if (rules == null || chrome.evaluate == null || chrome.open == null) {
      await session.record.step(
        chrome,
        'owner-panel',
        'the owner’s camera panel',
        rules == null ? 'no fault server' : 'no page to read',
        'blocked'
      )
      return
    }
    await chrome.open(session.world.links.web)
    await session.sleep(10_000)
    const rule = await rules.hold({
      class: 'live-streams',
      action: 'hold-then-release',
      conversation: session.world.world.gameId,
      times: 1,
      holdMs: PANEL_HOLD_MS
    })
    let matched = 0
    let settled = 0
    try {
      await session.sleep(15_000)
      await session.publishers.get('SynthC')!.stop()
      await session.owner.endCamera(
        session.world.world.gameId,
        session.streamId('SynthC')
      )
      await session.sleep(75_000)
      settled = await rules.release(rule.id)
      matched = (await rules.view(rule.id))?.matched ?? 0
    } finally {
      await rules.clear(rule.id)
    }
    const shown = await waitFor(
      async () => {
        const row = (await chrome.evaluate!(panelRowScript('SynthC'))) as
          string | null
        return { ok: /ended/i.test(row ?? ''), value: row }
      },
      {
        timeoutMs: 30_000,
        everyMs: 5000,
        sleep: session.sleep,
        now: session.now
      }
    )
    await session.record.check(
      chrome,
      'owner-panel-unanswered-read',
      'within 30 s of the held read being answered, the panel shows SynthC ended, without a reload',
      `${
        matched === 0
          ? 'no read was held; '
          : settled === 0
            ? 'the held read was dropped or timed out before its release; '
            : ''
      }row: ${JSON.stringify(shown.value)}`,
      matched > 0 && settled > 0 && shown.ok
    )
  }
}

/** TV cold start, TV10, TVSYNC09, S03–S04: the TV with four cameras. */
export const tvCameras: TargetedScenario = {
  setup: {
    synthetic: ['SynthA', 'SynthB', 'SynthC', 'SynthD'],
    watchers: ['tv']
  },
  run: async session => {
    const tv = session.watchers.find(w => w.role === 'tv')!
    const control = tv.tv!
    await control.coldLaunch()
    const started = await waitFor(
      async () => {
        const dump = await control.dump()
        const ready =
          tvCodeIn(dump) != null || /Welcome|tv-page-home/.test(dump)
        return { ok: ready, value: dump }
      },
      {
        timeoutMs: MIN,
        everyMs: 10_000,
        sleep: session.sleep,
        now: session.now
      }
    )
    const shows = started.value.includes('Connecting')
      ? '"Connecting…"'
      : tvCodeIn(started.value) != null
        ? 'its sign-in code'
        : /Welcome|tv-page-home/.test(started.value)
          ? 'its home'
          : 'something else'
    await session.record.check(
      tv,
      'tv-cold-start',
      'within 60 s of a cold launch the TV shows its sign-in code or its home',
      `it shows ${shows}`,
      started.ok
    )
    if (!started.ok) {
      await session.record.step(
        tv,
        'tv-cameras',
        'the TV plays the game',
        'the TV never started',
        'blocked'
      )
      return
    }
    await control.approve()
    await tv.surface.join()
    const first = await session.look(tv)
    await session.record.check(
      tv,
      'tv-cameras-offered',
      'all four cameras are offered',
      describeLook(first),
      (first.tiles ?? []).length === 4
    )
    // Directly below the first tile: the remote reaches no other but that one.
    await tv.surface.cut('SynthC')
    await tv.surface.skip([10, -10, -10])
    const skipped = await session.look(tv)
    const landed = moments(skipped.tiles ?? [])
    await checkLook(
      session,
      tv,
      'tv-skip-inside',
      'skips keep the bar inside the take: every tile shows a moment between its start and now',
      describeLook(skipped),
      skipped,
      landed.every(
        at => at >= session.takeStartMs - 1000 && at <= session.now() + 1000
      ),
      { read: landed }
    )
    await session.publishers.get('SynthB')!.cut(45)
    const back = await waitFor(
      async () => {
        const look = await session.look(tv)
        const b = tile(look, 'SynthB')
        return { ok: b != null && b.notice == null, value: look }
      },
      {
        timeoutMs: 30_000,
        everyMs: 5000,
        sleep: session.sleep,
        now: session.now
      }
    )
    await checkLook(
      session,
      tv,
      'tv-publisher-outage',
      'within 30 s of its return the camera shows no notice',
      describeLook(back.value),
      back.value,
      back.ok,
      { angle: 'SynthB' }
    )
    await session.publishers.get('SynthD')!.stop()
    await session.owner.endCamera(
      session.world.world.gameId,
      session.streamId('SynthD')
    )
    const ended = await waitFor(
      async () => {
        const look = await session.look(tv)
        return {
          ok: ENDED_TILE.test(tile(look, 'SynthD')?.notice ?? ''),
          value: look
        }
      },
      {
        // The TV's view trails the publisher, so its tile ends that much later.
        timeoutMs: VIEW_WAIT_MS,
        everyMs: 10_000,
        sleep: session.sleep,
        now: session.now
      }
    )
    await session.record.check(
      tv,
      'tv-camera-ended',
      'the ended camera says it ended',
      describeLook(ended.value),
      ended.ok
    )
  }
}

/** How long each cut lasts, in turn, until the run ends. */
export const CUT_LADDER_SEC = [4, 8, 16, 32, 64]
/** How soon after the stream returns a watcher should show it again, beyond its own delay. */
export const RECOVER_MS = 5000
/** How long a watcher is given at all, beyond its own delay, before it is said not to recover. */
export const GIVE_UP_MS = 90_000
/** How long after a watcher reaches the camera's return its angles are compared. */
export const ALIGN_AFTER_MS = 10_000
/** How far apart a watcher's angles may be, as the basic soak allows. */
export const ALIGNED_MS = 1000
/** How long a watcher's other angles are waited for to reach the return, beyond its delay. */
export const ALIGN_WAIT_MS = 120_000

/** How far behind the wall clock a look shows `angle`, or null without a clock reading. */
function delayOf(look: Look, angle: string): number | null {
  const shown = tile(look, angle)?.wallMs
  return shown == null ? null : look.atMs - shown
}

/** How a watcher came back from a cut, as `backAfter` read it. */
interface Recovery {
  /** When the look that showed it back began, or null when none did. */
  seenAtMs: number | null
  last: Look | null
  /**
   * How far past the return the other angles had got in a look that did not
   * show this one back: the measure for a grid, read from its own picture,
   * not from when a slow look happened to land.
   */
  missedMs: number | null
  grid: boolean
  /** How long past the due moment the whole TV was seen standing still, when that is `missedMs`. */
  stoodMs: number | null
  /** The card's cause, when looks without a picture hid whether it came back in time. */
  blocked?: string
}

/**
 * Waits for a watcher to show `angle` again after its return at `backMs`:
 * moving, and, where its clock reads, a frame from after the return. Gives
 * when that look began, or null when it never did within `GIVE_UP_MS` beyond
 * `delayMs`, the watcher's own delay before the cut.
 *
 * When `angle` carries the TV app's clock, the app pauses the other cameras
 * while it buffers, so they never get past the return however late it is. A
 * look at the TV with every other angle still therefore counts them as if
 * they had played on: how far the wall clock is past the moment the return
 * was due there.
 *
 * A look the TV's capture card gave no picture for shows nothing. When such
 * looks came directly before the one that showed `angle` back, it came back
 * somewhere among them: in time only if that look still proves it.
 */
async function backAfter(
  session: TargetedSession,
  watcher: Watcher,
  angle: string,
  backMs: number,
  delayMs: number
): Promise<Recovery> {
  const end = session.now() + GIVE_UP_MS + delayMs
  let last: Look | null = null
  let missedMs: number | null = null
  let stoodMs: number | null = null
  let grid = false
  // The cause of the looks without a picture directly before this one, and of any.
  let gap: string | undefined
  let anyGap: string | undefined
  const late = (): boolean => missedMs != null && missedMs > RECOVER_MS
  while (session.now() < end) {
    const look = await session.look(watcher)
    last = look
    const unseen = cardGap(look)
    if (unseen != null) {
      gap = unseen
      anyGap = unseen
      await session.sleep(1000)
      continue
    }
    const shown = tile(look, angle)
    const rest = moments(others(look, angle))
    if (rest.length > 0) grid = true
    const past = rest.length === 0 ? null : Math.max(...rest) - backMs
    const overdueMs = look.atMs - backMs - delayMs
    // Back is moving with a frame from after the return, read off its clock:
    // a watcher whose clock reads (it is only asked of one whose delay was
    // read before the cut) is not back on a picture whose clock is unread.
    if (
      shown?.advancing === true &&
      shown.wallMs != null &&
      shown.wallMs >= backMs
    ) {
      const inTime =
        past != null && past <= RECOVER_MS && overdueMs <= RECOVER_MS
      return {
        seenAtMs: look.atMs,
        last,
        missedMs,
        grid,
        stoodMs,
        ...(gap == null || inTime || late() ? {} : { blocked: gap })
      }
    }
    gap = undefined
    if (past != null) {
      if (missedMs == null || past > missedMs) {
        missedMs = past
        stoodMs = null
      }
    }
    const rested = others(look, angle)
    if (
      watcher.role === 'tv' &&
      rested.length > 0 &&
      rested.every(t => t.advancing === false)
    ) {
      grid = true
      if (missedMs == null || overdueMs > missedMs) {
        missedMs = overdueMs
        stoodMs = overdueMs
      }
    }
    await session.sleep(1000)
  }
  return {
    seenAtMs: null,
    last,
    missedMs,
    grid,
    stoodMs,
    ...(anyGap == null || late() ? {} : { blocked: anyGap })
  }
}

/** How long a watcher with no clock is watched for the cut reaching it. */
export const NO_CLOCK_WATCH_MS = 75_000

/**
 * For a watcher whose clock did not read just before the cut (a TV's covered
 * tile, or its card giving no picture): watches it from the cut's start, while the stream is away, for the hole reaching it. A stall is
 * the hole; the stream comes back to it `seconds` after the stall begins, and
 * it should move again within 5 s of that. Watched only from the return, a
 * watcher less far behind live than the cut was already stalled, and was
 * timed from the return: up to a whole cut late passed. A watcher that never
 * stalls played through the hole. A look the TV's capture card gave no picture
 * for may hide a stall, its start or its end, so with one the cut is blocked:
 * all but a stall seen, and still there in a last look with a picture.
 */
async function throughStall(
  session: TargetedSession,
  watcher: Watcher,
  angle: string,
  seconds: number
): Promise<{ late: number | null; observed: string; blocked?: string }> {
  const end = session.now() + seconds * 1000 + NO_CLOCK_WATCH_MS
  let stalledAtMs: number | null = null
  // The first of a run of still looks: a stall is two in a row, as one
  // look's motion read can miss. A look without the tile reads nothing.
  let stillAtMs: number | null = null
  let last: Look | null = null
  let gap: string | undefined
  const unless = (): { blocked?: string } =>
    gap == null ? {} : { blocked: gap }
  while (session.now() < end || stalledAtMs != null) {
    const look = await session.look(watcher)
    last = look
    gap = cardGap(look) ?? gap
    const shown = tile(look, angle)
    const moving = shown?.advancing === true && shown.notice == null
    const still =
      shown != null &&
      !moving &&
      (shown.notice != null || shown.advancing === false)
    if (stalledAtMs == null) {
      if (moving) stillAtMs = null
      else if (still) {
        if (stillAtMs == null) stillAtMs = look.atMs
        else stalledAtMs = stillAtMs
      }
    } else if (moving) {
      const late = Math.max(0, look.atMs - stalledAtMs - seconds * 1000)
      return {
        late,
        observed: `${angle} stalled at the hole and moved again ${(late / 1000).toFixed(1)} s after the stream would have reached it (no clock: timed from the stall)`,
        ...unless()
      }
    }
    if (
      stalledAtMs != null &&
      look.atMs - stalledAtMs > seconds * 1000 + GIVE_UP_MS
    ) {
      break
    }
    await session.sleep(1000)
  }
  if (stalledAtMs == null) {
    return {
      late: 0,
      observed: `${angle} moved throughout the cut and the ${Math.round(NO_CLOCK_WATCH_MS / 1000)} s after the stream returned (no clock: no stall seen)`,
      ...unless()
    }
  }
  return {
    late: null,
    observed: `${angle} stalled and not back after ${Math.round((seconds * 1000 + GIVE_UP_MS) / 1000)} s: ${last == null ? 'no look' : describeLook(last)}`,
    ...(last != null && cardGap(last) == null ? {} : unless())
  }
}

/**
 * Cuts the stream of SynthA, the camera every watcher shows (Safari's too),
 * for 4, 8, 16, 32 and 64 s in turn until the run's minutes are up, and
 * checks every watcher shows it again within 5 s of its return, beyond the
 * watcher's own delay behind live, measured just before each cut. A watcher
 * whose clock did not read just then is timed from its stall instead. Ten
 * seconds after a watcher reaches the return in its own picture, a watcher showing several angles must have
 * them within a second of each other: a camera back from a cut must not run
 * ahead of, or behind, the rest. What the TV's capture card gave no picture of
 * is blocked, neither passed nor failed.
 */
export function streamCuts(
  minutes: number,
  options: {
    /** Whole ladders to finish however long they take, before the minutes count. */
    fullLadders?: number
    /** The cut lengths, in seconds, taken in turn: CUT_LADDER_SEC unless a scenario repeats one. */
    ladder?: number[]
    /** The watchers: all five unless a scenario narrows them. */
    watchers?: WatcherRole[]
  } = {}
): TargetedScenario {
  const ladder = options.ladder ?? CUT_LADDER_SEC
  const rounds = (options.fullLadders ?? 0) * ladder.length
  return {
    setup: {
      synthetic: ['SynthA', 'SynthB', 'SynthC', 'SynthD'],
      watchers: options.watchers ?? [
        'iphone',
        'android',
        'chrome',
        'tv',
        'safari'
      ],
      safariAngle: 'SynthA',
      leadMs: MIN
    },
    run: async session => {
      const angle = 'SynthA'
      const endMs = session.now() + minutes * MIN
      for (let round = 0; round < rounds || session.now() < endMs; round++) {
        const seconds = ladder[round % ladder.length]
        const before = new Map<Watcher, number | null>()
        await Promise.all(
          session.watchers.map(async watcher => {
            before.set(watcher, delayOf(await session.look(watcher), angle))
          })
        )
        // A watcher with no clock is watched from the cut's start.
        const stalls = new Map(
          session.watchers
            .filter(watcher => before.get(watcher) == null)
            .map(watcher => [
              watcher,
              throughStall(session, watcher, angle, seconds)
            ])
        )
        // Handled at once: a failed cut is the scenario's failure, not an unheard watch's.
        for (const stall of stalls.values()) stall.catch(() => undefined)
        await session.publishers.get(angle)!.cut(seconds)
        const backMs = session.now()
        // The watchers whose cut the card did not show.
        const unjudged = new Set<Watcher>()
        await Promise.all(
          session.watchers.map(async watcher => {
            const delay = before.get(watcher) ?? null
            const step = `cut-${seconds}s-${round + 1}`
            const expected = `after a ${seconds} s cut the camera is shown again within ${RECOVER_MS / 1000} s of its return`
            const unseen = async (
              observed: string,
              cause: string
            ): Promise<void> => {
              unjudged.add(watcher)
              await session.record.step(
                watcher,
                step,
                expected,
                `looks without a picture hid the recovery: ${cause}; ${observed}`,
                'blocked'
              )
            }
            if (delay == null) {
              // Watched since the cut's start (`stalls`).
              const { late, observed, blocked } = await stalls.get(watcher)!
              if (blocked != null) {
                await unseen(observed, blocked)
                return
              }
              await session.record.check(
                watcher,
                step,
                expected,
                observed,
                late != null && late <= RECOVER_MS
              )
              return
            }
            const { seenAtMs, last, missedMs, grid, stoodMs, blocked } =
              await backAfter(session, watcher, angle, backMs, delay)
            // A grid is judged by its other angles: how far past the return
            // they had got while this one was not back. A single picture
            // (Safari's) by the time it was seen, less its delay.
            const late =
              seenAtMs == null
                ? null
                : grid
                  ? Math.max(0, missedMs ?? 0)
                  : seenAtMs - backMs - delay
            const stood =
              stoodMs == null || stoodMs <= 0
                ? ''
                : `; every angle stood still until at least ${(stoodMs / 1000).toFixed(1)} s past the moment the return was due`
            const observed =
              late == null
                ? `${angle} not back after ${Math.round((GIVE_UP_MS + delay) / 1000)} s${stood}: ${last == null ? 'no look' : describeLook(last)}`
                : grid
                  ? missedMs == null || missedMs <= 0
                    ? `${angle} back before the other angles reached the stream's return`
                    : stood !== ''
                      ? `${angle} back${stood}`
                      : `${angle} back; the other angles had got ${(missedMs / 1000).toFixed(1)} s past the stream's return without it`
                  : `${angle} back ${(late / 1000).toFixed(1)} s after the stream, beyond the ${(delay / 1000).toFixed(1)} s it ran behind`
            if (blocked != null) {
              await unseen(observed, blocked)
              return
            }
            // A single picture (Safari's) keeps the 5 s only while its
            // cushion lasts: a cut longer than the delay it had left runs it
            // dry, and it takes as long as the player needs (Paul's
            // decision; #322). It is then asked only to come back. The TV
            // shows a grid, whether its other angles' clocks read or not.
            const outlasted =
              !grid && watcher.role !== 'tv' && delay < seconds * 1000
            await session.record.check(
              watcher,
              step,
              outlasted
                ? `after a ${seconds} s cut, longer than the ${(delay / 1000).toFixed(1)} s of cushion left, the camera is shown again`
                : expected,
              outlasted && late != null
                ? `${observed} (cushion used up: not held to ${RECOVER_MS / 1000} s)`
                : observed,
              late != null && (outlasted || late <= RECOVER_MS)
            )
          })
        )
        // Ten seconds after each watcher reaches the return in its own
        // picture: one running behind live is still before it at first, and
        // a grid can fall further behind during the cut than it ran before
        // it, so its other angles are read until they show that moment.
        const alignStart = session.now()
        await Promise.all(
          session.watchers.map(async watcher => {
            const delay = before.get(watcher) ?? 0
            await session.sleep(
              Math.max(0, backMs + delay - alignStart) + ALIGN_AFTER_MS
            )
            const until = session.now() + ALIGN_WAIT_MS
            let look = await session.look(watcher)
            const reached = (seen: Look): boolean =>
              others(seen, angle).some(
                t => t.wallMs != null && t.wallMs >= backMs + ALIGN_AFTER_MS
              )
            // One picture (Safari's) has no other angles to wait for, and a
            // look the card gave no picture for says nothing of them.
            const early = (seen: Look): boolean =>
              cardGap(seen) != null ||
              (moments(others(seen, angle)).length > 0 && !reached(seen))
            const stillIn = (seen: Look): LookTile[] =>
              (seen.tiles ?? []).filter(t => t.advancing === false)
            const align = `aligned-after-cut-${seconds}s-${round + 1}`
            const aligned = `every angle moves, within ${ALIGNED_MS / 1000} s of each other, ${ALIGN_AFTER_MS / 1000} s after the camera is back`
            // After a cut the card did not show, this one look is all: a
            // card that is gone must not hold up every cut. It is judged
            // only when it can bear it alone.
            const once = unjudged.has(watcher)
            if (!once) {
              while (early(look) && session.now() < until) {
                await session.sleep(2000)
                look = await session.look(watcher)
              }
              // A still angle is looked at once more before it counts: one
              // look's motion read can miss on a phone, and an angle truly
              // left still is still on the next.
              if (stillIn(look).length > 0) {
                do {
                  await session.sleep(2000)
                  look = await session.look(watcher)
                } while (cardGap(look) != null && session.now() < until)
              }
            }
            if (
              cardGap(look) != null ||
              (once && (early(look) || stillIn(look).length > 0))
            ) {
              await session.record.step(
                watcher,
                align,
                aligned,
                `no look could tell: ${describeLook(look)}`,
                'blocked'
              )
              return
            }
            const spread = spreadMs(moments(look.tiles ?? []))
            // One angle (Safari's player) or no clocks: nothing to align.
            if (spread == null) return
            // An angle left still, with no clock to compare, is not aligned.
            const still = stillIn(look)
            await session.record.check(
              watcher,
              align,
              aligned,
              `spread ${Math.round(spread)} ms${still.length > 0 ? `, ${still.map(t => t.angle).join(', ')} still` : ''}: ${describeLook(look)}`,
              spread <= ALIGNED_MS && still.length === 0
            )
          })
        )
        await session.sleep(10_000)
      }
    }
  }
}

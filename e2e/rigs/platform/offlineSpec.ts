import { retryWhileBusy } from '../../core/busyRetry'
import type { FixtureManifest } from '../../core/fixtures'
import { readJson } from '../../core/readback'
import { BlockedError } from '../../core/result'
import {
  defineHarness,
  type HarnessContext,
  type HarnessSpec,
  type SurfaceNeeds
} from '../../core/spec'
import { stackMedia } from '../media/stackSpace'
import { GAME_ROW, label, type OfflinePhone, pauseMs } from './offlineScreens'
import { type LoggedRequest, quietFor, requestRows } from './requestLog'

/**
 * What the offline specs share: the phones they run on, the `offline-cache`
 * world's names as the phone shows them, the stack's request log and
 * database, and the online steps each scenario takes before its phone's
 * link is dropped or stalled. Each scenario seeds its own world.
 */

/** A real phone of each kind: the scorer draws in 3D, and the link is shaped. */
export const PHONES: Partial<Record<'ios-app' | 'android-app', SurfaceNeeds>> =
  {
    'ios-app': {
      devices: [
        { role: 'phone', needs: ['ios-phone', 'gpu'], simulator: 'never' }
      ]
    },
    'android-app': {
      devices: [
        { role: 'phone', needs: ['android-phone', 'gpu'], simulator: 'never' }
      ]
    }
  }

/** The code the offline specs prove. */
export const OFFLINE_COVERS = [
  'src/app/sync/**',
  'src/app/components/OfflineBanner.tsx',
  'src/app/scoring/**',
  'src/app/screens/**',
  'android/app/src/main/java/app/teamstation/app/network/**',
  'ios/TeamStation/Connections/**'
]

/** An offline spec: every field its scenarios share, around `fields`. */
export function offlineSpec(
  fields: Pick<
    HarnessSpec,
    'id' | 'title' | 'fixtures' | 'scenarios' | 'scenarioNeeds' | 'scenarioOn'
  > & {
    surfaces?: HarnessSpec['surfaces']
    apps?: string[]
    /** What the spec proves, when narrower than every offline path. */
    covers?: string[]
    minutes: number
  }
): HarnessSpec {
  return defineHarness({
    kind: 'e2e',
    covers: OFFLINE_COVERS,
    stack: 'isolated',
    // The phone's link is shaped and the request log read: one at a time.
    exclusive: true,
    surfaces: PHONES,
    services: [],
    apps: ['teamstation-ios', 'teamstation-android'],
    secrets: [],
    costUsd: 0,
    guards: [],
    faults: [],
    manual: false,
    ...fields
  })
}

/** The `offline-cache` world as the phone shows it. */
export const NAMES = {
  league: 'Offline Demo League',
  division: 'Offline Fall Demo',
  opened: 'Offline Falcons',
  unopened: 'Offline Herons',
  opponent: 'Offline Owls',
  candidate: 'Satchel Paige'
}

/** What Add Existing is searched for: the start of the candidate's first name. */
export const CANDIDATE_SEARCH = 'Satch'
/** The candidate as Add Existing and the roster list him. */
export const CANDIDATE_SHORT = 'Satchel P'
/** His row on Set Team Rosters: his name, not the search's or the note's. */
export const CANDIDATE_ROW = new RegExp(`\\b${CANDIDATE_SHORT}\\b`)

/** How long an offline screen may take to paint. */
export const SLOW = 15000

/** The world's ids the scenarios read. */
export interface OfflineWorld {
  manifest: FixtureManifest
  openedTeam: string
  unopenedTeam: string
  division: string
  league: string
  upcomingGame: string
  pastGame: string
  candidate: string
  /** The past game's HEVC video row; `playablePastVideo` puts its bytes. */
  video: string
}

export async function offlineWorld(ctx: HarnessContext): Promise<OfflineWorld> {
  const manifest = await ctx.fixture('offline-cache')
  const { ids } = manifest
  return {
    manifest,
    openedTeam: ids.openedTeam,
    unopenedTeam: ids.unopenedTeam,
    division: ids.division,
    league: ids.league,
    upcomingGame: ids.upcomingGame,
    pastGame: ids.pastGame,
    candidate: ids.candidate,
    video: ids.video
  }
}

/** The API requests the stack forwarded since `since`, in entry order. */
export async function apiRequests(
  ctx: HarnessContext,
  since: number
): Promise<LoggedRequest[]> {
  const control = ctx.stack.control
  if (control == null)
    throw new BlockedError('this stack has no request log to read')
  return requestRows(
    await control.call('GET', `requests?since=${since}&path=/api/v1/`)
  )
}

/** Waits until the request log has had no new row for `quietMs`. */
export async function untilQuiet(
  ctx: HarnessContext,
  since: number,
  quietMs = 8000,
  timeoutMs = 120000
): Promise<boolean> {
  const end = Date.now() + timeoutMs
  while (Date.now() < end) {
    const rows = await apiRequests(ctx, since)
    if (quietFor(rows, Date.now()) >= quietMs) return true
    await pauseMs(1000)
  }
  return false
}

/** Runs a setup or read-back statement on the stack's own database. */
export async function stackSql(
  ctx: HarnessContext,
  text: string,
  values: unknown[] = []
): Promise<Array<Record<string, unknown>>> {
  const control = ctx.stack.control
  if (control == null)
    throw new BlockedError("this stack's control routes run no SQL")
  return (await control.sql(text, values)).rows
}

/**
 * Makes the world's past-game video playable: a seed has no FFmpeg or
 * Space, so the world writes only its row. The stack's own media route
 * encodes a programme of the row's length, puts it in the Space under the
 * same id and writes the row again, as an upload before segments did
 * (`single-file`, `e2e/rigs/media/stackSpace.ts`); the world's row goes
 * first, as that route writes its own.
 */
export async function playablePastVideo(
  ctx: HarnessContext,
  world: OfflineWorld
): Promise<void> {
  const control = ctx.stack.control
  if (control == null)
    throw new BlockedError('this stack has no media route to put the video')
  const [row] = await stackSql(
    ctx,
    'select title, start_at, duration_sec from videos where id = $1',
    [world.video]
  )
  if (row == null) throw new Error(`the world has no video ${world.video}`)
  await stackSql(ctx, 'delete from videos where id = $1', [world.video])
  await stackMedia(control).singleFile({
    videoId: world.video,
    gameId: world.pastGame,
    title: String(row.title),
    startAt: new Date(String(row.start_at)).toISOString(),
    seconds: Number(row.duration_sec)
  })
}

/** Whether the candidate plays on the opened team: `player`, `member` or `none`. */
export async function candidateOnOpened(
  ctx: HarnessContext,
  world: OfflineWorld
): Promise<string> {
  const rows = await stackSql(
    ctx,
    `select case when bool_or(is_player) then 'player'
       when count(*) > 0 then 'member' else 'none' end as on_team
     from memberships where team_id = $1 and user_id = $2`,
    [world.openedTeam, world.candidate]
  )
  return String(rows[0]?.on_team)
}

interface Account {
  email: string
  password: string
}

/** Each account's session on each stack, as its one sign-in answers it. */
const sessions = new Map<string, Promise<string>>()

async function passwordSignIn(
  apiBase: string,
  account: Account
): Promise<string> {
  const { signInTestAccount } =
    await import('../../../src/test/passwordFixtures')
  return await signInTestAccount(apiBase, account)
}

/**
 * `account`'s session token on the stack at `origin`, signed in once: the
 * stack verifies one password per account at a time and answers "busy" to
 * a second, so reads made side by side share the one sign-in. A sign-in
 * that finds verification busy (other scenarios' sign-ins) tries again.
 */
export async function sessionOf(
  origin: string,
  account: Account,
  signIn: (
    apiBase: string,
    account: Account
  ) => Promise<string> = passwordSignIn
): Promise<string> {
  const key = `${origin} ${account.email}`
  let session = sessions.get(key)
  if (session == null) {
    session = retryWhileBusy(
      `signing ${account.email} in on ${origin}`,
      async () => await signIn(`${origin}/api/v1`, account)
    )
    sessions.set(key, session)
    // A failed sign-in is not kept: the next read signs in afresh.
    session.catch(() => sessions.delete(key))
  }
  return await session
}

/** Reads `path` of the stack's API as a world account. */
export async function apiAs(
  ctx: HarnessContext,
  account: Account,
  path: string
): Promise<unknown> {
  const token = await sessionOf(ctx.stack.origin, account)
  return await readJson(ctx.stack.origin, `/api/v1${path}`, {
    headers: { authorization: `Bearer ${token}` }
  })
}

/** The fixture's upcoming game, opened online: its event, then scoring. */
export async function scoringOnline(phone: OfflinePhone): Promise<void> {
  if (!(await phone.openUpcomingEvent(SLOW)))
    throw new Error('The upcoming event did not open online')
  if (!(await phone.openScoring()))
    throw new Error('Scoring did not open online')
}

/**
 * Set Team Rosters on the opened team's side, Add Existing, and a search
 * for the candidate: answers whether he is listed. Leaves the search open.
 */
export async function searchCandidate(
  phone: OfflinePhone,
  timeout = 15000
): Promise<boolean> {
  await phone.tap(/^Open scoring menu$/)
  await phone.tap(/^Set Team Rosters$/)
  await pauseMs(1000)
  await phone.rosterSide(NAMES.opened)
  const add = await phone.revealAddExisting()
  if (add == null) throw new Error('Add Existing Player is not reachable')
  await phone.tapNode(add)
  await pauseMs(700)
  const search = await phone.waitFor(/^Search players$/, timeout)
  if (search == null) return false
  await phone.tapNode(search)
  await phone.type(CANDIDATE_SEARCH)
  return (
    (await phone.waitFor(new RegExp(`^Choose ${CANDIDATE_SHORT}\\b`), 20000)) !=
    null
  )
}

/**
 * Closes the search and the roster sheet without saving: Cancel for the
 * search, then the clean roster's Back. Fails if the roster is still open.
 */
export async function cancelRosters(phone: OfflinePhone): Promise<void> {
  await phone.m.hideKeyboard().catch(() => undefined)
  await phone.tryTap(/^Cancel$/, 5000)
  await phone.gone(/^Search players$/, 5000)
  await phone.tryTap(/^Back$/, 5000)
  if ((await phone.gone(/^Save Rosters$/, 5000)) == null)
    throw new Error('Set Team Rosters is still open')
}

/**
 * Chooses the listed candidate and adds him to the roster: Add to Roster
 * opens with the jersey field focused, so the number pad's Done first,
 * then the sheet's own button, lifted above the fold. Answers whether his
 * row is back on Set Team Rosters.
 */
export async function addCandidate(phone: OfflinePhone): Promise<boolean> {
  const choose = await phone.waitFor(
    new RegExp(`^Choose ${CANDIDATE_SHORT}\\b`),
    20000
  )
  if (choose == null) return false
  // The search takes taps with the keyboard open; hiding it moves the row.
  await phone.tapNode(choose)
  await pauseMs(1500)
  const done = await phone.waitFor(
    /^Done$/,
    3000,
    n => (n.bounds?.y ?? 0) > phone.screen.height * 0.5
  )
  if (done != null) {
    await phone.tapNode(done)
    await pauseMs(800)
  }
  const reachable = (n: {
    type?: string
    bounds?: { y: number; height: number }
  }): boolean =>
    (n.type ?? '').includes('Button') &&
    n.bounds != null &&
    n.bounds.y + n.bounds.height < phone.screen.height * 0.92
  let confirm = await phone.waitFor(/^Add to Roster$/, 8000, reachable)
  for (let lift = 0; confirm == null && lift < 4; lift++) {
    await phone.swipeUp(0.7, 0.35)
    confirm = await phone.waitFor(/^Add to Roster$/, 3000, reachable)
  }
  if (confirm == null) return false
  await phone.tapNode(confirm)
  // Both sheets close on the add: Add to Roster and the search.
  const closed = await phone.gone(
    /^(Add as Pool Player|Search players)$/,
    10000
  )
  if (closed == null) return false
  const row = await phone.waitFor(
    CANDIDATE_ROW,
    10000,
    n => !/^Choose |was added|already on the roster/.test(label(n))
  )
  return row != null && (await phone.find(/^Save Rosters$/)) != null
}

/** Save Rosters, and the sheet closed. */
export async function saveRosters(phone: OfflinePhone): Promise<void> {
  if (!(await phone.tryTap(/^Save Rosters$/, 5000))) return
  if ((await phone.gone(/^Save Rosters$/, 5000)) != null) return
  // Not saved: Cancel drops the change and stays, and Back then closes.
  await phone.tryTap(/^Cancel$/, 3000)
  await phone.tryTap(/^Back$/, 3000)
}

/** Confirm Swap on the swap sheet, unrecorded; leaves the sheet closed. */
export async function swapSides(phone: OfflinePhone): Promise<void> {
  await phone.swapSheetText()
  await phone.tap(/^(Confirm Swap|Reset and Swap)$/, 10000)
  if ((await phone.gone(/^(Confirm Swap|Reset and Swap)$/, 30000)) == null)
    await phone.tryTap(/^Cancel$/, 3000)
}

/** The game rows the open schedule list shows. */
export async function scheduleRows(phone: OfflinePhone): Promise<number> {
  await phone.waitFor(GAME_ROW, SLOW, phone.aboveTabBar)
  await pauseMs(1500)
  return (await phone.gameRows()).length
}

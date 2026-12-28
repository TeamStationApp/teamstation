import { expect } from 'chai'

import { makeId } from '../../../../src/common/ids'
import { MOTION_FRAMES_GAP, pageFor } from '../../../core/masonGap'
import { checkMotion, type MotionReport } from '../../../core/motion'
import { eventually } from '../../../core/readback'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import type { HTTPRequest } from '../../../core/web'
import { exists, waitForCss } from '../../../core/webReads'
import { stackControl, stackMedia } from '../../../rigs/media/stackSpace'
import {
  apiAs,
  atPath,
  type Call,
  guardiansWorld,
  needStills,
  originOf,
  PHONE,
  shown,
  signedIn,
  signedOut,
  sqlRows,
  topText,
  where
} from '../../../rigs/people/guardianPages'
import { literal } from '../../../rigs/people/guardianPagesLogic'

/**
 * The video gate on a game's Watch tab, in a phone-sized browser: the
 * program video's poster is a real public still for anybody, and playing it
 * asks a guest to log in and a signed-in non-member to request membership.
 * The highlights, which name players, are a login card for a guest and the
 * list, with its thumbnails, for anybody signed in. The page never asks for
 * a video or a list it may not have. Once an administrator approves, the
 * video is the new member's. Game 1 of Demo Hawks (`guardians` world) has a ready
 * video and four highlights; Grant Hartwig (`follower`) follows the team
 * and belongs to nothing; Babe Ruth (`admin`) administers it.
 */

const PREVIEW = '[data-testid="gameVideoPreview"]'
const HIGHLIGHT = '[aria-label^="Play highlight:"]'
const LOGIN_CARD = '[data-testid="highlights-login"]'
const HIGHLIGHTS_WAIT = '[data-testid="highlights-shown-loading"]'
const WARNING = '[data-testid="warningSheet"]'
const SECOND_CAMERA = 'Second camera'

const watchPath = (game: string): string => `/games/${game}?tab=watch`

/**
 * Every `/playback` request the page makes, and the answer it got. The
 * session must observe the network (`signedIn`/`signedOut` with
 * `observeNetwork`), or both lists stay empty and "never asked" proves
 * nothing.
 */
function playbackCalls(session: WebSession): {
  asked: string[]
  answered: number[]
} {
  const calls = { asked: [] as string[], answered: [] as number[] }
  session.page.on('request', request => {
    if (request.url().includes('/playback')) calls.asked.push(request.url())
  })
  session.page.on('response', response => {
    if (response.url().includes('/playback'))
      calls.answered.push(response.status())
  })
  return calls
}

/**
 * Every highlight list the page asks for, and every request of its own that
 * was refused. The session must observe the network, as for `playbackCalls`.
 */
function listCalls(session: WebSession): {
  asked: string[]
  failed: string[]
} {
  const calls = { asked: [] as string[], failed: [] as string[] }
  session.page.on('request', request => {
    const { pathname } = new URL(request.url())
    if (/\/videos\/[^/]+\/highlights$/.test(pathname))
      calls.asked.push(pathname)
  })
  session.page.on('response', response => {
    const { pathname } = new URL(response.url())
    if (
      /\/api\/v1\/(games|videos)\//.test(pathname) &&
      response.status() >= 400
    )
      calls.failed.push(`${response.status()} ${pathname}`)
  })
  return calls
}

/**
 * Holds every request whose path ends with `path` while `act` runs, which is
 * handed what lets them go.
 */
async function holding(
  session: WebSession,
  path: string,
  act: (release: () => Promise<void>) => Promise<void>
): Promise<void> {
  const held: HTTPRequest[] = []
  let open = false
  const pass = async (request: HTTPRequest): Promise<void> => {
    // A request the page gave up is nobody's to answer.
    await request.continue().catch(() => undefined)
  }
  const intercept = (request: HTTPRequest): void => {
    if (request.isInterceptResolutionHandled()) return
    if (!open && new URL(request.url()).pathname.endsWith(path))
      held.push(request)
    else pass(request).catch(() => undefined)
  }
  await session.page.setRequestInterception(true)
  session.page.on('request', intercept)
  const release = async (): Promise<void> => {
    open = true
    await Promise.all(held.splice(0).map(pass))
  }
  try {
    await act(release)
  } finally {
    await release()
    session.page.off('request', intercept)
    await session.page.setRequestInterception(false)
  }
}

/** Runs `act` with motion on, then again with Reduce Motion. */
async function inBothMotions(
  session: WebSession,
  act: (reduced: boolean) => Promise<void>
): Promise<void> {
  const page = pageFor(session, MOTION_FRAMES_GAP)
  for (const reduced of [false, true]) {
    await page.emulateMediaFeatures([
      {
        name: 'prefers-reduced-motion',
        value: reduced ? 'reduce' : 'no-preference'
      }
    ])
    await act(reduced)
  }
  await page.emulateMediaFeatures([
    { name: 'prefers-reduced-motion', value: 'no-preference' }
  ])
}

/** Samples the page through `act`: it changed, and nothing jumped. */
async function moves(
  ctx: HarnessContext,
  session: WebSession,
  label: string,
  reduced: boolean,
  act: () => Promise<void>,
  ignore: RegExp[] = []
): Promise<void> {
  const report: MotionReport = await checkMotion(
    pageFor(session, MOTION_FRAMES_GAP),
    `${label}${reduced ? '-reduced' : ''}`,
    act,
    {
      dir: ctx.artifact('motion'),
      reducedMotion: reduced,
      ignore,
      stripAlways: true
    }
  )
  expect(report.changed, `${report.label} was sampled changing`).equals(true)
  expect(report.flags, `${report.label}: ${report.report}`).deep.equals([])
}

/** Every picture `css` finds has loaded: a real still, not a blank. */
async function pictured(session: WebSession, css: string): Promise<void> {
  await session.web.waitFor(
    (selector: string) => {
      const images = [
        ...document.querySelectorAll<HTMLImageElement>(`${selector} img`)
      ]
      return (
        images.length > 0 &&
        images.every(image => image.complete && image.naturalWidth > 0)
      )
    },
    { timeout: 20000 },
    css
  )
}

/** How many highlights the page's list holds. */
async function listed(session: WebSession, count: number): Promise<void> {
  await session.web.waitFor(
    (selector: string, wanted: number) =>
      document.querySelectorAll(selector).length === wanted,
    { timeout: 20000 },
    HIGHLIGHT,
    count
  )
}

/**
 * Opens the game's Watch tab signed out and waits for its poster and the
 * card that asks for login in place of the highlights.
 */
async function openWatchAsGuest(
  ctx: HarnessContext,
  guest: WebSession,
  game: string
): Promise<void> {
  await guest.m.openLink({ link: originOf(ctx) + watchPath(game) })
  await waitForCss(guest, LOGIN_CARD, { timeout: 20000 })
  await pictured(guest, PREVIEW)
  expect(await exists(guest, HIGHLIGHT)).equals(false)
  expect(await exists(guest, WARNING)).equals(false)
}

/**
 * Opens the game's Watch tab and waits for its poster and highlights. With
 * `stills`, every picture of the two must have loaded: real stills, not a
 * blank. Nothing plays, and no warning is up.
 */
async function openWatch(
  ctx: HarnessContext,
  session: WebSession,
  game: string,
  stills: boolean
): Promise<void> {
  await session.m.openLink({ link: originOf(ctx) + watchPath(game) })
  await waitForCss(session, PREVIEW, { timeout: 20000 })
  await waitForCss(session, HIGHLIGHT, { timeout: 20000 })
  if (stills) {
    await pictured(session, PREVIEW)
    await pictured(session, HIGHLIGHT)
  }
  expect(await exists(session, WARNING)).equals(false)
}

/** Nothing plays: no video element on the page. */
async function nothingPlays(session: WebSession): Promise<void> {
  expect(await exists(session, 'video')).equals(false)
}

/**
 * A second recording of the game, as long as its first highlight and no
 * longer, so its list is the shorter one. Answers how many highlights that
 * list holds.
 */
async function shorterCamera(
  ctx: HarnessContext,
  reader: Call,
  game: string,
  video: string
): Promise<number> {
  const list = async (id: string): Promise<number[]> => {
    const answer = await reader('GET', `/videos/${id}/highlights`)
    expect(answer.status).equals(200)
    return (answer.body.highlights as Array<{ playOffsetSec: number }>)
      .map(row => row.playOffsetSec)
      .sort((a, b) => a - b)
  }
  const plays = await list(video)
  expect(plays.length).greaterThan(1)
  const [row] = await sqlRows(
    ctx,
    'SELECT start_at, sync_offset_sec FROM videos WHERE id = $1',
    [video]
  )
  const startAt =
    new Date(String(row.start_at)).getTime() -
    Number(row.sync_offset_sec) * 1000
  const second = makeId('video')
  await stackMedia(stackControl(ctx)).singleFile({
    videoId: second,
    gameId: game,
    title: SECOND_CAMERA,
    startAt: new Date(startAt).toISOString(),
    seconds: Math.floor((plays[0] + plays[1]) / 2)
  })
  const shorter = (await list(second)).length
  expect(shorter).greaterThan(0).and.lessThan(plays.length)
  return shorter
}

/**
 * A guest sees the real poster, and a card in place of the highlights that
 * asks him to log in and names nobody; the page asks for neither the video
 * nor the list, and nothing it asks for is refused. Tapping the video asks
 * him to log in first, and its button takes him to sign-in with the game's
 * Watch tab to return to. The card's button does the same, and signing in
 * there brings him back to the tab with the list in it. Signed in, a tap on
 * a camera that recorded fewer of the plays crosses to its shorter list, and
 * what is under the list rises with it.
 */
async function guestPostersLogin(ctx: HarnessContext): Promise<void> {
  const world = await guardiansWorld(ctx)
  needStills(world)
  const { accounts, ids } = world
  const game = watchPath(ids.game1)
  const asFollower = await apiAs(ctx, accounts.follower)
  const named = await asFollower('GET', `/videos/${ids.video1}/highlights`)
  expect(named.status).equals(200)
  const titles = (named.body.highlights as Array<{ title: string }>).map(
    row => row.title
  )
  expect(titles.length).greaterThan(1)

  const guest = await signedOut(ctx, PHONE, true)
  const calls = playbackCalls(guest)
  const lists = listCalls(guest)
  await openWatchAsGuest(ctx, guest, ids.game1)
  await nothingPlays(guest)
  await ctx.checkpoint(
    'guest-thumbnails',
    {
      expect: [
        { text: "Log in to see this game's highlights." },
        { text: 'Log in or create an account first', absent: true }
      ],
      readBack: async () => {
        const text = await topText(guest)
        for (const title of titles)
          expect(text, 'the page names a highlight').not.includes(title)
        const refused = await (
          await apiAs(ctx, null)
        )('GET', `/videos/${ids.video1}/highlights`)
        expect(refused.status).equals(401)
      }
    },
    guest.m
  )
  await inBothMotions(guest, async reduced => {
    await holding(guest, '/auth/me', async release => {
      await guest.m.openLink({ link: originOf(ctx) + game })
      await waitForCss(guest, HIGHLIGHTS_WAIT, { timeout: 20000 })
      await moves(ctx, guest, 'highlights-login-card', reduced, async () => {
        await release()
        await waitForCss(guest, LOGIN_CARD, { timeout: 20000 })
      })
    })
  })

  await guest.m.tapOn({ css: PREVIEW })
  await waitForCss(guest, WARNING, { timeout: 20000 })
  await ctx.checkpoint(
    'guest-warning',
    { expect: [{ text: 'Log in or create an account first.*' }] },
    guest.m
  )
  // The card under the sheet has a button of the same words.
  await guest.m.tapOn({
    css: `${WARNING} [data-testid="settings-pill-button"]`
  })
  await atPath(guest, '/sign-in')
  expect((await where(guest)).searchParams.get('next')).equals(game)
  expect(await exists(guest, 'input')).equals(true)

  await openWatchAsGuest(ctx, guest, ids.game1)
  await nothingPlays(guest)
  await guest.m.tapOn({ css: `${LOGIN_CARD} [role="button"]` })
  await atPath(guest, '/sign-in')
  expect((await where(guest)).searchParams.get('next')).equals(game)
  expect(calls.asked).deep.equals([])
  expect(lists.asked).deep.equals([])
  expect(lists.failed, JSON.stringify(lists.failed)).deep.equals([])
  await ctx.signIn('follower', guest.m)
  await atPath(guest, `/games/${ids.game1}`)
  await listed(guest, titles.length)
  expect(await exists(guest, LOGIN_CARD)).equals(false)
  await ctx.checkpoint(
    'highlights-after-login',
    { expect: [{ text: 'Log in / Sign up', absent: true }] },
    guest.m
  )
  await inBothMotions(guest, async reduced => {
    await holding(guest, `/videos/${ids.video1}/highlights`, async release => {
      await guest.m.openLink({ link: originOf(ctx) + game })
      await waitForCss(guest, HIGHLIGHTS_WAIT, { timeout: 20000 })
      await moves(ctx, guest, 'highlights-list', reduced, async () => {
        await release()
        await listed(guest, titles.length)
      })
    })
  })

  const shorter = await shorterCamera(ctx, asFollower, ids.game1, ids.video1)
  await inBothMotions(guest, async reduced => {
    await guest.m.openLink({
      link: `${originOf(ctx)}${game}&video=${encodeURIComponent(ids.video1)}`
    })
    await waitForCss(guest, HIGHLIGHT, { timeout: 20000 })
    await listed(guest, titles.length)
    await moves(
      ctx,
      guest,
      'highlights-camera',
      reduced,
      async () => {
        await guest.m.tapOn({ text: SECOND_CAMERA, role: 'tab' })
        await listed(guest, shorter)
      },
      // The poster above says the other recording's length at once.
      [/^\d+:\d\d(:\d\d)?$/]
    )
  })
  // A nonmember still, whatever he may read: no video was asked for.
  expect(calls.asked).deep.equals([])
}

/**
 * Signed in, the follower sees the same posters; a highlight asks him to
 * request membership, and he asks to join Demo Hawks, one of the game's two
 * teams. The request waits for an administrator, the page still never asks
 * for the video, and the server still refuses it to him.
 */
async function nonmemberRequest(ctx: HarnessContext): Promise<void> {
  const world = await guardiansWorld(ctx)
  needStills(world)
  const { accounts, ids } = world
  const follower = accounts.follower
  const grant = await signedIn(ctx, 'follower', PHONE, true)
  const calls = playbackCalls(grant)
  await openWatch(ctx, grant, ids.game1, true)
  await nothingPlays(grant)
  await grant.m.tapOn({ css: HIGHLIGHT, index: 0 })
  await shown(grant, 'Request membership')
  await ctx.checkpoint(
    'nonmember-warning',
    { expect: [{ text: literal('Request membership') }] },
    grant.m
  )
  await grant.m.tapOn({ text: 'Request membership', role: 'button' })
  await waitForCss(grant, '[role="radio"]', { timeout: 15000 })
  // A radio is found by its whole accessible name: maestro-d matches text
  // with a role exactly, never as a pattern.
  await grant.m.tapOn({ text: ids.teamAName, role: 'radio' })
  await grant.m.tapOn({ text: 'Send request', role: 'button' })
  await shown(grant, 'Membership request sent')
  expect(calls.asked).deep.equals([])
  const asFollower = await apiAs(ctx, follower)
  await ctx.checkpoint(
    'membership-request-sent',
    {
      expect: [{ text: literal('Membership request sent') }],
      readBack: async () => {
        const pending = await sqlRows(
          ctx,
          "SELECT status, terms->>'teamId' AS team FROM group_requests WHERE kind = 'membership' AND sender_id = $1",
          [follower.userId]
        )
        expect(pending).deep.equals([{ status: 'pending', team: ids.teamA }])
        const stillLocked = await asFollower(
          'GET',
          `/videos/${ids.video1}/playback`
        )
        expect(stillLocked.status).equals(403)
      }
    },
    grant.m
  )
}

/**
 * The follower's request to join Demo Hawks (sent as the app sends it) is
 * approved by the team's administrator. The video the server refused him
 * is his now, and the Watch tab, which never asked for it before, asks and
 * is answered.
 */
async function approvalUnlocks(ctx: HarnessContext): Promise<void> {
  const world = await guardiansWorld(ctx)
  const { accounts, ids } = world
  const grant = await signedIn(ctx, 'follower', PHONE, true)
  const calls = playbackCalls(grant)
  await openWatch(ctx, grant, ids.game1, false)
  await nothingPlays(grant)
  expect(calls.asked).deep.equals([])

  const asFollower = await apiAs(ctx, accounts.follower)
  const sent = await asFollower('POST', '/relationship-requests', {
    kind: 'membership',
    teamId: ids.teamA,
    idempotencyKey: `video-gate-${world.nonce}`
  })
  expect(sent.status, JSON.stringify(sent.body)).oneOf([200, 201])
  const requestId = sent.body.id as string
  const pending = await sqlRows(
    ctx,
    'SELECT status FROM group_requests WHERE id = $1',
    [requestId]
  )
  expect(pending.map(row => row.status)).deep.equals(['pending'])
  const stillLocked = await asFollower('GET', `/videos/${ids.video1}/playback`)
  expect(stillLocked.status).equals(403)

  const asAdmin = await apiAs(ctx, accounts.admin)
  const accepted = await asAdmin(
    'POST',
    `/relationship-requests/${requestId}/accept`,
    {}
  )
  expect(accepted.status, JSON.stringify(accepted.body)).equals(200)
  const unlocked = await asFollower('GET', `/videos/${ids.video1}/playback`)
  expect(unlocked.status).equals(200)

  // The same browser, the page loaded afresh. A member's Watch tab has the
  // player where the gated poster was, so it waits for the highlights.
  await grant.m.openLink({ link: originOf(ctx) + watchPath(ids.game1) })
  await waitForCss(grant, HIGHLIGHT, { timeout: 20000 })
  await eventually(async () => {
    expect(calls.answered, 'the page asked for the video').includes(200)
  })
  await ctx.checkpoint(
    'member-watch',
    {
      expect: [
        { text: literal('Request membership'), absent: true },
        { text: literal('Log in / Sign up'), absent: true }
      ],
      readBack: async () => {
        const decided = await sqlRows(
          ctx,
          'SELECT status FROM group_requests WHERE id = $1',
          [requestId]
        )
        expect(decided.map(row => row.status)).deep.equals(['accepted'])
      }
    },
    grant.m
  )
}

export default defineHarness({
  id: 'people/membership/video-gate',
  title:
    "A game's videos show real posters to anybody and its highlights to anybody signed in, ask a guest to log in and a non-member to request membership, and open on approval",
  kind: 'e2e',
  covers: [
    'src/app/screens/MembershipAccess.tsx',
    'src/app/screens/GameScreen.tsx',
    'src/app/screens/GameWatchLayout.tsx',
    'src/app/components/WarningSheet.tsx',
    'src/server/routes/media.ts',
    'src/server/routes/teams.ts',
    'src/server/groups/requests.ts'
  ],
  stack: 'isolated',
  fixtures: ['guardians'],
  exclusive: false,
  surfaces: { 'web-chromium': { devices: [] } },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 8,
  guards: [],
  faults: [
    'api-500',
    'api-hang',
    'api-garbage',
    'wrong-data',
    'not-saved',
    'hidden-element',
    'blank-screen'
  ],
  manual: false,
  scenarios: {
    'guest-posters-login': guestPostersLogin,
    'nonmember-request': nonmemberRequest,
    'approval-unlocks': approvalUnlocks
  }
})

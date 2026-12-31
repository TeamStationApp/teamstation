import { expect } from 'chai'

import { checkMotion } from '../../../core/motion'
import { sentAmong } from '../../../core/networkLog'
import { eventually } from '../../../core/readback'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import { recordScreen } from '../../../core/video'
import { exists, waitForCss } from '../../../core/webReads'
import { motionPage } from '../../../rigs/app/motionPage'
import {
  apiAs,
  atPath,
  guardiansWorld,
  needStills,
  originOf,
  PHONE,
  shown,
  signedIn,
  signedOut,
  sqlRows,
  where
} from '../../../rigs/people/guardianPages'
import { literal } from '../../../rigs/people/guardianPagesLogic'

/**
 * The video gate on a game's Watch tab, in a phone-sized browser: the
 * program video's poster and the highlights' thumbnails are real public
 * stills for anybody, but playing one asks a guest to log in and a
 * signed-in non-member to request membership, and the page never asks for
 * a video it may not play. Once an administrator approves, the video is
 * the new member's. Game 1 of Demo Hawks (`guardians` world) has a ready
 * video and four highlights; Grant Hartwig (`follower`) follows the team
 * and belongs to nothing; Babe Ruth (`admin`) administers it.
 */

const PREVIEW = '[data-testid="gameVideoPreview"]'
const HIGHLIGHT = '[aria-label^="Play highlight:"]'
/** The dot in a choice's ring (`RadioMark`), drawn only while it is chosen. */
const CHOSEN_DOT = '[role="radio"] > :last-child > *'

const watchPath = (game: string): string => `/games/${game}?tab=watch`

/**
 * Every `/playback` request the page has made so far, and the answers it got.
 * The session is opened with `observeNetwork` (`signedIn`/`signedOut`).
 */
function playbackCalls({ network }: WebSession): {
  asked: () => Promise<string[]>
  answered: () => Promise<number[]>
} {
  return {
    asked: async () => {
      // Since the browser opened, so the page's own reads are among them.
      const sent = await sentAmong(network, { url: '/playback' }, '/api/')
      return sent.map(({ path }) => path)
    },
    answered: async () => {
      const sent = await network.exchanges({ url: '/playback' })
      return sent.flatMap(({ response }) =>
        response == null ? [] : [response.status]
      )
    }
  }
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
  if (stills)
    await session.web.waitFor(
      (preview: string, highlight: string) => {
        const images = [
          ...document.querySelectorAll<HTMLImageElement>(
            `${preview} img, ${highlight} img`
          )
        ]
        return (
          images.length > 1 &&
          images.every(image => image.complete && image.naturalWidth > 0)
        )
      },
      { timeout: 20000 },
      PREVIEW,
      HIGHLIGHT
    )
  expect(await exists(session, '[data-testid="warningSheet"]')).equals(false)
}

/** Nothing plays: no video element on the page. */
async function nothingPlays(session: WebSession): Promise<void> {
  expect(await exists(session, 'video')).equals(false)
}

/**
 * A guest sees the real poster and thumbnails. Tapping the video asks him
 * to log in first, and its button takes him to sign-in with the game's
 * Watch tab to return to; a highlight asks the same, and its warning
 * closes. The page never asks for the video.
 */
async function guestPostersLogin(ctx: HarnessContext): Promise<void> {
  const world = await guardiansWorld(ctx)
  needStills(world)
  const { ids } = world
  const game = watchPath(ids.game1)
  const guest = await signedOut(ctx, PHONE, true)
  const calls = playbackCalls(guest)
  await openWatch(ctx, guest, ids.game1, true)
  await nothingPlays(guest)
  await ctx.checkpoint(
    'guest-thumbnails',
    { expect: [{ text: 'Log in or create an account first', absent: true }] },
    guest.m
  )
  await guest.m.tapOn({ css: PREVIEW })
  await shown(guest, 'Log in or create an account first')
  await ctx.checkpoint(
    'guest-warning',
    { expect: [{ text: 'Log in or create an account first.*' }] },
    guest.m
  )
  await guest.m.tapOn({ text: 'Log in / Sign up', role: 'button' })
  await atPath(guest, '/sign-in')
  expect((await where(guest)).searchParams.get('next')).equals(game)
  expect(await exists(guest, 'input')).equals(true)
  await openWatch(ctx, guest, ids.game1, true)
  await nothingPlays(guest)
  await guest.m.tapOn({ css: HIGHLIGHT, index: 0 })
  await shown(guest, 'Log in / Sign up')
  await guest.m.tapOn({ text: 'Close warning', role: 'button', index: 1 })
  expect(await calls.asked()).deep.equals([])
}

/**
 * Signed in, the follower sees the same posters; a highlight asks him to
 * request membership, and he asks to join Demo Hawks, one of the game's two
 * teams. The request waits for an administrator, the page still never asks
 * for the video, and the server still refuses it to him. "Done" closes the
 * sheet. Everything the sheet does eases, from opening to closing.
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
  /** A tap in the page, and a check that all it changed eased. */
  const watched = async (
    what: string,
    tap: () => Promise<unknown>,
    done: () => Promise<unknown>
  ): Promise<void> => {
    const report = await checkMotion(
      motionPage(grant.m),
      what,
      async () => {
        await tap()
        await done()
      },
      // The sheet's outer box is named a dialog once it has slid up.
      {
        dir: ctx.artifact('motion'),
        strict: true,
        ignore: ['[dialog]'],
        marks: { 'chosen dot': CHOSEN_DOT }
      }
    )
    expect(report.changed, `${what}: something changed`).equals(true)
  }
  const press = (name: string) => async () =>
    await grant.m.tapOn({ text: name, role: 'button' })
  await recordScreen(grant.m, ctx.runDir, 'membership-sheet', async () => {
    await watched(
      'the sheet opens',
      async () => await grant.m.tapOn({ css: HIGHLIGHT, index: 0 }),
      async () => {
        await shown(grant, 'Request membership')
      }
    )
    await ctx.checkpoint(
      'nonmember-warning',
      { expect: [{ text: literal('Request membership') }] },
      grant.m
    )
    await watched('the choices come', press('Request membership'), async () => {
      await waitForCss(grant, '[role="radio"]', { timeout: 15000 })
    })
    // A radio is found by its whole accessible name: maestro-d matches text
    // with a role exactly, never as a pattern.
    await watched(
      'a team chosen',
      async () => await grant.m.tapOn({ text: ids.teamAName, role: 'radio' }),
      async () => {
        await waitForCss(grant, '[role="radio"][aria-checked="true"]')
      }
    )
    await watched('the request sent', press('Send request'), async () => {
      await shown(grant, 'Membership request sent')
    })
    await ctx.checkpoint(
      'nonmember-request-sent',
      {
        expect: [
          { text: literal('Membership request sent') },
          { text: literal('Done') }
        ]
      },
      grant.m
    )
    await watched('the sheet closes', press('Done'), async () => {
      await waitForCss(grant, '[data-testid="warningSheet"]', {
        hidden: true,
        timeout: 15000
      })
    })
  })
  expect(await calls.asked()).deep.equals([])
  const asFollower = await apiAs(ctx, follower)
  await ctx.checkpoint(
    'membership-request-sent',
    {
      expect: [{ text: literal('Membership request sent'), absent: true }],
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
  expect(await calls.asked()).deep.equals([])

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
    expect(await calls.answered(), 'the page asked for the video').includes(200)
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
    "A game's videos show real posters to anybody, ask a guest to log in and a non-member to request membership, and open on approval",
  kind: 'e2e',
  covers: [
    'src/app/screens/MembershipAccess.tsx',
    'src/app/screens/GameScreen.tsx',
    'src/app/screens/GameWatchLayout.tsx',
    'src/app/components/WarningSheet.tsx',
    'src/server/routes/media.ts',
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
  minutes: 5,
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

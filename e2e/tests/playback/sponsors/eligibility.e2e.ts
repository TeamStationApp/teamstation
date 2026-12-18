import { appendFileSync } from 'node:fs'

import { expect } from 'chai'

import { makeId } from '../../../../src/common/ids'
import type { GameSponsors } from '../../../../src/common/sponsors/types'
import { eventually } from '../../../core/readback'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import { apiToken } from '../../../rigs/media/recordingSeek'
import {
  acceptLogo,
  acceptReel,
  clientOf,
  DESKTOP,
  recordGame,
  signedInWeb,
  type Sponsored,
  sponsorWorld,
  stackKysely
} from './sponsorGame'

/**
 * E11, which league's sponsorship each viewer sees (#220): on the `sponsors`
 * world's interleague Dodgers @ Yankees (in the AL division), both leagues have
 * a logo and a reel, and the game is recorded so each is given the game's
 * logo and a pre-game reel. The Yankees player sees the AL's, the Dodgers
 * player the NL's, and the Yankees player moved to the Dodgers the NL's on
 * the next open. A member of the AL division, on both sides, sees the hash's
 * league on three opens, as does the NL admin, whose league is a team's and
 * not the division's. Signed out, the read is 401 and the game plays nothing.
 *
 * Each read of the API is logged to `eligibility.log`, the token left out;
 * each web open reads the drawn logo's address, which names its league. The
 * recording is the stack's own test programme (HEVC), uploaded as the apps
 * upload one, and the stack's database is read and written through its
 * `sql` control route.
 */

type Role = 'yankeesPlayer' | 'dodgersPlayer' | 'nlAdmin' | 'neutral'

interface Viewers {
  setup: Sponsored
  tokens: Record<Role, string>
}

/**
 * `GET /games/:gameId/sponsors` as `role` (or signed out), appended to
 * `eligibility.log` with its status and answer. The token is written as
 * `$TOKEN`.
 */
async function apiRead(
  ctx: HarnessContext,
  viewers: Viewers,
  step: string,
  gameId: string,
  role: Role | null
): Promise<{ status: number; body: GameSponsors | null }> {
  const url = `${viewers.setup.api}/games/${gameId}/sponsors`
  const response = await fetch(url, {
    headers:
      role == null ? {} : { authorization: `Bearer ${viewers.tokens[role]}` }
  })
  const status = response.status
  const text = await response.text()
  appendFileSync(
    ctx.artifact('eligibility.log'),
    `\n## ${step} (${new Date().toISOString()})\n$ GET ${
      role == null ? '' : `-H "authorization: Bearer $TOKEN" `
    }${url}   # ${role ?? 'signed out'}\nHTTP ${status}\n${text}\n`
  )
  return {
    status,
    body: status === 200 ? (JSON.parse(text) as GameSponsors) : null
  }
}

/** The league a read answered, its logo's and every reel's address checked to name it. */
function leagueOf(answer: GameSponsors | null): string | null {
  expect(answer, 'an answer').not.equals(null)
  const leagueId = answer!.leagueId
  if (leagueId == null) return null
  expect(answer!.logo?.url).contains(`/sponsors/${leagueId}/`)
  expect(answer!.reels, 'the league’s pre-game reel').length(1)
  expect(answer!.reels[0].url).contains(`/sponsors/${leagueId}/`)
  return leagueId
}

/** The game's card opened on `videoId`: the drawn logo's address, once it shows. */
async function drawnLogo(
  ctx: HarnessContext,
  web: WebSession,
  gameId: string,
  videoId: string
): Promise<string> {
  await web.m.openLink({
    link: `${ctx.stack.origin}/games/${gameId}?video=${videoId}`
  })
  let src = ''
  await eventually(async () => {
    // Read in the page, which has no helpers for `??` or `?.`.
    src = await web.page.evaluate(() => {
      const image = document.querySelector('[data-testid="sponsor-logo"] img')
      if (image == null) return ''
      const found = image.getAttribute('src')
      return typeof found === 'string' ? found : ''
    })
    expect(src, 'the card draws a sponsor logo').not.equals('')
  }, 60_000)
  return src
}

async function viewers(ctx: HarnessContext): Promise<Viewers> {
  const setup = await sponsorWorld(ctx)
  const token = async (role: Role): Promise<string> =>
    await apiToken(setup.api, setup.world.accounts[role])
  return {
    setup,
    tokens: {
      yankeesPlayer: await token('yankeesPlayer'),
      dodgersPlayer: await token('dodgersPlayer'),
      nlAdmin: await token('nlAdmin'),
      neutral: await token('neutral')
    }
  }
}

/** E11: each viewer's league, the hash for neutral ones, and none signed out. */
async function eligibleViewers(ctx: HarnessContext): Promise<void> {
  const { pickSide } =
    await import('../../../../src/server/sponsors/eligibility')
  const { placeReel } = await import('../../../../src/server/sponsors/reels')
  const seen = await viewers(ctx)
  const { setup } = seen
  const { world } = setup
  const sql = async (text: string, values: unknown[]): Promise<void> => {
    await setup.control.sql(text, values)
  }
  const { americanLeague, nationalLeague } = world.ids
  const gameId = world.ids.dodgersAtYankees
  const yankees = world.ids.yankees
  const dodgers = world.ids.dodgers
  const player = world.accounts.yankeesPlayer
  appendFileSync(
    ctx.artifact('eligibility.log'),
    `# E11 ${ctx.scenarioId} on ${ctx.stack.origin}\n` +
      `# American League ${americanLeague}, National League ${nationalLeague}\n` +
      `# Dodgers @ Yankees ${gameId} (AL division ${world.ids.division}), Yankees @ Red Sox ${world.ids.yankeesAtRedSox}\n`
  )
  // Each league's logo and reel, accepted by its admin.
  for (const [league, role] of [
    [americanLeague, 'alAdmin'],
    [nationalLeague, 'nlAdmin']
  ] as const) {
    const admin: Sponsored = {
      ...setup,
      league,
      gameId,
      admin: await clientOf(setup.api, world.accounts[role])
    }
    await acceptLogo(admin)
    await acceptReel(admin)
  }
  // Recorded a minute after the accepts: each league gives the game its
  // logo, and each its pre-game reel at the start.
  const startAt = new Date(Date.now() + 60_000)
  const recorded = await recordGame(setup, {
    gameId,
    startAt,
    dir: 'recording',
    angles: [{ title: 'Home Plate', durationSec: 120 }]
  })
  const db = stackKysely(setup.control)
  for (const league of [americanLeague, nationalLeague])
    expect(
      await placeReel(db, gameId, league, { slot: 'pregame' }, startAt),
      'a pre-game reel'
    ).not.equals(null)
  const videoId = recorded['Home Plate']

  // Teams: each player their own team's league.
  const yankeesRead = await apiRead(
    ctx,
    seen,
    'Yankees player',
    gameId,
    'yankeesPlayer'
  )
  expect(leagueOf(yankeesRead.body)).equals(americanLeague)
  const dodgersRead = await apiRead(
    ctx,
    seen,
    'Dodgers player',
    gameId,
    'dodgersPlayer'
  )
  expect(leagueOf(dodgersRead.body)).equals(nationalLeague)
  const web = await signedInWeb(ctx, player)
  expect(await drawnLogo(ctx, web, gameId, videoId)).contains(
    `/sponsors/${americanLeague}/`
  )
  await web.close()
  const dodgersWeb = await signedInWeb(ctx, world.accounts.dodgersPlayer)
  expect(await drawnLogo(ctx, dodgersWeb, gameId, videoId)).contains(
    `/sponsors/${nationalLeague}/`
  )
  await dodgersWeb.close()

  // The Yankees player moved to the Dodgers: the NL's, on the next open.
  const moveTo = async (from: string, to: string): Promise<void> => {
    await sql(
      'update memberships set team_id = $1 where user_id = $2 and team_id = $3',
      [to, player.userId, from]
    )
  }
  await moveTo(yankees, dodgers)
  try {
    const moved = await apiRead(
      ctx,
      seen,
      'Yankees player moved to the Dodgers',
      gameId,
      'yankeesPlayer'
    )
    expect(leagueOf(moved.body)).equals(nationalLeague)
    const movedWeb = await signedInWeb(ctx, player)
    expect(await drawnLogo(ctx, movedWeb, gameId, videoId)).contains(
      `/sponsors/${nationalLeague}/`
    )
    await movedWeb.close()
  } finally {
    await moveTo(dodgers, yankees)
  }

  // Neutral: a member of the game's division, so of both sides, gets the
  // hash's league on every open.
  const neutral = world.accounts.neutral
  await sql(
    'insert into division_members (id, user_id, division_id) values ($1, $2, $3)',
    [makeId('divisionMember'), neutral.userId, world.ids.division]
  )
  const hashed = (userId: string): string =>
    pickSide(gameId, userId) === 'home' ? americanLeague : nationalLeague
  for (let open = 1; open <= 3; open++) {
    const read = await apiRead(
      ctx,
      seen,
      `neutral (AL division member), open ${open}: the hash gives ${pickSide(gameId, neutral.userId)}`,
      gameId,
      'neutral'
    )
    expect(leagueOf(read.body)).equals(hashed(neutral.userId))
  }
  const neutralWeb = await signedInWeb(ctx, neutral)
  for (let open = 1; open <= 3; open++)
    expect(await drawnLogo(ctx, neutralWeb, gameId, videoId)).contains(
      `/sponsors/${hashed(neutral.userId)}/`
    )
  await neutralWeb.close()

  // Signed out: no read, and the game plays nothing.
  const signedOut = await apiRead(ctx, seen, 'signed out', gameId, null)
  expect(signedOut.status).equals(401)
  const visitor = await ctx.browser(DESKTOP, { h264: true })
  for (const link of [
    `${ctx.stack.origin}/teams/${yankees}`,
    `${ctx.stack.origin}/games/${gameId}?video=${videoId}`
  ]) {
    await visitor.m.openLink({ link })
    await new Promise(resolve => setTimeout(resolve, 8000))
    const shown = await visitor.page.evaluate(() => ({
      videos: document.querySelectorAll('video').length,
      logos: document.querySelectorAll('[data-testid="sponsor-logo"]').length
    }))
    expect(shown, `signed out at ${link}`).deep.equals({
      videos: 0,
      logos: 0
    })
  }
  await visitor.close()

  // Boundary: the NL admin's league is the Dodgers' but not the AL
  // division's, so it is neutral here; the AL division's own game it cannot
  // open at all.
  const boundary = await apiRead(
    ctx,
    seen,
    `NL admin on Dodgers @ Yankees (AL division): the hash gives ${pickSide(gameId, world.accounts.nlAdmin.userId)}`,
    gameId,
    'nlAdmin'
  )
  expect(leagueOf(boundary.body)).equals(hashed(world.accounts.nlAdmin.userId))
  const outside = await apiRead(
    ctx,
    seen,
    'NL admin on Yankees @ Red Sox (AL division, no NL team)',
    world.ids.yankeesAtRedSox,
    'nlAdmin'
  )
  expect(outside.status).equals(404)
}

export default defineHarness({
  id: 'playback/sponsors/eligibility',
  title:
    'Each viewer sees the sponsorship of their own team’s league, neutral viewers a stable hash’s, and signed-out visitors none',
  kind: 'e2e',
  covers: [
    'src/server/sponsors/eligibility.ts',
    'src/server/sponsors/logos.ts',
    'src/server/routes/sponsors.ts',
    'src/app/player/sponsors/useGameSponsors.ts',
    'src/app/screens/GameScreen.tsx'
  ],
  stack: 'isolated',
  fixtures: ['sponsors'],
  exclusive: false,
  surfaces: {
    'web-chromium': {
      devices: [],
      // The card plays the HEVC recording the scenario uploaded.
      browser: { role: 'browser', needs: ['video'], codecs: ['hevc'] }
    }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  sendsNoMail: true,
  minutes: 12,
  guards: [],
  faults: ['blank-screen', 'hidden-element'],
  manual: false,
  scenarios: {
    viewers: eligibleViewers
  }
})

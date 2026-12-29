import { expect } from 'chai'

import type { FixtureManifest } from '../../../core/fixtures'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { exists } from '../../../core/webReads'
import {
  type HeroWindow,
  originOf,
  shownText,
  waitForPath,
  waitForText,
  windowAs
} from '../../../rigs/app-shell/gameHero'
import { atRowTop } from '../../../rigs/platform/geometry'
import { badgeRows } from '../../../rigs/platform/peopleSections'

/** A phone-sized browser window, as the public reads a team's pages. */
const WINDOW: HeroWindow = {
  name: 'phone',
  size: { width: 390, height: 844 },
  touch: false
}

const MEMBERS_ONLY =
  "You need to be a member of one of the teams to watch this game's videos."

/** The API as `world`'s `role`, or as nobody. */
async function apiStatus(
  ctx: HarnessContext,
  world: FixtureManifest,
  role: 'nonmember' | undefined,
  path: string
): Promise<number> {
  const api = `${originOf(ctx)}/api/v1`
  let headers: Record<string, string> = {}
  if (role != null) {
    const { signInTestAccount } =
      await import('../../../../src/test/passwordFixtures')
    headers = {
      authorization: `Bearer ${await signInTestAccount(api, world.accounts[role])}`
    }
  }
  return (await fetch(`${api}${path}`, { headers })).status
}

/**
 * A team's public pages, read by someone who is not on it (signed out, or
 * signed in and a member of nothing here): the video library lists its
 * games but plays none, the schedule opens a game, the box score leaves the
 * team's notes out, and the staff list is names only, which nothing opens.
 * The API agrees: the game is public, its playback and box score are not.
 */
async function publicPages(
  ctx: HarnessContext,
  role: 'nonmember' | undefined
): Promise<void> {
  const world = await ctx.fixture('ui-tweaks')
  const { ids } = world
  const who = role ?? 'anonymous'
  const session = await windowAs(ctx, role, WINDOW)
  const { m } = session
  const open = async (path: string, expected: string): Promise<void> => {
    await m.openLink({ link: `${originOf(ctx)}${path}` })
    await waitForText(session, expected)
  }
  try {
    await open(`/teams/${ids.wolves}?tab=videos`, 'GAME VIDEO LIBRARY')
    await ctx.checkpoint(`${who}-videos`, {
      expect: [{ id: 'teamTabContent' }],
      readBack: async () => {
        expect(await exists(session, '[data-testid="teamTabContent"]')).equals(
          true
        )
      }
    })
    await m.tapOn({
      css: '[role="button"][aria-label*="Orchard Owls"]',
      timeout: 10000
    })
    await m.assertVisible({ id: 'gameVideoPreview', timeout: 20000 })
    await m.tapOn({ css: '[data-testid="gameVideoPreview"]' })
    await waitForText(session, MEMBERS_ONLY)
    await ctx.checkpoint(`${who}-video-warning`, {
      expect: [{ text: MEMBERS_ONLY }],
      readBack: async () => {
        expect(await exists(session, 'video[src]'), 'no video plays').equals(
          false
        )
      }
    })
    await m.tapOn({ text: 'Close warning', role: 'button', index: 1 })

    await open(`/teams/${ids.wolves}?tab=schedule`, 'Schedule')
    await m.tapOn({
      css: '[data-testid="schedule-display-row"]',
      index: 0,
      timeout: 10000
    })
    await waitForPath(session, path => path.includes('/games/'), 'a game')

    await open(
      `/games/${ids.finalGame}?tab=boxScore`,
      'individual player stats'
    )
    await ctx.checkpoint(`${who}-game`, {
      expect: [{ text: 'Private team notes', absent: true }],
      readBack: async () => {
        expect(await shownText(session)).not.includes('Private team notes')
      }
    })

    await open(`/teams/${ids.wolves}?tab=team`, 'ADMINS')
    await waitForText(session, 'Babe R')
    await waitForText(session, 'League admin')
    const inert = await session.web.evaluate(() => {
      const sections = document.querySelectorAll(
        '[data-testid="public-staff"], [data-testid="teamTabContent"]'
      )
      return (
        sections.length > 0 &&
        Array.from(sections).every(
          section =>
            section.querySelector('[role="button"], a, [tabindex="0"]') === null
        )
      )
    })
    const staffAddress = await session.web.url()
    await m.tapOn({ text: 'Babe R' })
    await m.pressKey({ key: 'ENTER' })
    await ctx.checkpoint(`${who}-staff`, {
      expect: [{ text: 'Babe R' }, { text: 'League admin' }],
      readBack: async () => {
        expect(inert, 'the staff list has nothing to press').equals(true)
        const rows = await badgeRows(session, 'League admin')
        expect(rows, 'rows with a League admin badge').not.deep.equals([])
        for (const { title, row, badge } of rows)
          expect(
            atRowTop(row, badge, { inset: 16, label: `${title}'s badge` })
          ).equals(undefined)
        expect(await session.web.url(), 'nothing opened').equals(staffAddress)
      }
    })

    for (const path of [
      `/games/${ids.finalGame}`,
      `/videos/${ids.finalVideo}/playback`,
      `/games/${ids.finalGame}/box-score`
    ])
      expect(await apiStatus(ctx, world, role, path), path).equals(
        path === `/games/${ids.finalGame}` ? 200 : role == null ? 401 : 403
      )
  } catch (error) {
    await m
      .takeScreenshot({ path: ctx.artifact(`${who}-failed.png`) })
      .catch(() => undefined)
    throw error
  } finally {
    await session.close()
  }
}

export default defineHarness({
  id: 'app-shell/public-access/team-pages',
  title:
    'Someone off the team reads its public pages, plays none of its videos and sees none of its notes',
  kind: 'e2e',
  covers: [
    'src/app/screens/PublicTeamContent.tsx',
    'src/app/screens/MembershipAccess.tsx',
    'src/app/screens/GameScreen.tsx',
    'src/app/components/ScheduleRow.tsx',
    'src/server/routes/media.ts',
    'src/server/routes/teams.ts'
  ],
  stack: 'isolated',
  fixtures: ['ui-tweaks'],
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
    'hidden-element',
    'blank-screen'
  ],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    anonymous: async ctx => {
      await publicPages(ctx, undefined)
    },
    'non-member': async ctx => {
      await publicPages(ctx, 'nonmember')
    }
  }
})

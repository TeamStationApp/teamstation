import { expect } from 'chai'

import { eventually } from '../../../core/readback'
import { BlockedError } from '../../../core/result'
import {
  defineHarness,
  type HarnessContext,
  type MasonPage,
  type WebSession
} from '../../../core/spec'

/**
 * Migrated accounts under their canonical ids, in a phone-wide browser on
 * the stack (the old `src/app/userIds.e2e.ts`, which read its accounts from
 * a `TS_USER_IDS_FIXTURE` file nothing wrote; the `user-ids` world makes
 * them now): a player page's old numeric URL is upgraded to the canonical id
 * with its query and fragment kept, the API answers the canonical id and
 * refuses the old one, the roster pairs the two, and the scorer's scoring
 * preferences, stored under the old id, are moved to the canonical one when
 * the scoring screen reads them. The page is read only through the
 * session's `web` (Mason's `evalBrowserScript`).
 */

const PHONE = { width: 402, height: 874 }

/** Reads an API route as the signed-in page: its status and its JSON. */
async function apiGet(
  web: MasonPage,
  path: string
): Promise<{ status: number; body: any }> {
  return await web.evaluate(async (route: string) => {
    const response = await fetch(`/api/v1${route}`, { credentials: 'include' })
    const text = await response.text()
    return {
      status: response.status,
      body: text === '' ? null : JSON.parse(text)
    }
  }, path)
}

/** The world, and the browser signed in as its scorer: its Mason device and its page reader. */
async function signedIn(ctx: HarnessContext): Promise<{
  m: WebSession['m']
  web: MasonPage
  ids: Record<string, string>
  scorer: string
  origin: string
}> {
  const world = await ctx.fixture('user-ids')
  const { m, web } = await ctx.browser(PHONE)
  const origin = ctx.stack.origin.replace(/\/+$/, '')
  await m.openLink({ link: `${origin}/sign-in` })
  await ctx.signIn('scorer')
  return {
    m,
    web,
    ids: world.ids,
    scorer: world.accounts.scorer.userId,
    origin
  }
}

export default defineHarness({
  id: 'account/user-ids/canonical-ids',
  title:
    "A migrated account's old ids lead to its canonical one: the player page, the API, the roster and stored preferences",
  kind: 'e2e',
  covers: [
    'src/app/navigation/routes.ts',
    'src/app/platform/userSetting.ts',
    'src/common/userId.ts',
    'src/server/routes/stats.ts'
  ],
  stack: 'isolated',
  fixtures: ['user-ids'],
  exclusive: false,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 4,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    'player-page-upgrade': async ctx => {
      const { m, web, ids, origin } = await signedIn(ctx)
      const player = ids.player
      const gumbo = ids.playerGumbo
      await m.openLink({
        link: `${origin}/players/${gumbo}?tab=stats&identityProof=1#stats`
      })
      await web.waitFor(
        (expected: string) => location.pathname === expected,
        { timeout: 60000 },
        `/players/${player}`
      )
      const upgraded = new URL(await web.url())
      expect(upgraded.search).equals('?tab=stats&identityProof=1')
      expect(upgraded.hash).equals('#stats')
      await m.assertVisible({ text: 'Stats', timeout: 60000 })
      await m.tapOn({ text: 'Stats', timeout: 15000 })
      const stats = await apiGet(web, `/players/${player}/stats`)
      expect(stats.status).equals(200)
      expect(stats.body.batting != null || stats.body.pitching != null).equals(
        true
      )
      await ctx.checkpoint('player-stats', {
        expect: [
          {
            text: stats.body.batting != null ? 'Batting' : 'Pitching',
            timeout: 60000
          }
        ],
        readBack: async () => {
          expect((await apiGet(web, `/players/${player}`)).status).equals(200)
          // The old numeric id is no id the API takes.
          expect((await apiGet(web, `/players/${gumbo}`)).status).equals(400)
          const roster = await apiGet(
            web,
            `/teams/${encodeURIComponent(ids.homeTeam)}/roster`
          )
          expect(roster.status).equals(200)
          expect(
            (roster.body as Array<{ userId: string; gumboId: number }>).some(
              entry =>
                entry.userId === player && entry.gumboId === Number(gumbo)
            )
          ).equals(true)
        }
      })
    },
    'scoring-preferences-move': async ctx => {
      const { m, web, ids, scorer, origin } = await signedIn(ctx)
      const legacyKey = `teamstation:scoring:${ids.scorerGumbo}:switch-hitter`
      const currentKey = `teamstation:scoring:${scorer}:switch-hitter`
      // A page of the stack's origin, so its storage is the app's.
      await m.openLink({ link: `${origin}/account` })
      await m.evalBrowserScript({
        script: `localStorage.removeItem(${JSON.stringify(currentKey)}); localStorage.setItem(${JSON.stringify(legacyKey)}, ${JSON.stringify(JSON.stringify({ help: false, shown: 3, sound: false, animations: false }))})`
      })
      await m.openLink({
        link: `${origin}/games/${encodeURIComponent(ids.inProgressGame)}/score`
      })
      await ctx.checkpoint('scoring-open', {
        expect: [{ text: 'Open scoring menu', timeout: 60000 }],
        readBack: async () => {
          await eventually(async () => {
            const stored = await web.evaluate(
              (old: string, current: string) => ({
                old: localStorage.getItem(old),
                current: localStorage.getItem(current)
              }),
              legacyKey,
              currentKey
            )
            expect(stored.old).equals(null)
            expect(stored.current).not.equals(null)
            expect(JSON.parse(stored.current!)).includes({
              help: false,
              sound: false,
              animations: false
            })
          }, 30000)
        }
      })
    },
    'walk-up-device-link-moves': async () => {
      throw new BlockedError(
        "impossible on a stack page as the old module did it: it bundled `deviceLinks.read` (src/app/walkup/resolveSong.ts) with esbuild and injected it into the page; the app reads a walk-up song's device link only where a phone plays a local song, which a browser does not"
      )
    }
  }
})

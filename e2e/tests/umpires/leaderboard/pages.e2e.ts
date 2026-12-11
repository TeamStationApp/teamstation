import { expect } from 'chai'

import { retryWhileBusy } from '../../../core/busyRetry'
import type { FixtureAccount, FixtureManifest } from '../../../core/fixtures'
import { defineHarness, type HarnessContext } from '../../../core/spec'

/**
 * The umpire leaderboard's route on the stack's API, as an administrator and
 * as an umpire reads it (the old `leaderboardPages.e2e.ts`, which curled a
 * loopback server): the default answer, a page each way, past the end, and
 * each refusal; and the line Tess's API index gives the route, read from the
 * stack's own OpenAPI document, which the index is built from
 * (`src/server/tess/prompt.ts`). The league is the `umpire-leaderboard`
 * world's: fifteen umpires, twelve of them with twelve games down to one.
 */

interface Rank {
  count: number
}
interface Board {
  scheduled: Rank[]
  completed: Rank[]
  page?: { total: number }
}

/** The stack's API as one account, signed in with its password as the app does. */
async function sessionOf(
  ctx: HarnessContext,
  account: FixtureAccount
): Promise<string> {
  const { TeamStationClient } = await import('../../../../src/common/api')
  const { passwordBytes } =
    await import('../../../../src/common/passwordProtocol')
  const { nativeArgon } = await import('../../../../src/server/auth/passwords')
  const client = new TeamStationClient({
    baseUrl: `${ctx.stack.origin.replace(/\/+$/, '')}/api/v1`,
    passwordKdf: async (password: string, parameters: any) =>
      await nativeArgon(passwordBytes(password), parameters)
  })
  const session = await retryWhileBusy(
    `signing ${account.role} in`,
    async () => await client.signInWithPassword(account.email, account.password)
  )
  return session.token
}

interface Leaderboard {
  world: FixtureManifest
  /** The route's answer to `query`, read as `role`. */
  get: (
    query: string,
    role?: string
  ) => Promise<{ status: number; board: Board }>
}

async function leaderboardOn(ctx: HarnessContext): Promise<Leaderboard> {
  const world = await ctx.fixture('umpire-leaderboard')
  const route = `${ctx.stack.origin.replace(/\/+$/, '')}/api/v1/leagues/${encodeURIComponent(world.ids.league)}/umpire-leaderboard`
  const tokens = new Map<string, string>()
  return {
    world,
    get: async (query, role = 'admin') => {
      let token = tokens.get(role)
      if (token == null) {
        token = await sessionOf(ctx, world.accounts[role])
        tokens.set(role, token)
      }
      const response = await fetch(query === '' ? route : `${route}?${query}`, {
        headers: { authorization: `Bearer ${token}` }
      })
      return {
        status: response.status,
        board: (await response.json()) as Board
      }
    }
  }
}

export default defineHarness({
  id: 'umpires/leaderboard/pages',
  title:
    "The umpire leaderboard pages its answer for a league's administrator, and refuses what it should",
  kind: 'e2e',
  covers: [
    'src/server/routes/umpires.ts',
    'src/server/umpires/assignments.ts',
    'src/server/umpires/openApi.ts',
    'src/server/tess/prompt.ts'
  ],
  stack: 'isolated',
  fixtures: ['umpire-leaderboard'],
  exclusive: false,
  surfaces: { 'web-chromium': { devices: [] } },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 2,
  guards: [],
  faults: ['wrong-data'],
  manual: false,
  scenarios: {
    'default-answer': async ctx => {
      const top = await (await leaderboardOn(ctx)).get('')
      expect(top.status).equals(200)
      expect(top.board.scheduled).length(10)
      expect(top.board.scheduled.every(p => p.count > 0)).equals(true)
      expect(top.board).not.has.property('page')
    },
    'fewest-first': async ctx => {
      const fewest = await (await leaderboardOn(ctx)).get('order=asc&limit=5')
      expect(fewest.status).equals(200)
      expect(fewest.board.scheduled).length(5)
      expect(fewest.board.scheduled[0].count).equals(0)
      expect(fewest.board.page?.total).equals(15)
    },
    'next-page': async ctx => {
      const next = await (await leaderboardOn(ctx)).get('offset=5&limit=5')
      expect(next.status).equals(200)
      expect(next.board.scheduled.map(p => p.count)).deep.equals([
        7, 6, 5, 4, 3
      ])
    },
    'past-the-end': async ctx => {
      const past = await (await leaderboardOn(ctx)).get('offset=1000')
      expect(past.status).equals(200)
      expect(past.board.scheduled).length(0)
      expect(past.board.page?.total).equals(15)
    },
    'page-too-long': async ctx => {
      const tooMany = await (await leaderboardOn(ctx)).get('limit=51')
      expect(tooMany.status).equals(400)
    },
    'umpire-may-not-page': async ctx => {
      // The umpire with the fewest games: an umpire of the league who does
      // not administer it.
      const refused = await (
        await leaderboardOn(ctx)
      ).get('limit=5', 'umpire12')
      expect(refused.status).equals(403)
    },
    'tess-index': async ctx => {
      const response = await fetch(
        `${ctx.stack.origin.replace(/\/+$/, '')}/api/v1/openapi.json`
      )
      expect(response.status).equals(200)
      const document = (await response.json()) as {
        paths: Record<
          string,
          Record<
            string,
            {
              summary?: string
              parameters?: Array<{ in: string; name: string }>
            }
          >
        >
      }
      const path = '/leagues/{leagueId}/umpire-leaderboard'
      const operation = document.paths[path]?.get
      expect(operation, `GET ${path}`).not.equals(undefined)
      // The index's line, as `src/server/tess/prompt.ts` writes it.
      const query = (operation?.parameters ?? [])
        .filter(parameter => parameter.in === 'query')
        .map(parameter => parameter.name)
      const line = `GET ${path}: ${operation?.summary ?? ''}${query.length > 0 ? `. Query: ${query.join(', ')}` : ''}`
      expect(line).includes('Query: order, limit, offset')
    }
  }
})

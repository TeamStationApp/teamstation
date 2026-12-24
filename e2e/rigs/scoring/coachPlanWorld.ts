import { expect } from 'chai'

import type { HarnessContext } from '../../core/spec'

/**
 * The `coach-plan` world: a game of two teams with a scorekeeper, coaches
 * and members, and what a scenario does to it through the API while a
 * screen is open.
 */

export type Person =
  | 'scorekeeper'
  | 'headCoach'
  | 'assistant'
  | 'awayCoach'
  | 'member'
  | 'teamAdmin'

export interface Player {
  userId: string
  gumboId: number
  name: string
  jersey: string
}

export interface Lineup {
  gameId: string
  teams: Record<'home' | 'away', string>
  players: Record<'home' | 'away', Player[]>
  accounts: Record<string, { email: string; password: string }>
}

/** The world's lineup game, its people and its players. */
export async function lineupWorld(ctx: HarnessContext): Promise<Lineup> {
  const world = await ctx.fixture('coach-plan')
  // Loaded here: a spec's import has no side effects.
  const { LINEUP_NAMES } = await import('../../../src/server/dev/lineupFixture')
  const side = (name: 'home' | 'away'): Player[] =>
    LINEUP_NAMES[name].map((player, at) => ({
      userId: world.ids[`${name}${at + 1}User`],
      gumboId: Number(world.ids[`${name}${at + 1}Gumbo`]),
      name: player,
      jersey: String(at + 1)
    }))
  return {
    gameId: world.ids.game,
    teams: { home: world.ids.homeTeam, away: world.ids.awayTeam },
    players: { home: side('home'), away: side('away') },
    accounts: world.accounts
  }
}

export function api(ctx: HarnessContext): string {
  return `${ctx.stack.origin}/api/v1`
}

/**
 * Each person's API session on each stack, signed in once: sign-ins are rate
 * limited, and every stack has the same people.
 */
const tokens = new Map<string, string>()
export async function tokenOf(
  ctx: HarnessContext,
  fixture: Lineup,
  who: Person
): Promise<string> {
  const account = fixture.accounts[who]
  const key = `${ctx.stack.origin} ${account.email}`
  let token = tokens.get(key)
  if (token == null) {
    const { signInTestAccount } =
      await import('../../../src/test/passwordFixtures')
    token = await signInTestAccount(api(ctx), account)
    tokens.set(key, token)
  }
  return token
}

/** The API as one of the world's people, to read what the server holds. */
export async function clientAs(
  ctx: HarnessContext,
  fixture: Lineup,
  who: Person
): Promise<any> {
  const { TeamStationClient } = await import('../../../src/common/api')
  // The test's own reads wait on the stack's answer: the app's 10 s deadline
  // is for a phone's screen, and past it a busy stack read as offline.
  return new TeamStationClient({
    baseUrl: api(ctx),
    token: await tokenOf(ctx, fixture, who),
    requestDeadlineMs: 2 ** 31 - 1
  })
}

/**
 * The scorekeeper's session on the game, opened once: each call scores
 * `actions`, which may be read off the game as it stands, and answers when
 * the server has them. The game opens on the teams' default lineups, as the
 * scoring screen's, and folds by its own rules.
 */
export async function scorerOf(
  ctx: HarnessContext,
  fixture: Lineup
): Promise<(actions: unknown[] | ((game: any) => unknown[])) => Promise<void>> {
  const { ScoringSession } = await import('../../../src/common/scoring/session')
  const { startingSetup, teamsOf } =
    await import('../../../src/common/scoring/startingSetup')
  const { BASEBALL_GAME_RULES } =
    await import('../../../src/common/gameRules/forGame')
  const client = await clientAs(ctx, fixture, 'scorekeeper')
  const game = await client.game(fixture.gameId)
  const [away, home, awayDefault, homeDefault] = await Promise.all([
    client.roster(game.awayTeamId),
    client.roster(game.homeTeamId),
    client.defaultLineup(game.awayTeamId),
    client.defaultLineup(game.homeTeamId)
  ])
  const session = await ScoringSession.open(
    {
      load: async (id: string) => await client.gameEvents(id),
      save: async (id: string, change: unknown) =>
        await client.saveGameEvents(id, change)
    },
    game.id,
    {
      gamePk: game.id,
      teams: teamsOf(game),
      setup: startingSetup(
        game,
        away,
        home,
        { away: awayDefault.lineup, home: homeDefault.lineup },
        false
      ),
      fenceDistanceFt: game.fenceDistanceFt,
      rules: game.rules ?? BASEBALL_GAME_RULES
    },
    { requireCurrentSetup: true }
  )
  return async actions => {
    const list =
      typeof actions === 'function' ? actions(session.state) : actions
    for (const action of list)
      expect(
        session.apply(action as never).problems,
        JSON.stringify(action)
      ).deep.equals([])
    await session.flush()
    expect(session.problem).equals(null)
  }
}

/** Scores into the game as the scorekeeper's session does, through the API. */
export async function score(
  ctx: HarnessContext,
  fixture: Lineup,
  actions: unknown[] | ((game: any) => unknown[])
): Promise<void> {
  const scoring = await scorerOf(ctx, fixture)
  await scoring(actions)
}

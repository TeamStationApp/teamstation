import { memoryStore } from '../app/scoring/scoringSource'
import { asRosterEntry, type RosterEntry } from '../common/api'
import type { GumboPlay } from '../common/gumboPlay'
import type { ScoringAction } from '../common/scoring/actions'
import { newSetup } from '../common/scoring/rules'
import { ScoringSession, type SessionContext } from '../common/scoring/session'
import { POSITIONS } from '../common/scoring/state'
import { userIdOfGumbo } from '../common/userId'

/**
 * A game for import API v1's unit tests: two invented nines, the Owls away
 * (session ids 100–108) and the Hawks at home (200–208, the pitcher 200),
 * each player a user (`userIdOfGumbo`), and a few plate appearances scored
 * through `ScoringSession` at known times, as the app scores them.
 */
export const IMPORT_GAME_ID = 'gam_import_v1'
export const IMPORT_TEAMS = {
  away: { id: 'tm_owls', name: 'Owls' },
  home: { id: 'tm_hawks', name: 'Hawks' }
}

const NAMES = [
  'Ada One',
  'Ben Two',
  'Cy Three',
  'Dee Four',
  'Eli Five',
  'Fay Six',
  'Gus Seven',
  'Hal Eight',
  'Ivy Nine'
]

/** A side's roster rows, as the game's people read them. */
export function importRoster(side: 'away' | 'home'): RosterEntry[] {
  return NAMES.map((displayName, i) =>
    asRosterEntry({
      userId: userIdOfGumbo((side === 'away' ? 100 : 200) + i),
      gumboId: (side === 'away' ? 100 : 200) + i,
      displayName,
      shortName: displayName,
      jersey: String(i + 1),
      positions: [POSITIONS[i]],
      isPlayer: true,
      role: 'player',
      section: 'player',
      staffRoles: [],
      inheritedFrom: null,
      bats: 'right',
      throws: 'right'
    })
  )
}

/** The context the game opens with: its teams and starting lineups. */
export function importContext(): SessionContext {
  return {
    gamePk: IMPORT_GAME_ID,
    teams: IMPORT_TEAMS,
    setup: newSetup(IMPORT_TEAMS, {
      away: importRoster('away'),
      home: importRoster('home')
    })
  }
}

/** The plate appearances scored: a fly out, then a single, then a walk. */
export const IMPORT_ACTIONS: ScoringAction[] = [
  { type: 'pitch', call: 'B' },
  { type: 'pitch', call: 'C' },
  {
    type: 'ballInPlay',
    contact: 'swing',
    fielder: 207,
    trajectory: 'fly_ball'
  },
  { type: 'result', eventType: 'field_out', outBy: 'catch' },
  { type: 'gameFlow', kind: 'closePlay' },
  { type: 'pitch', call: 'B' },
  { type: 'ballInPlay', contact: 'swing', fielder: 204 },
  { type: 'result', eventType: 'single' },
  { type: 'gameFlow', kind: 'closePlay' },
  { type: 'pitch', call: 'B' },
  { type: 'pitch', call: 'B' },
  { type: 'pitch', call: 'B' },
  { type: 'pitch', call: 'B' },
  { type: 'gameFlow', kind: 'closePlay' }
]

/** When action `i` was taken: a minute apart, days before any test runs. */
export function importTime(i: number): string {
  return new Date(Date.UTC(2026, 10, 5, 18, 0, 0) + i * 60_000).toISOString()
}

/**
 * The game scored live through a session on the source's clock: each action
 * taken at `importTime(i)`. Answers the session's plays as it would save
 * them, and the session, still open.
 */
export async function scoredImportGame(
  actions: readonly ScoringAction[] = IMPORT_ACTIONS
): Promise<{ plays: GumboPlay[]; session: ScoringSession }> {
  let clock = new Date(importTime(0))
  const session = await ScoringSession.open(
    memoryStore(),
    IMPORT_GAME_ID,
    importContext(),
    {
      now: () => clock,
      setTimer: () => null,
      clearTimer: () => undefined
    }
  )
  actions.forEach((action, i) => {
    clock = new Date(importTime(i))
    const problems = session.apply(action, { time: importTime(i) }).problems
    if (problems.length > 0) throw new Error(JSON.stringify(problems))
  })
  return { plays: [...session.picture().plays.values()], session }
}

import type { Migration } from '../runner'

/**
 * A team's own line in a game, and the games to count again.
 *
 * `game_team_stats` holds what a game charges a team rather than a player:
 * the runs charged to the fielding team (no pitcher's), and in `extra` the
 * automatic outs its batting side took. The stats builder writes it in the
 * same build as `game_player_stats`, and like that table it is derived.
 *
 * `game_stats_recount` lists every game locked with rules that do not fold
 * like Baseball and that has stored plays: an older builder counted those as
 * Baseball. Nothing is requested here. A deploy migrates while the old
 * server still serves, and its builder would build a request by the old
 * counting and record it as built, so only the new builder turns the list
 * into requests, and only its build of a game takes the game off the list.
 * Baseball games, every game locked by `149gameRules` among them, are not
 * listed: they count exactly as before and have no Team line.
 *
 * "Folds like Baseball" is `foldsLikeBaseball` in SQL: the stored rules, both
 * home-run limits, the run limit and the pending choices each equal
 * Baseball's. Baseball's values are written out below, as `149gameRules`
 * writes its lock, so a later preset change never changes what this did. A
 * game with extra keys in its stored rules is listed, which costs only a
 * rebuild that changes nothing.
 */
const BASEBALL_RULES = JSON.stringify({
  scheduledInnings: null,
  regulationAfter: null,
  runAhead: [],
  runAheadHomeAlwaysBats: false,
  runsPerHalfInning: null,
  forfeitScore: { winner: 9, loser: 0 },
  tiesAllowed: true,
  doubleForfeit: 'lossForBoth',
  homeRunLimit: null,
  overLimit: 'out',
  oneUp: false,
  extraInningRunner: null,
  startBalls: 0,
  startStrikes: 0,
  ballsForWalk: 4,
  strikesForOut: 3,
  twoStrikeFoul: 'stays',
  foulBuntOut: true,
  droppedThirdStrike: true,
  intentionalWalk: 'declared',
  walkIsLive: false,
  walkBatterMayTakeSecond: false,
  hitBatter: 'award',
  ownBallStrikeWithTwoStrikes: false,
  infraction: 'balk',
  illegalPitchPenalty: 'ballAndAdvance',
  wildPitchPassedBall: true,
  bunting: true,
  sacrificeSlap: false,
  stealing: true,
  pickoffs: true,
  pitchOutOfPlay: 'none',
  outReasons: [],
  fielders: 9,
  fullLineup: 9,
  shortLineup: 'batPresent',
  eraInnings: null,
  decisions: 'none',
  winStarterInnings: null,
  tiebreakerRunChargedToTeam: false,
  foulOutIsStrikeout: false,
  mba: false
})

/**
 * `up`, in order. `create table game_team_stats` takes a lock on `games`
 * and `teams` for its foreign keys until commit, which would hold up every
 * scorer's write while the list is made, so it comes last. The list's own
 * table has no foreign key and takes no lock on `games`.
 */
export const UP_151 = [
  `create table game_stats_recount (game_id text primary key)`,
  `insert into game_stats_recount (game_id)
select games.id from games
where games.locked_rules is not null
  and not (
    games.locked_rules->'rules' is not distinct from '${BASEBALL_RULES}'::jsonb
    and games.locked_rules->'homeRunLimit' is not distinct from '{"home": null, "away": null}'::jsonb
    and games.locked_rules->'runsPerHalfInning' is not distinct from 'null'::jsonb
    and games.locked_rules->'pending' is not distinct from '[]'::jsonb
  )
  and exists (select 1 from events where events."gameId" = games.id)`,
  `create table game_team_stats (
  game_id text not null references games(id) on delete cascade,
  team_id text not null references teams(id) on delete cascade,
  pitch_r integer not null default 0,
  pitch_er integer not null default 0,
  extra jsonb not null default '{}'::jsonb,
  computed_at timestamptz not null default now(),
  primary key (game_id, team_id)
)`
]

export const migration151GameTeamStats: Migration = {
  name: '151gameTeamStats',
  up: UP_151.map(statement => `${statement};`).join('\n\n'),
  // A rebuild already asked for is not withdrawn: it gives the same rows.
  down: `
drop table if exists game_team_stats;
drop table if exists game_stats_recount;
`
}

import type { Migration } from '../runner'

/**
 * Game Rules, stored sparsely at each level: a league, a season, a division,
 * a team and a game each keep `{preset?, overrides?, choices?}` in
 * `game_rules` (null for nothing set), and a season keeps the rules for games
 * between two of its divisions in `division_pairs`.
 *
 * A game locks the rules it is played under when it first stores anything
 * scored: `locked_rules` is the `GameRulesForGame` it folds with from then
 * on, `locked_at` when, and the four snapshot columns name each side's
 * division and class at that moment. The snapshot ids are history, not
 * references, so they carry no foreign key.
 *
 * Every game that already holds stored scoring is locked here with the
 * Baseball rules it was scored under, written out below rather than read
 * from the presets, so a later preset change never rewrites these games and
 * a league that later sets other rules leaves them Baseball. Its snapshot
 * columns stay null. An unscored game stays unlocked and locks at its first
 * pitch.
 */
const BASEBALL_LOCK = JSON.stringify({
  presetId: 'baseball',
  rules: {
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
  },
  homeRunLimit: { home: null, away: null },
  runsPerHalfInning: null,
  exhibition: false,
  pending: [],
  choices: {},
  divisions: { home: null, away: null }
})

export const migration136GameRules: Migration = {
  name: '136gameRules',
  up: `
alter table leagues add column game_rules jsonb;
alter table seasons add column game_rules jsonb;
alter table seasons add column division_pairs jsonb;
alter table divisions add column game_rules jsonb;
alter table teams add column game_rules jsonb;
alter table games add column game_rules jsonb;

alter table games add column locked_rules jsonb;
alter table games add column locked_at timestamptz;
alter table games add column home_division_id text;
alter table games add column away_division_id text;
alter table games add column home_division_class text;
alter table games add column away_division_class text;
create index games_home_division_id_idx on games (home_division_id);
create index games_away_division_id_idx on games (away_division_id);

update games set locked_rules = '${BASEBALL_LOCK}'::jsonb, locked_at = now()
where locked_rules is null
  and (exists (select 1 from events where events."gameId" = games.id)
    or games."currentPlay" is not null);
`,
  down: `
drop index if exists games_away_division_id_idx;
drop index if exists games_home_division_id_idx;
alter table games drop column if exists away_division_class;
alter table games drop column if exists home_division_class;
alter table games drop column if exists away_division_id;
alter table games drop column if exists home_division_id;
alter table games drop column if exists locked_at;
alter table games drop column if exists locked_rules;
alter table games drop column if exists game_rules;
alter table teams drop column if exists game_rules;
alter table divisions drop column if exists game_rules;
alter table seasons drop column if exists division_pairs;
alter table seasons drop column if exists game_rules;
alter table leagues drop column if exists game_rules;
`
}

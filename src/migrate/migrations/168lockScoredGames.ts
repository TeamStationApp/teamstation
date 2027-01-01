import type { Migration } from '../runner'

/**
 * Every game that already holds stored scoring is locked with the Baseball
 * rules it was scored under, so a league that later sets other rules leaves
 * it Baseball. The rules are written out here rather than read from the
 * code, so a later change of it never changes what this did. An unscored
 * game stays unlocked and locks at its first pitch.
 */
const BASEBALL_LOCK = JSON.stringify({
  rules: { set: 'baseball' },
  homeRunLimit: { home: null, away: null },
  pending: [],
  answer: null
})

export const migration168LockScoredGames: Migration = {
  name: '168lockScoredGames',
  up: `
update games set locked_rules = '${BASEBALL_LOCK}'::jsonb, locked_at = now()
where locked_rules is null
  and (exists (select 1 from events where events."gameId" = games.id)
    or games."currentPlay" is not null);
`,
  down: `
update games set locked_rules = null, locked_at = null
where locked_rules is not null;
`
}

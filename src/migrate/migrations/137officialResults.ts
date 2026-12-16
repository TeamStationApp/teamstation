import type { Migration } from '../runner'

/**
 * A game's official result: a forfeit (one team) or a double forfeit (both),
 * with the official scores it counts for, beside the played scores, which
 * stay as they were scored.
 *
 * Only a final game holds one (`games_official_result_final`), and its shape
 * is checked whole: a CHECK passes when its expression is null, so the shape
 * is coalesced to false. The trigger keeps a result on a final game's sides,
 * whoever writes the row: a game that leaves final (a withdrawal, a Game
 * Settings cancellation, a reset) drops its result, and a team that takes
 * the forfeiting side's place (a schedule's placeholder given its real
 * opponent) takes the forfeit. A game that leaves final storing nothing
 * scored also drops the rules lock its forfeit took. It fires only on a row
 * that holds a result, so every other write is untouched.
 *
 * `status_before_forfeit` is the status the game's plays give it under its
 * result, which `DELETE /forfeit` restores: the game's status when the
 * forfeit was entered, moved by every post made to the game since. It is
 * server-internal, held only beside a result, and dropped with it.
 */
export const migration137OfficialResults: Migration = {
  name: '137officialResults',
  up: `
alter table games
  add column official_result text null,
  add column forfeiting_team_id text null references teams(id) on delete restrict,
  add column official_home_score integer null,
  add column official_away_score integer null,
  add column status_before_forfeit text null;
alter table games add constraint games_official_result_kind
  check (official_result is null or official_result in ('forfeit', 'doubleForfeit'));
alter table games add constraint games_official_result_shape check (coalesce(
  (official_result is null and forfeiting_team_id is null
    and official_home_score is null and official_away_score is null)
  or (official_result = 'forfeit' and forfeiting_team_id is not null
    and official_home_score is not null and official_away_score is not null
    and official_home_score >= 0 and official_away_score >= 0)
  or (official_result = 'doubleForfeit' and forfeiting_team_id is null
    and official_home_score is not null and official_away_score is not null
    and official_home_score = 0 and official_away_score = 0),
  false));
alter table games add constraint games_status_before_forfeit
  check (status_before_forfeit is null or (official_result is not null
    and status_before_forfeit in ('scheduled', 'inProgress', 'final')));
alter table games add constraint games_official_result_final
  check (official_result is null or status = 'final');
alter table games add constraint games_forfeit_opponent
  check (forfeiting_team_id is null or forfeiting_team_id in (home_team_id, away_team_id));

create function games_official_result_follows() returns trigger language plpgsql as $$
begin
  if new.status <> 'final' then
    new.official_result := null;
    new.forfeiting_team_id := null;
    new.official_home_score := null;
    new.official_away_score := null;
    new.status_before_forfeit := null;
    -- The forfeit's rules lock goes with it from a game that stores nothing
    -- scored (\`storesScoring\`), as \`DELETE /forfeit\` releases it.
    if not exists (select 1 from events where events."gameId" = new.id)
      and (new."currentPlay" is null or (
        jsonb_typeof(new."currentPlay"->'teamStation') = 'object'
        and coalesce(jsonb_array_length(case
          when jsonb_typeof(new."currentPlay"->'playEvents') = 'array'
          then new."currentPlay"->'playEvents' end), 0) = 0
        and not new."currentPlay" @? '$.teamStation.actions[*] ? (@.type != "lineup")'))
    then
      new.locked_rules := null;
      new.locked_at := null;
      new.home_division_id := null;
      new.away_division_id := null;
      new.home_division_class := null;
      new.away_division_class := null;
    end if;
  elsif new.forfeiting_team_id is not distinct from old.forfeiting_team_id
    and new.forfeiting_team_id not in (new.home_team_id, new.away_team_id) then
    new.forfeiting_team_id := case
      when old.forfeiting_team_id = old.home_team_id then new.home_team_id
      else new.away_team_id end;
  end if;
  return new;
end $$;
create trigger games_official_result_follows before update on games
  for each row when (old.official_result is not null)
  execute function games_official_result_follows();
`,
  down: `
drop trigger if exists games_official_result_follows on games;
drop function if exists games_official_result_follows();
alter table games drop constraint if exists games_forfeit_opponent;
alter table games drop constraint if exists games_official_result_final;
alter table games drop constraint if exists games_status_before_forfeit;
alter table games drop constraint if exists games_official_result_shape;
alter table games drop constraint if exists games_official_result_kind;
alter table games drop column if exists status_before_forfeit;
alter table games drop column if exists official_away_score;
alter table games drop column if exists official_home_score;
alter table games drop column if exists forfeiting_team_id;
alter table games drop column if exists official_result;
`
}

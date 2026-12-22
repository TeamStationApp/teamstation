import type { Migration } from '../runner'

/**
 * A game's side may be open: a null `home_team_id` or `away_team_id` is a
 * team not known yet, named TBD in every answer (`common/openSides.ts`). The
 * foreign keys and the `games_home_team` and `games_away_team` indexes stay.
 *
 * The `offlineSet` notice of `games_user_notices` (migration 130) names only
 * the named teams. The other database code that reads a game's teams needs no
 * change: the scoring and statistics trigger functions (031, 037, 091) run on
 * `events` rows, which a game has only after its open sides are filled;
 * `games_withdrawn_by_team_check` (050) passes for a null side;
 * `games_live_changes` (111) compares rows with `is distinct from`; and
 * `game_play_archives` (084) and `schedule_preview_games` (080) are written
 * only for games whose sides are named.
 *
 * The team the first scoring write gives an open side is stored with
 * `created_from` `'openSide'`. While it is `external` and named TBD it is a
 * TBD placeholder (`server/games/namedSides.ts`), and two functions treat it
 * apart:
 * - `creation_check_parents` (050) compares leagues for full teams only, so a
 *   placeholder under a division of a league names no league of its own. Both
 *   its checks read only the teams the change concerns: a parent row's, a
 *   changed team, or those under a changed division.
 * - `team_links_user_notices` (130) names the scorekeepers of the division and
 *   its league when a TBD placeholder is put under it, whose roles alone the
 *   row carries down, in place of asking every phone to read its roles again.
 *
 * `teams.open_side_game_id` is the game whose open side the team was made for:
 * that game's teams are settled, and the team goes with that game alone to
 * another division (`server/games/openSides.ts`). It stays whatever the team is
 * named, plays or is merged into since, and is null once the game is deleted.
 *
 * Going down refuses while any game has an open side. The placeholders become
 * ordinary ones, of their division's league.
 */
export const migration160OpenGameSides: Migration = {
  name: '160openGameSides',
  up: `
alter table games alter column home_team_id drop not null;
alter table games alter column away_team_id drop not null;

create or replace function games_user_notices() returns trigger
language plpgsql as $$
declare
  teams text[] := array[]::text[];
begin
  if tg_op <> 'INSERT' then
    teams := teams || array[old.home_team_id::text, old.away_team_id::text];
  end if;
  if tg_op <> 'DELETE' then
    teams := teams || array[new.home_team_id::text, new.away_team_id::text];
  end if;
  perform pg_notify('user_notices', json_build_object(
    't', 'offlineSet', 'g', coalesce(
      (select array_agg(distinct one) from unnest(array_remove(teams, null)) one),
      array[]::text[])
  )::text);
  return null;
end
$$;

alter table teams drop constraint teams_created_from_check;
alter table teams add constraint teams_created_from_check
  check (created_from in ('import', 'peertube', 'manual', 'videoTitle', 'api', 'openSide'));
alter table teams add column open_side_game_id text
  references games (id) on delete set null;
create index teams_open_side_game on teams (open_side_game_id)
  where open_side_game_id is not null;

create or replace function creation_check_parents() returns trigger language plpgsql as $$
declare
  changed text[] := array[]::text[];
begin
  if tg_table_name = 'teams' then
    changed := array[new.id::text];
  elsif tg_table_name = 'divisions' then
    changed := array(select team_id from division_team_parents where division_id = new.id);
  else
    if tg_op <> 'INSERT' then
      changed := array_append(changed, old.team_id::text);
    end if;
    if tg_op <> 'DELETE' then
      changed := array_append(changed, new.team_id::text);
    end if;
  end if;
  if exists (
    select 1 from division_team_parents p
    join teams t on t.id = p.team_id join divisions s on s.id = p.division_id
    where p.team_id = any(changed) and t.kind = 'full'
      and t.league_id is distinct from s.league_id
  ) then
    raise exception 'Parent divisions and team must share their league'
      using errcode = '23514';
  end if;
  if exists (
    select p.team_id from division_team_parents p join divisions s on s.id = p.division_id
    where p.team_id = any(changed)
    group by p.team_id having count(*) > 1 and bool_or(s.league_id is null)
  ) then
    raise exception 'Multiple parent divisions require one non-null league'
      using errcode = '23514';
  end if;
  return null;
end $$;

create or replace function team_links_user_notices() returns trigger
language plpgsql as $$
declare
  team text;
begin
  if tg_op = 'DELETE' then
    team := old.team_id;
  else
    team := new.team_id;
  end if;
  if tg_table_name = 'division_team_parents' and tg_op = 'INSERT' and exists (
    select 1 from teams
    where id = team and kind = 'external' and created_from = 'openSide'
      and name = 'TBD'
  ) then
    perform notify_users('offlineSet', array(
      select distinct r.user_id::text from scope_roles r
      where r.role = 'scorekeeper' and (
        (r.scope_type = 'division' and r.scope_id = new.division_id)
        or (r.scope_type = 'league' and r.scope_id = (
          select league_id from divisions where id = new.division_id))
      )
      order by 1
    ));
    return null;
  end if;
  perform pg_notify('user_notices', json_build_object(
    't', 'offlineSet', 'g', array[team], 'l', true
  )::text);
  return null;
end
$$;
`,
  down: `
do $$
begin
  if exists (
    select 1 from games where home_team_id is null or away_team_id is null
  ) then
    raise exception 'Games with an open side remain';
  end if;
end
$$;

alter table games alter column home_team_id set not null;
alter table games alter column away_team_id set not null;

create or replace function games_user_notices() returns trigger
language plpgsql as $$
declare
  teams text[] := array[]::text[];
begin
  if tg_op <> 'INSERT' then
    teams := teams || array[old.home_team_id::text, old.away_team_id::text];
  end if;
  if tg_op <> 'DELETE' then
    teams := teams || array[new.home_team_id::text, new.away_team_id::text];
  end if;
  perform pg_notify('user_notices', json_build_object(
    't', 'offlineSet', 'g', (select array_agg(distinct one) from unnest(teams) one)
  )::text);
  return null;
end
$$;

update teams t set league_id = s.league_id
from division_team_parents p join divisions s on s.id = p.division_id
where p.team_id = t.id and t.created_from = 'openSide' and t.kind = 'external';
update teams set created_from = 'manual' where created_from = 'openSide';
-- The league check waits for the commit, and no table with a check waiting
-- can be altered: run it now, which passes, as the leagues agree.
set constraints all immediate;

alter table teams drop column open_side_game_id;
alter table teams drop constraint teams_created_from_check;
alter table teams add constraint teams_created_from_check
  check (created_from in ('import', 'peertube', 'manual', 'videoTitle', 'api'));

create or replace function creation_check_parents() returns trigger language plpgsql as $$
begin
  if exists (
    select 1 from division_team_parents p
    join teams t on t.id = p.team_id join divisions s on s.id = p.division_id
    where t.league_id is distinct from s.league_id
  ) then
    raise exception 'Parent divisions and team must share their league'
      using errcode = '23514';
  end if;
  if exists (
    select p.team_id from division_team_parents p join divisions s on s.id = p.division_id
    group by p.team_id having count(*) > 1 and bool_or(s.league_id is null)
  ) then
    raise exception 'Multiple parent divisions require one non-null league'
      using errcode = '23514';
  end if;
  return null;
end $$;

create or replace function team_links_user_notices() returns trigger
language plpgsql as $$
declare
  team text;
begin
  if tg_op = 'DELETE' then
    team := old.team_id;
  else
    team := new.team_id;
  end if;
  perform pg_notify('user_notices', json_build_object(
    't', 'offlineSet', 'g', array[team], 'l', true
  )::text);
  return null;
end
$$;
`
}

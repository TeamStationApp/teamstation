import type { Migration } from '../runner'

/**
 * A season (`szn_`) belongs to a league and groups the league's divisions:
 * every league division has exactly one, a league-less one none. The season
 * holds the dates. A division's own `starts_on`, `ends_on`, `timezone` and
 * `year` stay the dates that apply to it: its season's, copied by the triggers
 * here, while `dates_overridden` is false; its own while true, which writing
 * other dates on it sets. So every reader of a division's dates reads the
 * right ones unchanged.
 *
 * `up` wraps each league division in a season of its own, with its name,
 * league, dates and timezone. A team is active in at most one division per
 * season, which the constraint triggers check after every statement that could
 * break it: `TS001`, with the other division's name as its detail. A season
 * that is not its division's league's is `TS002`. Both are `not deferrable`,
 * so a route catches them inside its transaction.
 *
 * `down` takes the season ids out of stored parent requests before 134's
 * `down` can rename `divisionId` back over them, and keeps every division's
 * effective dates as its own. SQL only, so `withSeasonNames` can replay it.
 */
export const migration135ThinSeasons: Migration = {
  name: '135thinSeasons',
  up: `
create table seasons (
  id text primary key,
  league_id text not null references leagues (id) on delete cascade,
  name text not null,
  starts_on date not null,
  ends_on date not null,
  timezone text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index seasons_league on seasons (league_id, ends_on desc);

alter table divisions add column season_id text;
alter table divisions add column dates_overridden boolean not null default false;

-- Every league division gets a season of its own, named and dated as it is.
update divisions set season_id = ts_make_id('szn') where league_id is not null;
insert into seasons (id, league_id, name, starts_on, ends_on, timezone, created_at)
select season_id, league_id, name, starts_on, ends_on, timezone, created_at
from divisions where season_id is not null;

-- No action, so it is checked at the end of the statement: deleting a league
-- cascades to its divisions and its seasons in one.
alter table divisions add constraint divisions_season_id_fkey
  foreign key (season_id) references seasons (id);
create index divisions_season on divisions (season_id);

-- A league division written with no season gets one of its own, as up gave
-- the existing ones; leaving its league clears its season and its override.
-- An update that leaves league_id alone is never touched, so a season of
-- another league, or none, reaches divisions_season_league. An insert of a
-- division that is already there makes none: a before trigger runs ahead of
-- on conflict, so an upsert's season would stay behind, empty.
create function divisions_default_season() returns trigger
language plpgsql as $fn$
begin
  if tg_op = 'INSERT' then
    if new.league_id is null or new.season_id is not null then
      return new;
    end if;
    if exists (select 1 from divisions where id = new.id) then
      return new;
    end if;
  else
    if new.league_id is not distinct from old.league_id then
      return new;
    end if;
    if new.league_id is null then
      new.season_id := null;
      new.dates_overridden := false;
      return new;
    end if;
    -- A season of the new league that the same statement set stays.
    if new.season_id is distinct from old.season_id and exists (
      select 1 from seasons
      where id = new.season_id and league_id = new.league_id
    ) then
      return new;
    end if;
  end if;
  new.season_id := ts_make_id('szn');
  insert into seasons (id, league_id, name, starts_on, ends_on, timezone)
  values (
    new.season_id, new.league_id, new.name, new.starts_on, new.ends_on,
    new.timezone
  );
  return new;
end $fn$;
create trigger divisions_default_season
before insert or update of league_id on divisions
for each row execute function divisions_default_season();

-- Runs after divisions_default_season, by name, so a new season's dates land.
-- A division that takes its season's dates is given them when written, when
-- it joins a season and when its override is dropped. Its dates written
-- otherwise, in a season it stays in, are its own from then on: the override
-- is set, as the route sets it, so a division's dates differ from its
-- season's only while it says so, and the next edit of the season's dates
-- leaves them.
create function divisions_season_dates() returns trigger
language plpgsql as $fn$
declare
  season seasons%rowtype;
begin
  if new.season_id is null or new.dates_overridden then
    return new;
  end if;
  select * into season from seasons where id = new.season_id;
  if not found then
    return new;
  end if;
  if tg_op = 'UPDATE'
    and new.season_id is not distinct from old.season_id
    and not old.dates_overridden
    and (new.starts_on, new.ends_on, new.timezone)
      is distinct from (old.starts_on, old.ends_on, old.timezone)
    and (new.starts_on, new.ends_on, new.timezone)
      is distinct from (season.starts_on, season.ends_on, season.timezone)
  then
    new.dates_overridden := true;
    return new;
  end if;
  new.starts_on := season.starts_on;
  new.ends_on := season.ends_on;
  new.timezone := season.timezone;
  new.year := extract(year from season.starts_on)::integer;
  return new;
end $fn$;
create trigger divisions_season_dates
before insert or update of season_id, dates_overridden, starts_on, ends_on,
  timezone on divisions
for each row execute function divisions_season_dates();

create function seasons_dates_to_divisions() returns trigger
language plpgsql as $fn$
begin
  update divisions set
    starts_on = new.starts_on,
    ends_on = new.ends_on,
    timezone = new.timezone,
    year = extract(year from new.starts_on)::integer
  where season_id = new.id and not dates_overridden;
  return null;
end $fn$;
create trigger seasons_dates_to_divisions
after update of starts_on, ends_on, timezone on seasons
for each row
when (
  old.starts_on is distinct from new.starts_on or
  old.ends_on is distinct from new.ends_on or
  old.timezone is distinct from new.timezone
)
execute function seasons_dates_to_divisions();

create function divisions_season_league() returns trigger
language plpgsql as $fn$
begin
  if (new.season_id is null) <> (new.league_id is null) or (
    new.season_id is not null and not exists (
      select 1 from seasons
      where id = new.season_id and league_id = new.league_id
    )
  ) then
    raise exception 'That season belongs to another league'
      using errcode = 'TS002';
  end if;
  return null;
end $fn$;
create constraint trigger divisions_season_league
after insert or update on divisions
not deferrable
for each row execute function divisions_season_league();

-- One active division per team per season. The lock makes two joins of one
-- team wait for each other, so the second sees the first.
create function division_teams_one_per_season() returns trigger
language plpgsql as $fn$
declare
  season text;
  other text;
begin
  if not new.active then
    return null;
  end if;
  select season_id into season from divisions where id = new.division_id;
  if season is null then
    return null;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('season-team:' || new.team_id, 0));
  select d.name into other
  from division_teams t
  join divisions d on d.id = t.division_id
  where t.team_id = new.team_id and t.active
    and t.division_id <> new.division_id and d.season_id = season
  order by d.name, d.id
  limit 1;
  if found then
    raise exception 'This team already plays in % this season', other
      using errcode = 'TS001', detail = other;
  end if;
  return null;
end $fn$;
create constraint trigger division_teams_one_per_season
after insert or update on division_teams
not deferrable
for each row execute function division_teams_one_per_season();

-- A division moved into a season brings its active teams with it.
create function divisions_one_per_season_on_move() returns trigger
language plpgsql as $fn$
declare
  team text;
  other text;
begin
  if new.season_id is null then
    return null;
  end if;
  for team in
    select team_id from division_teams
    where division_id = new.id and active
    order by team_id
  loop
    perform pg_advisory_xact_lock(hashtextextended('season-team:' || team, 0));
  end loop;
  select d.name into other
  from division_teams mine
  join division_teams t
    on t.team_id = mine.team_id and t.active and t.division_id <> new.id
  join divisions d on d.id = t.division_id
  where mine.division_id = new.id and mine.active
    and d.season_id = new.season_id
  order by d.name, d.id
  limit 1;
  if found then
    raise exception 'This team already plays in % this season', other
      using errcode = 'TS001', detail = other;
  end if;
  return null;
end $fn$;
create constraint trigger divisions_one_per_season_on_move
after update of season_id on divisions
not deferrable
for each row execute function divisions_one_per_season_on_move();
`,
  down: `
-- One transaction writes many rows: the bell hears about them once, never.
select set_config('teamstation.badge_notices_held', 'on', true);

drop trigger divisions_one_per_season_on_move on divisions;
drop trigger division_teams_one_per_season on division_teams;
drop trigger divisions_season_league on divisions;
drop trigger seasons_dates_to_divisions on seasons;
drop trigger divisions_season_dates on divisions;
drop trigger divisions_default_season on divisions;
drop function divisions_one_per_season_on_move();
drop function division_teams_one_per_season();
drop function divisions_season_league();
drop function seasons_dates_to_divisions();
drop function divisions_season_dates();
drop function divisions_default_season();

-- Before 134's down renames "divisionId" back to "seasonId": a parent
-- request's attach names its season under that key, and its expected state
-- under season: keys.
update group_requests set terms = jsonb_set(terms, '{preview,actions}', (
  select jsonb_agg(entry.item - 'seasonId' order by entry.n)
  from jsonb_array_elements(terms #> '{preview,actions}')
    with ordinality as entry (item, n)
))
where kind = 'parent'
  and jsonb_typeof(terms #> '{preview,actions}') = 'array'
  and jsonb_path_exists(terms, '$.preview.actions[*].seasonId');
update group_requests set terms = jsonb_set(terms, '{preview,expected}', (
  select coalesce(jsonb_object_agg(key, value), '{}'::jsonb)
  from jsonb_each(terms #> '{preview,expected}')
  where key not like 'season:%'
))
where kind = 'parent'
  and jsonb_typeof(terms #> '{preview,expected}') = 'object'
  and exists (
    select 1 from jsonb_object_keys(terms #> '{preview,expected}') as key
    where key like 'season:%'
  );

-- The divisions' effective dates are already their own columns.
drop index divisions_season;
alter table divisions drop constraint divisions_season_id_fkey;
alter table divisions drop column season_id;
alter table divisions drop column dates_overridden;
drop table seasons;
`
}

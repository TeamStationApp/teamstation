import type { Migration } from '../runner'

/** A new season's id, made from what it is made for: the same text each time. */
const seasonIdOf = (what: string): string =>
  `'szn_' || substr(md5('159 ' || ${what}), 1, 16)`

/**
 * The order of a league's divisions (`orderDivisions`): those with a position
 * first, then the newest, then by name.
 */
const LEAGUE_ORDER =
  'p.position nulls last, v.starts_on desc nulls last, v.name, v.id'

/**
 * A draft and an assessment belong to a season (`szn_`). A draft leaves its
 * division, whose season it takes; an assessment takes the season of the
 * earliest draft that imported from it, or else its league's season on the
 * day it was made. Where there is none, a season is made, so nothing is left
 * without one.
 *
 * Everybody in an assessment or a draft is added to its season
 * (`season_players`). A pick that stands claims its player for the season
 * (`draft_picks.season_id`), and the unique index holds one claim a player.
 * Where two drafts of a season hold one person's picks already, whichever of
 * their accounts, both picks stay and the earlier alone claims.
 */
export const migration159SeasonDraftsAssessments: Migration = {
  name: '159seasonDraftsAssessments',
  up: `
-- One transaction writes many rows: the bell hears about them once, never.
select set_config('teamstation.badge_notices_held', 'on', true);

alter table league_drafts add column season_id text references seasons(id);
alter table league_assessments add column season_id text references seasons(id);

-- A draft of a division in no season: the division gets one, of its dates,
-- which its other drafts share.
insert into seasons (id, league_id, name, starts_on, ends_on, timezone)
  select ${seasonIdOf('v.id')}, v.league_id,
    coalesce(nullif(trim(v.term), ''), v.name) || ' ' || v.year,
    v.starts_on, v.ends_on, v.timezone
  from divisions v
  where v.season_id is null and exists (
    select 1 from league_drafts d
    where d.division_id = v.id and d.league_id = v.league_id
  );
update divisions v set season_id = ${seasonIdOf('v.id')}
  where v.season_id is null and exists (
    select 1 from league_drafts d
    where d.division_id = v.id and d.league_id = v.league_id
  );
update league_drafts d set season_id = v.season_id
  from divisions v
  where v.id = d.division_id and v.league_id = d.league_id;

-- A draft whose division has left its league: a season of the draft's league
-- with that division's name and dates. The division stays where it is.
insert into seasons (id, league_id, name, starts_on, ends_on, timezone)
  select distinct ${seasonIdOf("v.id || ' ' || d.league_id")}, d.league_id,
    coalesce(nullif(trim(v.term), ''), v.name) || ' ' || v.year,
    v.starts_on, v.ends_on, v.timezone
  from league_drafts d
  join divisions v on v.id = d.division_id
  where d.season_id is null;
update league_drafts d
  set season_id = ${seasonIdOf("d.division_id || ' ' || d.league_id")}
  where d.season_id is null;

-- An assessment: the season of the earliest draft that imported from it, else
-- its league's season on the day it was made, else the next to start, else
-- the last to end.
update league_assessments a set season_id = coalesce(
  (select d.season_id from draft_player_sources s
    join league_drafts d on d.id = s.draft_id and d.league_id = a.league_id
    where s.assessment_id = a.id
    order by d.created_at, d.id limit 1),
  (select s.id from seasons s
    where s.league_id = a.league_id
      and (a.created_at at time zone s.timezone)::date
        between s.starts_on and s.ends_on
    order by s.starts_on desc, s.id limit 1),
  (select s.id from seasons s
    where s.league_id = a.league_id
      and s.starts_on > (a.created_at at time zone s.timezone)::date
    order by s.starts_on, s.id limit 1),
  (select s.id from seasons s
    where s.league_id = a.league_id
    order by s.ends_on desc, s.id limit 1)
);

-- One in a league with no season at all: a season of the year it was made in.
create temp table assessment_years as
  select a.id, a.league_id, zone.name as timezone,
    extract(year from a.created_at at time zone zone.name)::integer as year
  from league_assessments a
  cross join lateral (
    select coalesce((
      select v.timezone from divisions v where v.league_id = a.league_id
      order by v.starts_on desc nulls last, v.id limit 1
    ), 'UTC') as name
  ) zone
  where a.season_id is null;
insert into seasons (id, league_id, name, starts_on, ends_on, timezone)
  select distinct ${seasonIdOf("league_id || ' ' || year")}, league_id,
    year || ' Season', make_date(year, 1, 1), make_date(year, 12, 31), timezone
  from assessment_years;
update league_assessments a
  set season_id = ${seasonIdOf("y.league_id || ' ' || y.year")}
  from assessment_years y where y.id = a.id;
drop table assessment_years;

insert into season_players (season_id, user_id)
  select a.season_id, p.user_id from assessment_players p
    join league_assessments a on a.id = p.assessment_id
  union
  select d.season_id, p.user_id from draft_players p
    join league_drafts d on d.id = p.draft_id
  on conflict do nothing;

alter table draft_picks add column season_id text;
with recursive standing as (
  select k.draft_id, k.id, k.created_at, d.season_id, k.player_id
  from draft_picks k join league_drafts d on d.id = k.draft_id
  where k.undone_at is null
),
risen(player_id, id) as (
  select distinct player_id, player_id from standing
  union
  select r.player_id, u.merged_into from risen r join users u on u.id = r.id
    where u.merged_into is not null
),
claims as (
  select s.draft_id, s.id, s.season_id, row_number() over (
    partition by s.season_id, r.id order by s.created_at, s.draft_id, s.id
  ) as place
  from standing s
  join risen r on r.player_id = s.player_id
  join users u on u.id = r.id and u.merged_into is null
)
update draft_picks k set season_id = c.season_id
  from claims c
  where c.place = 1 and k.draft_id = c.draft_id and k.id = c.id;
create unique index draft_pick_season on draft_picks (season_id, player_id)
  where undone_at is null and season_id is not null;

alter table league_drafts alter column season_id set not null;
alter table league_assessments alter column season_id set not null;
create index league_drafts_season on league_drafts (season_id, created_at desc, id);
create index league_assessments_season on league_assessments (season_id, created_at desc, id);
alter table league_drafts drop column division_id;
`,
  down: `
select set_config('teamstation.badge_notices_held', 'on', true);

alter table league_drafts add column division_id text references divisions(id);
update league_drafts d set division_id = coalesce(
  (select v.id from divisions v
    left join division_umpire_priorities p on p.division_id = v.id
    where v.season_id = d.season_id
    order by ${LEAGUE_ORDER} limit 1),
  (select v.id from divisions v
    left join division_umpire_priorities p on p.division_id = v.id
    where v.league_id = d.league_id
    order by ${LEAGUE_ORDER} limit 1)
);
-- A draft of a league with no division has none to name.
delete from draft_announcements where draft_id in
  (select id from league_drafts where division_id is null);
delete from draft_placements where draft_id in
  (select id from league_drafts where division_id is null);
delete from draft_picks where draft_id in
  (select id from league_drafts where division_id is null);
delete from league_drafts where division_id is null;
alter table league_drafts alter column division_id set not null;

drop index draft_pick_season;
alter table draft_picks drop column season_id;
alter table league_drafts drop column season_id;
alter table league_assessments drop column season_id;
`
}

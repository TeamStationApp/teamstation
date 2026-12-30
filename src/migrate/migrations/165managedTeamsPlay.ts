import type { Migration } from '../runner'

const KEPT = 'Rosters, games and results are preserved.'
/** What a request's review said of play before a managed team always played. */
const BEFORE =
  'Competition memberships, rosters, games and results are preserved.'
const PERMISSIONS_ONLY = 'Only management permissions change.'
const LEAGUE_CHANGE =
  'Changing a division’s league clears its umpire requirements, assignments, credits and custom umpire notes.'
const JOINS = `The team also plays in the division. ${KEPT}`
const MOVES = `The team stops playing in the division it leaves and plays in the one it joins. ${KEPT}`

/**
 * Makes every team a division manages play in it, as `addManagement` does for
 * each one managed from now on. An ended participation becomes active again;
 * a team that plays there already keeps its row untouched.
 *
 * A team plays in one division of a season (`division_teams_one_per_season`),
 * so one that plays in, or is managed by, another division of that season is
 * skipped: the notice names it and the division by their ids, and the node's
 * ownership report lists it until an administrator settles it. Merged and
 * placeholder teams are left as they are.
 *
 * A pending request that gives a team a division for its parent now also
 * makes it play there when it is accepted, so its stored review says so. One
 * that ends a participation also names it in what the acceptance is checked
 * against (`stopsPlaying`), the rest of which stays as it was sent.
 *
 * Taking a parent away no longer checks every parent link of the node. The two
 * rules of `creation_check_parents` are about the links there are, so a link
 * taken away can break neither. Adding or changing one, or changing the league
 * of a team or a division, is still checked.
 *
 * Nothing marks the rows it wrote, so going down leaves them.
 */
export const migration165ManagedTeamsPlay: Migration = {
  name: '165managedTeamsPlay',
  up: `
-- First, so this waits for the writers of the links before it holds a row
-- that one of them could wait for.
drop trigger creation_parents_consistent on division_team_parents;
create constraint trigger creation_parents_consistent
  after insert or update on division_team_parents
  deferrable initially deferred for each row execute function creation_check_parents();

-- One transaction writes many rows: the bell hears about none of them.
select set_config('teamstation.badge_notices_held', 'on', true);

do $$
declare
  written int;
  skipped int;
  skipped_ids text;
begin
  insert into division_teams (division_id, team_id, active)
    select p.division_id, p.team_id, true
    from division_team_parents p
    join teams t on t.id = p.team_id
      and t.kind = 'full' and t.merged_into is null
    join divisions d on d.id = p.division_id
    where not exists (
        select 1 from division_teams mine
        where mine.division_id = p.division_id
          and mine.team_id = p.team_id and mine.active
      )
      and not exists (
        select 1 from division_teams other
        join divisions o on o.id = other.division_id
        where other.team_id = p.team_id and other.active
          and o.id <> d.id and o.season_id = d.season_id
      )
      and not exists (
        select 1 from division_team_parents other
        join divisions o on o.id = other.division_id
        where other.team_id = p.team_id
          and o.id <> d.id and o.season_id = d.season_id
      )
    order by p.team_id, p.division_id
    on conflict (division_id, team_id) do update set active = true
      where not division_teams.active;
  get diagnostics written = row_count;

  select count(*), string_agg(
      p.team_id || ' in ' || p.division_id, ', '
      order by p.team_id, p.division_id
    )
    into skipped, skipped_ids
    from division_team_parents p
    join teams t on t.id = p.team_id
      and t.kind = 'full' and t.merged_into is null
    where not exists (
      select 1 from division_teams mine
      where mine.division_id = p.division_id
        and mine.team_id = p.team_id and mine.active
    );

  raise notice '165managedTeamsPlay: % participations added for managed teams; % skipped%',
    written, skipped,
    coalesce(
      ', each with another division of that season: ' || skipped_ids, ''
    );
end $$;

with pending as (
  select id, terms #> '{preview,actions}' as actions,
    terms #> '{preview,effects}' as effects
  from group_requests
  where kind = 'parent' and status = 'pending'
    and terms #> '{preview,explanation}' ?| array[
      '${PERMISSIONS_ONLY} ${BEFORE}', '${LEAGUE_CHANGE} ${BEFORE}'
    ]
), changes as (
  -- The teams each request gives a division for a parent, or takes one from.
  -- An attach that a later action of its batch undoes has no effect, unless
  -- the division manages the team already.
  select p.id, 'attach' as operation, a.value #>> '{child,id}' as team_id,
    a.value #>> '{parent,id}' as division_id
  from pending p cross join jsonb_array_elements(p.actions) a
  where a.value @> '{"operation":"attach","child":{"kind":"team"},"parent":{"kind":"division"}}'
    and (p.effects @> jsonb_build_array(a.value) or exists (
        select 1 from division_team_parents held
        where held.team_id = a.value #>> '{child,id}'
          and held.division_id = a.value #>> '{parent,id}'
      ) and not p.effects @> jsonb_build_array(
        a.value || '{"operation":"detach"}'
      ))
  union
  select p.id, 'detach', e.value #>> '{child,id}', e.value #>> '{parent,id}'
  from pending p cross join jsonb_array_elements(p.effects) e
  where e.value @> '{"operation":"detach","child":{"kind":"team"},"parent":{"kind":"division"}}'
), placed as (
  -- The season each of those divisions is in once the request is applied: the
  -- one it joins with a league, none where it leaves its league, or its own.
  select c.*, case
      when p.effects @> jsonb_build_array(jsonb_build_object(
        'child', jsonb_build_object('kind', 'division', 'id', d.id)
      )) then (
        select a.value ->> 'seasonId' from jsonb_array_elements(p.actions) a
        where a.value ->> 'operation' = 'attach'
          and a.value #>> '{child,id}' = d.id
          and p.effects @> jsonb_build_array(a.value - 'seasonId')
        limit 1
      )
      else d.season_id
    end as season_id
  from changes c
  join pending p on p.id = c.id
  join divisions d on d.id = c.division_id
), ends as (
  select gone.id, jsonb_object_agg(
      'stopsPlaying:' || gone.team_id || ':' || gone.division_id, 'yes'
    ) as named
  from placed gone
  join division_teams mine on mine.division_id = gone.division_id
    and mine.team_id = gone.team_id and mine.active
  where gone.operation = 'detach' and exists (
      select 1 from placed joined
      where joined.id = gone.id and joined.operation = 'attach'
        and joined.team_id = gone.team_id
        and joined.season_id = gone.season_id
    )
  group by gone.id
), joins as (
  select distinct p.id, e.named
  from placed p left join ends e on e.id = p.id
  where p.operation = 'attach'
)
update group_requests r set terms = jsonb_set(jsonb_set(
  r.terms, '{preview,expected}',
  (r.terms #> '{preview,expected}') || coalesce(joins.named, '{}')
), '{preview,explanation}', (
    select jsonb_agg(
      case line #>> '{}'
        when '${PERMISSIONS_ONLY} ${BEFORE}' then to_jsonb(said.play)
        when '${LEAGUE_CHANGE} ${BEFORE}'
          then to_jsonb('${LEAGUE_CHANGE} ' || said.play)
        else line
      end order by at)
    from jsonb_array_elements(r.terms #> '{preview,explanation}')
      with ordinality as lines (line, at)
  ))
from joins
cross join lateral (
  select case when joins.named is not null then '${MOVES}' else '${JOINS}' end as play
) said
where r.id = joins.id;
`,
  down: `
drop trigger creation_parents_consistent on division_team_parents;
create constraint trigger creation_parents_consistent
  after insert or update or delete on division_team_parents
  deferrable initially deferred for each row execute function creation_check_parents();
`
}

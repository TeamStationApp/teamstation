import type { Migration } from '../runner'

/**
 * TeamStation 2.0: what was a season is a division. Renames the season
 * tables, every `season_id` column, and the constraints, indexes, triggers and
 * function that name them; rewrites the stored `'season'` scope values, the
 * three staff chat kinds, the API-key permissions and the umpire sort keys, and
 * the JSON keys and group refs that live code reads back (`group_requests.terms`,
 * `notification_events.metadata`, `schedule_previews`). Historical JSON
 * (`audit_log.before`/`after`, the idempotency replays, Tess's messages and
 * analytics) stays as written. Ids keep their `sea_` prefix. A Tess change
 * still pending that names a 1.x path, key or kind is expired; one that says
 * season only as a time of year stays pending; `down` leaves the expired ones.
 * The chat triggers it drops and makes again keep the firing mode each had.
 * `up` fails if any season-named object is left.
 */
export const migration156SeasonsToDivisions: Migration = {
  name: '156seasonsToDivisions',
  up: `
-- One transaction writes many rows: the bell hears about them once, never.
select set_config('teamstation.badge_notices_held', 'on', true);

-- The chat triggers made again below keep the firing mode each has now.
create temp table chat_trigger_modes as
  select m.table_name, m.name, t.tgenabled as enabled
  from (values
    ('season_members', 'chat_dirty_season_members', 'division_members', 'chat_dirty_division_members'),
    ('season_members', 'chat_dirty_season_members_update', 'division_members', 'chat_dirty_division_members_update'),
    ('season_teams', 'chat_dirty_season_teams', 'division_teams', 'chat_dirty_division_teams'),
    ('season_teams', 'chat_dirty_season_teams_update', 'division_teams', 'chat_dirty_division_teams_update'),
    ('seasons', 'chat_dirty_seasons', 'divisions', 'chat_dirty_divisions'),
    ('seasons', 'chat_dirty_seasons_update', 'divisions', 'chat_dirty_divisions_update')
  ) as m(old_table, old_name, table_name, name)
  join pg_class c on c.relname = m.old_table
  join pg_namespace n on n.oid = c.relnamespace and n.nspname = 'public'
  join pg_trigger t on t.tgrelid = c.oid and t.tgname = m.old_name;

-- Checks and triggers that name the stored value or the old columns go first.
alter table chat_conversations drop constraint chat_conversations_kind_check;
alter table chat_conversations drop constraint chat_conversations_scope_of_kind;
alter table chat_dirty drop constraint chat_dirty_scope_type_check;
alter table follows drop constraint follows_group_type_check;
alter table group_request_sides drop constraint group_request_sides_scope_type_check;
alter table group_requests drop constraint group_requests_sender_scope_type_check;
alter table invites drop constraint invites_scope_type_check;
alter table scope_roles drop constraint admin_roles_scope_type_check;
alter table seasons drop constraint seasons_spectator_access_check;
alter table teams drop constraint teams_custodian_type_check;
drop trigger chat_dirty_season_members on season_members;
drop trigger chat_dirty_season_members_update on season_members;
drop trigger chat_dirty_season_teams on season_teams;
drop trigger chat_dirty_season_teams_update on season_teams;
drop trigger chat_dirty_seasons on seasons;
drop trigger chat_dirty_seasons_update on seasons;

alter table season_members rename to division_members;
alter table season_schedule_settings rename to division_schedule_settings;
alter table season_team_flags rename to division_team_flags;
alter table season_team_parents rename to division_team_parents;
alter table season_teams rename to division_teams;
alter table season_umpire_priorities rename to division_umpire_priorities;
alter table season_umpire_requirements rename to division_umpire_requirements;
alter table season_umpire_type_requirements rename to division_umpire_type_requirements;
alter table seasons rename to divisions;
alter table games rename column season_id to division_id;
alter table league_schedule_setups rename column season_ids to division_ids;
alter table schedule_preview_games rename column season_id to division_id;
alter table division_members rename column season_id to division_id;
alter table division_schedule_settings rename column season_id to division_id;
alter table division_team_flags rename column season_id to division_id;
alter table division_team_parents rename column season_id to division_id;
alter table division_teams rename column season_id to division_id;
alter table division_umpire_priorities rename column season_id to division_id;
alter table division_umpire_requirements rename column season_id to division_id;
alter table division_umpire_type_requirements rename column season_id to division_id;
alter table games rename constraint games_season_id_fkey to games_division_id_fkey;
alter table league_schedule_setups rename constraint league_schedule_setups_season_ids_not_null to league_schedule_setups_division_ids_not_null;
alter table schedule_preview_games rename constraint schedule_preview_games_season_id_fkey to schedule_preview_games_division_id_fkey;
alter table schedule_preview_games rename constraint schedule_preview_games_season_id_not_null to schedule_preview_games_division_id_not_null;
alter table division_members rename constraint season_members_id_not_null to division_members_id_not_null;
alter table division_members rename constraint season_members_joined_at_not_null to division_members_joined_at_not_null;
alter table division_members rename constraint season_members_pkey to division_members_pkey;
alter table division_members rename constraint season_members_role_check to division_members_role_check;
alter table division_members rename constraint season_members_role_not_null to division_members_role_not_null;
alter table division_members rename constraint season_members_season_id_fkey to division_members_division_id_fkey;
alter table division_members rename constraint season_members_season_id_not_null to division_members_division_id_not_null;
alter table division_members rename constraint season_members_source_check to division_members_source_check;
alter table division_members rename constraint season_members_source_not_null to division_members_source_not_null;
alter table division_members rename constraint season_members_user_id_fkey to division_members_user_id_fkey;
alter table division_members rename constraint season_members_user_id_not_null to division_members_user_id_not_null;
alter table division_members rename constraint season_members_user_id_season_id_key to division_members_user_id_division_id_key;
alter table division_schedule_settings rename constraint season_schedule_settings_blackouts_not_null to division_schedule_settings_blackouts_not_null;
alter table division_schedule_settings rename constraint season_schedule_settings_buffer_minutes_check to division_schedule_settings_buffer_minutes_check;
alter table division_schedule_settings rename constraint season_schedule_settings_buffer_minutes_not_null to division_schedule_settings_buffer_minutes_not_null;
alter table division_schedule_settings rename constraint season_schedule_settings_dates to division_schedule_settings_dates;
alter table division_schedule_settings rename constraint season_schedule_settings_doubleheaders_check to division_schedule_settings_doubleheaders_check;
alter table division_schedule_settings rename constraint season_schedule_settings_doubleheaders_not_null to division_schedule_settings_doubleheaders_not_null;
alter table division_schedule_settings rename constraint season_schedule_settings_ends_on_not_null to division_schedule_settings_ends_on_not_null;
alter table division_schedule_settings rename constraint season_schedule_settings_exhibition_games_check to division_schedule_settings_exhibition_games_check;
alter table division_schedule_settings rename constraint season_schedule_settings_exhibition_games_not_null to division_schedule_settings_exhibition_games_not_null;
alter table division_schedule_settings rename constraint season_schedule_settings_field_ids_not_null to division_schedule_settings_field_ids_not_null;
alter table division_schedule_settings rename constraint season_schedule_settings_field_size_check to division_schedule_settings_field_size_check;
alter table division_schedule_settings rename constraint season_schedule_settings_field_size_not_null to division_schedule_settings_field_size_not_null;
alter table division_schedule_settings rename constraint season_schedule_settings_game_minutes_check to division_schedule_settings_game_minutes_check;
alter table division_schedule_settings rename constraint season_schedule_settings_game_minutes_not_null to division_schedule_settings_game_minutes_not_null;
alter table division_schedule_settings rename constraint season_schedule_settings_max_games_on_weekdays_check to division_schedule_settings_max_games_on_weekdays_check;
alter table division_schedule_settings rename constraint season_schedule_settings_max_games_on_weekdays_not_null to division_schedule_settings_max_games_on_weekdays_not_null;
alter table division_schedule_settings rename constraint season_schedule_settings_max_games_on_weekend_check to division_schedule_settings_max_games_on_weekend_check;
alter table division_schedule_settings rename constraint season_schedule_settings_max_games_on_weekend_not_null to division_schedule_settings_max_games_on_weekend_not_null;
alter table division_schedule_settings rename constraint season_schedule_settings_pkey to division_schedule_settings_pkey;
alter table division_schedule_settings rename constraint season_schedule_settings_prefer_game_on_check to division_schedule_settings_prefer_game_on_check;
alter table division_schedule_settings rename constraint season_schedule_settings_prefer_game_on_not_null to division_schedule_settings_prefer_game_on_not_null;
alter table division_schedule_settings rename constraint season_schedule_settings_regular_games_check to division_schedule_settings_regular_games_check;
alter table division_schedule_settings rename constraint season_schedule_settings_regular_games_not_null to division_schedule_settings_regular_games_not_null;
alter table division_schedule_settings rename constraint season_schedule_settings_season_id_fkey to division_schedule_settings_division_id_fkey;
alter table division_schedule_settings rename constraint season_schedule_settings_season_id_not_null to division_schedule_settings_division_id_not_null;
alter table division_schedule_settings rename constraint season_schedule_settings_starts_on_not_null to division_schedule_settings_starts_on_not_null;
alter table division_schedule_settings rename constraint season_schedule_settings_updated_at_not_null to division_schedule_settings_updated_at_not_null;
alter table division_schedule_settings rename constraint season_schedule_settings_windows_not_null to division_schedule_settings_windows_not_null;
alter table division_team_flags rename constraint season_team_flags_exhibition_not_null to division_team_flags_exhibition_not_null;
alter table division_team_flags rename constraint season_team_flags_pkey to division_team_flags_pkey;
alter table division_team_flags rename constraint season_team_flags_season_id_fkey to division_team_flags_division_id_fkey;
alter table division_team_flags rename constraint season_team_flags_season_id_not_null to division_team_flags_division_id_not_null;
alter table division_team_flags rename constraint season_team_flags_team_id_fkey to division_team_flags_team_id_fkey;
alter table division_team_flags rename constraint season_team_flags_team_id_not_null to division_team_flags_team_id_not_null;
alter table division_team_parents rename constraint season_team_parents_created_at_not_null to division_team_parents_created_at_not_null;
alter table division_team_parents rename constraint season_team_parents_pkey to division_team_parents_pkey;
alter table division_team_parents rename constraint season_team_parents_season_id_fkey to division_team_parents_division_id_fkey;
alter table division_team_parents rename constraint season_team_parents_season_id_not_null to division_team_parents_division_id_not_null;
alter table division_team_parents rename constraint season_team_parents_team_id_fkey to division_team_parents_team_id_fkey;
alter table division_team_parents rename constraint season_team_parents_team_id_not_null to division_team_parents_team_id_not_null;
alter table division_teams rename constraint season_teams_active_not_null to division_teams_active_not_null;
alter table division_teams rename constraint season_teams_joined_at_not_null to division_teams_joined_at_not_null;
alter table division_teams rename constraint season_teams_pkey to division_teams_pkey;
alter table division_teams rename constraint season_teams_season_id_fkey to division_teams_division_id_fkey;
alter table division_teams rename constraint season_teams_season_id_not_null to division_teams_division_id_not_null;
alter table division_teams rename constraint season_teams_team_id_fkey to division_teams_team_id_fkey;
alter table division_teams rename constraint season_teams_team_id_not_null to division_teams_team_id_not_null;
alter table division_umpire_priorities rename constraint season_umpire_priorities_pkey to division_umpire_priorities_pkey;
alter table division_umpire_priorities rename constraint season_umpire_priorities_position_check to division_umpire_priorities_position_check;
alter table division_umpire_priorities rename constraint season_umpire_priorities_position_not_null to division_umpire_priorities_position_not_null;
alter table division_umpire_priorities rename constraint season_umpire_priorities_season_id_fkey to division_umpire_priorities_division_id_fkey;
alter table division_umpire_priorities rename constraint season_umpire_priorities_season_id_not_null to division_umpire_priorities_division_id_not_null;
alter table division_umpire_requirements rename constraint season_umpire_requirements_level_id_fkey to division_umpire_requirements_level_id_fkey;
alter table division_umpire_requirements rename constraint season_umpire_requirements_level_id_not_null to division_umpire_requirements_level_id_not_null;
alter table division_umpire_requirements rename constraint season_umpire_requirements_pkey to division_umpire_requirements_pkey;
alter table division_umpire_requirements rename constraint season_umpire_requirements_season_id_fkey to division_umpire_requirements_division_id_fkey;
alter table division_umpire_requirements rename constraint season_umpire_requirements_season_id_not_null to division_umpire_requirements_division_id_not_null;
alter table division_umpire_type_requirements rename constraint season_umpire_type_requirements_optional_count_check to division_umpire_type_requirements_optional_count_check;
alter table division_umpire_type_requirements rename constraint season_umpire_type_requirements_optional_count_not_null to division_umpire_type_requirements_optional_count_not_null;
alter table division_umpire_type_requirements rename constraint season_umpire_type_requirements_pkey to division_umpire_type_requirements_pkey;
alter table division_umpire_type_requirements rename constraint season_umpire_type_requirements_required_count_check to division_umpire_type_requirements_required_count_check;
alter table division_umpire_type_requirements rename constraint season_umpire_type_requirements_required_count_not_null to division_umpire_type_requirements_required_count_not_null;
alter table division_umpire_type_requirements rename constraint season_umpire_type_requirements_season_id_fkey to division_umpire_type_requirements_division_id_fkey;
alter table division_umpire_type_requirements rename constraint season_umpire_type_requirements_season_id_not_null to division_umpire_type_requirements_division_id_not_null;
alter table division_umpire_type_requirements rename constraint season_umpire_type_requirements_type_id_fkey to division_umpire_type_requirements_type_id_fkey;
alter table division_umpire_type_requirements rename constraint season_umpire_type_requirements_type_id_not_null to division_umpire_type_requirements_type_id_not_null;
alter table divisions rename constraint creation_season_league_consistent to creation_division_league_consistent;
alter table divisions rename constraint seasons_created_at_not_null to divisions_created_at_not_null;
alter table divisions rename constraint seasons_date_order to divisions_date_order;
alter table divisions rename constraint seasons_ends_on_not_null to divisions_ends_on_not_null;
alter table divisions rename constraint seasons_era_innings_check to divisions_era_innings_check;
alter table divisions rename constraint seasons_fence_distance_ft_check to divisions_fence_distance_ft_check;
alter table divisions rename constraint seasons_id_not_null to divisions_id_not_null;
alter table divisions rename constraint seasons_league_id_fkey to divisions_league_id_fkey;
alter table divisions rename constraint seasons_logo_source_check to divisions_logo_source_check;
alter table divisions rename constraint seasons_name_not_null to divisions_name_not_null;
alter table divisions rename constraint seasons_pkey to divisions_pkey;
alter table divisions rename constraint seasons_player_name_privacy_check to divisions_player_name_privacy_check;
alter table divisions rename constraint seasons_spectator_access_not_null to divisions_spectator_access_not_null;
alter table divisions rename constraint seasons_starts_on_not_null to divisions_starts_on_not_null;
alter table divisions rename constraint seasons_timezone_not_null to divisions_timezone_not_null;
alter table divisions rename constraint seasons_updated_at_not_null to divisions_updated_at_not_null;
alter table divisions rename constraint seasons_year_not_null to divisions_year_not_null;
alter index games_season rename to games_division;
alter index season_members_season rename to division_members_division;
alter index season_team_parents_team rename to division_team_parents_team;
alter index season_teams_team rename to division_teams_team;
alter index seasons_league rename to divisions_league;
alter index seasons_without_league rename to divisions_without_league;
alter trigger season_team_parents_user_notices on division_team_parents rename to division_team_parents_user_notices;
alter trigger season_teams_user_notices on division_teams rename to division_teams_user_notices;
alter trigger chat_dirty_seasons_league_deleted on divisions rename to chat_dirty_divisions_league_deleted;
alter trigger chat_dirty_seasons_league_moved on divisions rename to chat_dirty_divisions_league_moved;
alter trigger creation_season_league_consistent on divisions rename to creation_division_league_consistent;
alter trigger creation_season_parent_write_lock on divisions rename to creation_division_parent_write_lock;

-- Stored values.
update follows set group_type = 'division' where group_type = 'season';
update scope_roles set scope_type = 'division' where scope_type = 'season';
update invites set scope_type = 'division' where scope_type = 'season';
update teams set custodian_type = 'division' where custodian_type = 'season';
update group_requests set sender_scope_type = 'division' where sender_scope_type = 'season';
update group_request_sides set scope_type = 'division' where scope_type = 'season';
update chat_conversations set scope_type = 'division' where scope_type = 'season';
update chat_dirty set scope_type = 'division' where scope_type = 'season';
update audit_log set entity_type = 'division' where entity_type = 'season';
update divisions set spectator_access = 'division' where spectator_access = 'season';
update chat_conversations set kind = 'division' || substr(kind, 7) where kind in ('seasonStaff', 'seasonAllStaff', 'seasonAnnouncements');
update user_api_keys set permissions = array_replace(array_replace(permissions, 'season:read', 'division:read'), 'season:write', 'division:write') where permissions && array['season:read', 'season:write'];
update leagues set umpire_sort = array_replace(array_replace(array_replace(array_replace(umpire_sort, 'season', 'division'), 'seasonPriority', 'divisionPriority'), '-season', '-division'), '-seasonPriority', '-divisionPriority') where umpire_sort && array['season', 'seasonPriority', '-season', '-seasonPriority'];

-- JSON live code reads; historical JSON stays as written.
update group_requests set terms = replace(replace(replace(replace(replace(terms::text, '"seasonId":', '"divisionId":'), '"hostSeasonIds":', '"hostDivisionIds":'), '"kind": "season"', '"kind": "division"'), '"season:sea_', '"division:sea_'), 'Changing a season’s league', 'Changing a division’s league')::jsonb where terms::text ilike '%season%';
update notification_events set metadata = replace(replace(replace(metadata::text, '"seasonId":', '"divisionId":'), '"kind": "season"', '"kind": "division"'), '"season:sea_', '"division:sea_')::jsonb where metadata::text ilike '%season%';
update schedule_previews set input = replace(replace(input::text, '"seasons":', '"divisions":'), '"seasonId":', '"divisionId":')::jsonb where input::text ilike '%season%';
update schedule_previews set options = replace(options::text, '"seasonId":', '"divisionId":')::jsonb where options::text ilike '%season%';
update schedule_previews set edits = replace(edits::text, '"seasonId":', '"divisionId":')::jsonb where edits::text ilike '%season%';

-- A Tess change still waiting for its Confirm that names a 1.x shape, as
-- legacySeasons reads one: a season path, a query key or sort naming a
-- season, a JSON key naming one, or a kind or type of 'season'. A season of
-- the year in a name or a note is not one.
update tess_changes set status = 'expired' where status = 'pending' and (
  path ~ '^/(seasons|(groups|me/groups|me/follows|manage)/season)(/|[?]|$)'
  or path ~ '/umpire-season-priority(/|[?]|$)'
  or path ~ '[?&][A-Za-z]*[Ss]eason[A-Za-z]*='
  or path ~ '[?&]sort=-?season(Priority)?(&|$)'
  or body::text ~ '"[A-Za-z]*[Ss]eason[A-Za-z]*":'
  or body::text ~ '"([Kk]ind|[Tt]ype|[A-Za-z]*Kind|[A-Za-z]*Type)": "season"'
);

alter table chat_conversations add constraint chat_conversations_kind_check CHECK ((kind = ANY (ARRAY['teamStaff'::text, 'teamMembers'::text, 'teamFans'::text, 'divisionStaff'::text, 'divisionAllStaff'::text, 'divisionAnnouncements'::text, 'leagueOrg'::text, 'leagueUmpires'::text, 'dm'::text])));
alter table chat_conversations add constraint chat_conversations_scope_of_kind CHECK (
CASE
    WHEN (kind = 'dm'::text) THEN ((scope_type IS NULL) AND (scope_id IS NULL))
    WHEN (kind ~~ 'team%'::text) THEN ((scope_type = 'team'::text) AND (scope_id IS NOT NULL))
    WHEN (kind ~~ 'division%'::text) THEN ((scope_type = 'division'::text) AND (scope_id IS NOT NULL))
    ELSE ((scope_type = 'league'::text) AND (scope_id IS NOT NULL))
END);
alter table chat_dirty add constraint chat_dirty_scope_type_check CHECK ((scope_type = ANY (ARRAY['team'::text, 'division'::text, 'league'::text, 'user'::text])));
alter table follows add constraint follows_group_type_check CHECK ((group_type = ANY (ARRAY['league'::text, 'division'::text, 'team'::text])));
alter table group_request_sides add constraint group_request_sides_scope_type_check CHECK ((scope_type = ANY (ARRAY['league'::text, 'division'::text, 'team'::text, 'user'::text])));
alter table group_requests add constraint group_requests_sender_scope_type_check CHECK ((sender_scope_type = ANY (ARRAY['league'::text, 'division'::text, 'team'::text])));
alter table invites add constraint invites_scope_type_check CHECK ((scope_type = ANY (ARRAY['league'::text, 'division'::text, 'team'::text])));
alter table scope_roles add constraint admin_roles_scope_type_check CHECK ((scope_type = ANY (ARRAY['league'::text, 'division'::text, 'team'::text])));
alter table divisions add constraint divisions_spectator_access_check CHECK ((spectator_access = ANY (ARRAY['team'::text, 'division'::text])));
alter table teams add constraint teams_custodian_type_check CHECK ((custodian_type = ANY (ARRAY['league'::text, 'division'::text, 'team'::text])));
create trigger chat_dirty_division_members AFTER INSERT OR DELETE ON public.division_members FOR EACH ROW EXECUTE FUNCTION chat_dirty_row('division:division_id');
create trigger chat_dirty_division_members_update AFTER UPDATE ON public.division_members FOR EACH ROW WHEN (((old.division_id IS DISTINCT FROM new.division_id) OR (old.user_id IS DISTINCT FROM new.user_id) OR (old.role IS DISTINCT FROM new.role))) EXECUTE FUNCTION chat_dirty_row('division:division_id');
create trigger chat_dirty_division_teams AFTER INSERT OR DELETE ON public.division_teams FOR EACH ROW EXECUTE FUNCTION chat_dirty_row('division:division_id', 'team:team_id');
create trigger chat_dirty_division_teams_update AFTER UPDATE ON public.division_teams FOR EACH ROW WHEN (((old.division_id IS DISTINCT FROM new.division_id) OR (old.team_id IS DISTINCT FROM new.team_id))) EXECUTE FUNCTION chat_dirty_row('division:division_id', 'team:team_id');
create trigger chat_dirty_divisions AFTER INSERT OR DELETE ON public.divisions FOR EACH ROW EXECUTE FUNCTION chat_dirty_row('division:id');
create trigger chat_dirty_divisions_update AFTER UPDATE ON public.divisions FOR EACH ROW WHEN ((old.league_id IS DISTINCT FROM new.league_id)) EXECUTE FUNCTION chat_dirty_row('division:id');
CREATE OR REPLACE FUNCTION public.creation_check_parents()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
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
end $function$
;

do $modes$
declare
  saved record;
  enabled_sql text;
begin
  for saved in select * from pg_temp.chat_trigger_modes loop
    enabled_sql := case saved.enabled when 'O' then 'enable' when 'D' then 'disable'
      when 'R' then 'enable replica' when 'A' then 'enable always' end;
    if enabled_sql is null then
      raise exception 'Unexpected mode of trigger %', saved.name;
    end if;
    execute format('alter table %I %s trigger %I', saved.table_name, enabled_sql, saved.name);
  end loop;
end $modes$;
drop table pg_temp.chat_trigger_modes;

-- What migrations 134 to 155 added on the season tables: practice settings,
-- schedule sends, the summary teams, the practice runs and their previews.
alter table season_practice_settings rename to division_practice_settings;
alter table season_schedule_sends rename to division_schedule_sends;
alter table division_practice_settings rename column season_id to division_id;
alter table division_schedule_sends rename column season_id to division_id;
alter table team_events rename column season_id to division_id;
alter table practice_previews rename column season_ids to division_ids;
alter table pending_schedule_summary_teams rename column season_id to division_id;
alter index team_events_season_start rename to team_events_division_start;
alter table division_schedule_settings rename constraint season_schedule_settings_timed_blackouts_not_null to division_schedule_settings_timed_blackouts_not_null;
alter table division_practice_settings rename constraint season_practice_settings_practice_minutes_check to division_practice_settings_practice_minutes_check;
alter table division_practice_settings rename constraint season_practice_settings_share_teams_check to division_practice_settings_share_teams_check;
alter table division_practice_settings rename constraint season_practice_settings_field_ids_not_null to division_practice_settings_field_ids_not_null;
alter table division_practice_settings rename constraint season_practice_settings_practice_minutes_not_null to division_practice_settings_practice_minutes_not_null;
alter table division_practice_settings rename constraint season_practice_settings_same_slot_not_null to division_practice_settings_same_slot_not_null;
alter table division_practice_settings rename constraint season_practice_settings_share_teams_not_null to division_practice_settings_share_teams_not_null;
alter table division_practice_settings rename constraint season_practice_settings_blocks_not_null to division_practice_settings_blocks_not_null;
alter table division_practice_settings rename constraint season_practice_settings_blackouts_not_null to division_practice_settings_blackouts_not_null;
alter table division_practice_settings rename constraint season_practice_settings_timed_blackouts_not_null to division_practice_settings_timed_blackouts_not_null;
alter table division_practice_settings rename constraint season_practice_settings_updated_at_not_null to division_practice_settings_updated_at_not_null;
alter table division_practice_settings rename constraint season_practice_settings_pkey to division_practice_settings_pkey;
alter table division_practice_settings rename constraint season_practice_settings_season_id_not_null to division_practice_settings_division_id_not_null;
alter table division_practice_settings rename constraint season_practice_settings_season_id_fkey to division_practice_settings_division_id_fkey;
alter table practice_previews rename constraint practice_previews_season_ids_not_null to practice_previews_division_ids_not_null;
alter table team_events rename constraint team_events_season_id_fkey to team_events_division_id_fkey;
alter table division_schedule_sends rename constraint season_schedule_sends_season_id_not_null to division_schedule_sends_division_id_not_null;
alter table division_schedule_sends rename constraint season_schedule_sends_pkey to division_schedule_sends_pkey;
alter table division_schedule_sends rename constraint season_schedule_sends_season_id_fkey to division_schedule_sends_division_id_fkey;
alter table pending_schedule_summary_teams rename constraint pending_schedule_summary_teams_season_id_not_null to pending_schedule_summary_teams_division_id_not_null;
alter table pending_schedule_summary_teams rename constraint pending_schedule_summary_teams_season_id_fkey to pending_schedule_summary_teams_division_id_fkey;
update practice_previews set input = replace(replace(input::text, '"seasons":', '"divisions":'), '"seasonId":', '"divisionId":')::jsonb where input::text ilike '%season%';
update practice_previews set result = replace(replace(result::text, '"seasons":', '"divisions":'), '"seasonId":', '"divisionId":')::jsonb where result::text ilike '%season%';

-- The division a league's draft (149leagueDrafts) is for.
alter table league_drafts rename column season_id to division_id;
alter table league_drafts rename constraint league_drafts_season_id_not_null to league_drafts_division_id_not_null;
alter table league_drafts rename constraint league_drafts_season_id_fkey to league_drafts_division_id_fkey;

do $$
declare
  leftover text;
begin
  select string_agg(kind || ' ' || name, ', ') into leftover from (
    select 'relation' as kind, c.relname::text as name
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname like '%season%'
    union all
    select 'column', c.relname || '.' || a.attname
    from pg_attribute a join pg_class c on c.oid = a.attrelid
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm', 'f')
      and a.attnum > 0 and not a.attisdropped
      and a.attname like '%season%'
    union all
    select 'constraint', k.conname::text
    from pg_constraint k join pg_namespace n on n.oid = k.connamespace
    where n.nspname = 'public'
      and (k.conname like '%season%' or pg_get_constraintdef(k.oid) like '%season%')
    union all
    select 'trigger', t.tgname::text
    from pg_trigger t join pg_class c on c.oid = t.tgrelid
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and not t.tgisinternal
      and (t.tgname like '%season%' or encode(t.tgargs, 'escape') like '%season%')
    union all
    select 'function', p.proname::text
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and (p.proname like '%season%' or p.prosrc like '%season%')
  ) as left_over;
  if leftover is not null then
    raise exception 'Season objects left after the rename to divisions: %', leftover;
  end if;
end $$;
`,
  down: `
select set_config('teamstation.badge_notices_held', 'on', true);

alter table league_drafts rename constraint league_drafts_division_id_fkey to league_drafts_season_id_fkey;
alter table league_drafts rename constraint league_drafts_division_id_not_null to league_drafts_season_id_not_null;
alter table league_drafts rename column division_id to season_id;

-- What migrations 134 to 155 added, back to their season names.
update practice_previews set input = replace(replace(input::text, '"divisions":', '"seasons":'), '"divisionId":', '"seasonId":')::jsonb where input::text ilike '%division%';
update practice_previews set result = replace(replace(result::text, '"divisions":', '"seasons":'), '"divisionId":', '"seasonId":')::jsonb where result::text ilike '%division%';
alter table division_schedule_settings rename constraint division_schedule_settings_timed_blackouts_not_null to season_schedule_settings_timed_blackouts_not_null;
alter table division_practice_settings rename constraint division_practice_settings_practice_minutes_check to season_practice_settings_practice_minutes_check;
alter table division_practice_settings rename constraint division_practice_settings_share_teams_check to season_practice_settings_share_teams_check;
alter table division_practice_settings rename constraint division_practice_settings_field_ids_not_null to season_practice_settings_field_ids_not_null;
alter table division_practice_settings rename constraint division_practice_settings_practice_minutes_not_null to season_practice_settings_practice_minutes_not_null;
alter table division_practice_settings rename constraint division_practice_settings_same_slot_not_null to season_practice_settings_same_slot_not_null;
alter table division_practice_settings rename constraint division_practice_settings_share_teams_not_null to season_practice_settings_share_teams_not_null;
alter table division_practice_settings rename constraint division_practice_settings_blocks_not_null to season_practice_settings_blocks_not_null;
alter table division_practice_settings rename constraint division_practice_settings_blackouts_not_null to season_practice_settings_blackouts_not_null;
alter table division_practice_settings rename constraint division_practice_settings_timed_blackouts_not_null to season_practice_settings_timed_blackouts_not_null;
alter table division_practice_settings rename constraint division_practice_settings_updated_at_not_null to season_practice_settings_updated_at_not_null;
alter table division_practice_settings rename constraint division_practice_settings_pkey to season_practice_settings_pkey;
alter table division_practice_settings rename constraint division_practice_settings_division_id_not_null to season_practice_settings_season_id_not_null;
alter table division_practice_settings rename constraint division_practice_settings_division_id_fkey to season_practice_settings_season_id_fkey;
alter table practice_previews rename constraint practice_previews_division_ids_not_null to practice_previews_season_ids_not_null;
alter table team_events rename constraint team_events_division_id_fkey to team_events_season_id_fkey;
alter table division_schedule_sends rename constraint division_schedule_sends_division_id_not_null to season_schedule_sends_season_id_not_null;
alter table division_schedule_sends rename constraint division_schedule_sends_pkey to season_schedule_sends_pkey;
alter table division_schedule_sends rename constraint division_schedule_sends_division_id_fkey to season_schedule_sends_season_id_fkey;
alter table pending_schedule_summary_teams rename constraint pending_schedule_summary_teams_division_id_not_null to pending_schedule_summary_teams_season_id_not_null;
alter table pending_schedule_summary_teams rename constraint pending_schedule_summary_teams_division_id_fkey to pending_schedule_summary_teams_season_id_fkey;
alter index team_events_division_start rename to team_events_season_start;
alter table division_practice_settings rename column division_id to season_id;
alter table division_schedule_sends rename column division_id to season_id;
alter table team_events rename column division_id to season_id;
alter table practice_previews rename column division_ids to season_ids;
alter table pending_schedule_summary_teams rename column division_id to season_id;
alter table division_practice_settings rename to season_practice_settings;
alter table division_schedule_sends rename to season_schedule_sends;


-- The chat triggers made again below keep the firing mode each has now.
create temp table chat_trigger_modes as
  select m.table_name, m.name, t.tgenabled as enabled
  from (values
    ('division_members', 'chat_dirty_division_members', 'season_members', 'chat_dirty_season_members'),
    ('division_members', 'chat_dirty_division_members_update', 'season_members', 'chat_dirty_season_members_update'),
    ('division_teams', 'chat_dirty_division_teams', 'season_teams', 'chat_dirty_season_teams'),
    ('division_teams', 'chat_dirty_division_teams_update', 'season_teams', 'chat_dirty_season_teams_update'),
    ('divisions', 'chat_dirty_divisions', 'seasons', 'chat_dirty_seasons'),
    ('divisions', 'chat_dirty_divisions_update', 'seasons', 'chat_dirty_seasons_update')
  ) as m(old_table, old_name, table_name, name)
  join pg_class c on c.relname = m.old_table
  join pg_namespace n on n.oid = c.relnamespace and n.nspname = 'public'
  join pg_trigger t on t.tgrelid = c.oid and t.tgname = m.old_name;

alter table chat_conversations drop constraint chat_conversations_kind_check;
alter table chat_conversations drop constraint chat_conversations_scope_of_kind;
alter table chat_dirty drop constraint chat_dirty_scope_type_check;
alter table follows drop constraint follows_group_type_check;
alter table group_request_sides drop constraint group_request_sides_scope_type_check;
alter table group_requests drop constraint group_requests_sender_scope_type_check;
alter table invites drop constraint invites_scope_type_check;
alter table scope_roles drop constraint admin_roles_scope_type_check;
alter table divisions drop constraint divisions_spectator_access_check;
alter table teams drop constraint teams_custodian_type_check;
drop trigger chat_dirty_division_members on division_members;
drop trigger chat_dirty_division_members_update on division_members;
drop trigger chat_dirty_division_teams on division_teams;
drop trigger chat_dirty_division_teams_update on division_teams;
drop trigger chat_dirty_divisions on divisions;
drop trigger chat_dirty_divisions_update on divisions;

update follows set group_type = 'season' where group_type = 'division';
update scope_roles set scope_type = 'season' where scope_type = 'division';
update invites set scope_type = 'season' where scope_type = 'division';
update teams set custodian_type = 'season' where custodian_type = 'division';
update group_requests set sender_scope_type = 'season' where sender_scope_type = 'division';
update group_request_sides set scope_type = 'season' where scope_type = 'division';
update chat_conversations set scope_type = 'season' where scope_type = 'division';
update chat_dirty set scope_type = 'season' where scope_type = 'division';
update audit_log set entity_type = 'season' where entity_type = 'division';
update divisions set spectator_access = 'season' where spectator_access = 'division';
update chat_conversations set kind = 'season' || substr(kind, 9) where kind in ('divisionStaff', 'divisionAllStaff', 'divisionAnnouncements');
update user_api_keys set permissions = array_replace(array_replace(permissions, 'division:read', 'season:read'), 'division:write', 'season:write') where permissions && array['division:read', 'division:write'];
update leagues set umpire_sort = array_replace(array_replace(array_replace(array_replace(umpire_sort, 'division', 'season'), 'divisionPriority', 'seasonPriority'), '-division', '-season'), '-divisionPriority', '-seasonPriority') where umpire_sort && array['division', 'divisionPriority', '-division', '-divisionPriority'];

update group_requests set terms = replace(replace(replace(replace(replace(terms::text, '"divisionId":', '"seasonId":'), '"hostDivisionIds":', '"hostSeasonIds":'), '"kind": "division"', '"kind": "season"'), '"division:sea_', '"season:sea_'), 'Changing a division’s league', 'Changing a season’s league')::jsonb where terms::text ilike '%division%';
update notification_events set metadata = replace(replace(replace(metadata::text, '"divisionId":', '"seasonId":'), '"kind": "division"', '"kind": "season"'), '"division:sea_', '"season:sea_')::jsonb where metadata::text ilike '%division%';
update schedule_previews set input = replace(replace(input::text, '"divisions":', '"seasons":'), '"divisionId":', '"seasonId":')::jsonb where input::text ilike '%division%';
update schedule_previews set options = replace(options::text, '"divisionId":', '"seasonId":')::jsonb where options::text ilike '%division%';
update schedule_previews set edits = replace(edits::text, '"divisionId":', '"seasonId":')::jsonb where edits::text ilike '%division%';

alter trigger creation_division_parent_write_lock on divisions rename to creation_season_parent_write_lock;
alter trigger creation_division_league_consistent on divisions rename to creation_season_league_consistent;
alter trigger chat_dirty_divisions_league_moved on divisions rename to chat_dirty_seasons_league_moved;
alter trigger chat_dirty_divisions_league_deleted on divisions rename to chat_dirty_seasons_league_deleted;
alter trigger division_teams_user_notices on division_teams rename to season_teams_user_notices;
alter trigger division_team_parents_user_notices on division_team_parents rename to season_team_parents_user_notices;
alter index divisions_without_league rename to seasons_without_league;
alter index divisions_league rename to seasons_league;
alter index division_teams_team rename to season_teams_team;
alter index division_team_parents_team rename to season_team_parents_team;
alter index division_members_division rename to season_members_season;
alter index games_division rename to games_season;
alter table divisions rename constraint divisions_year_not_null to seasons_year_not_null;
alter table divisions rename constraint divisions_updated_at_not_null to seasons_updated_at_not_null;
alter table divisions rename constraint divisions_timezone_not_null to seasons_timezone_not_null;
alter table divisions rename constraint divisions_starts_on_not_null to seasons_starts_on_not_null;
alter table divisions rename constraint divisions_spectator_access_not_null to seasons_spectator_access_not_null;
alter table divisions rename constraint divisions_player_name_privacy_check to seasons_player_name_privacy_check;
alter table divisions rename constraint divisions_pkey to seasons_pkey;
alter table divisions rename constraint divisions_name_not_null to seasons_name_not_null;
alter table divisions rename constraint divisions_logo_source_check to seasons_logo_source_check;
alter table divisions rename constraint divisions_league_id_fkey to seasons_league_id_fkey;
alter table divisions rename constraint divisions_id_not_null to seasons_id_not_null;
alter table divisions rename constraint divisions_fence_distance_ft_check to seasons_fence_distance_ft_check;
alter table divisions rename constraint divisions_era_innings_check to seasons_era_innings_check;
alter table divisions rename constraint divisions_ends_on_not_null to seasons_ends_on_not_null;
alter table divisions rename constraint divisions_date_order to seasons_date_order;
alter table divisions rename constraint divisions_created_at_not_null to seasons_created_at_not_null;
alter table divisions rename constraint creation_division_league_consistent to creation_season_league_consistent;
alter table division_umpire_type_requirements rename constraint division_umpire_type_requirements_type_id_not_null to season_umpire_type_requirements_type_id_not_null;
alter table division_umpire_type_requirements rename constraint division_umpire_type_requirements_type_id_fkey to season_umpire_type_requirements_type_id_fkey;
alter table division_umpire_type_requirements rename constraint division_umpire_type_requirements_division_id_not_null to season_umpire_type_requirements_season_id_not_null;
alter table division_umpire_type_requirements rename constraint division_umpire_type_requirements_division_id_fkey to season_umpire_type_requirements_season_id_fkey;
alter table division_umpire_type_requirements rename constraint division_umpire_type_requirements_required_count_not_null to season_umpire_type_requirements_required_count_not_null;
alter table division_umpire_type_requirements rename constraint division_umpire_type_requirements_required_count_check to season_umpire_type_requirements_required_count_check;
alter table division_umpire_type_requirements rename constraint division_umpire_type_requirements_pkey to season_umpire_type_requirements_pkey;
alter table division_umpire_type_requirements rename constraint division_umpire_type_requirements_optional_count_not_null to season_umpire_type_requirements_optional_count_not_null;
alter table division_umpire_type_requirements rename constraint division_umpire_type_requirements_optional_count_check to season_umpire_type_requirements_optional_count_check;
alter table division_umpire_requirements rename constraint division_umpire_requirements_division_id_not_null to season_umpire_requirements_season_id_not_null;
alter table division_umpire_requirements rename constraint division_umpire_requirements_division_id_fkey to season_umpire_requirements_season_id_fkey;
alter table division_umpire_requirements rename constraint division_umpire_requirements_pkey to season_umpire_requirements_pkey;
alter table division_umpire_requirements rename constraint division_umpire_requirements_level_id_not_null to season_umpire_requirements_level_id_not_null;
alter table division_umpire_requirements rename constraint division_umpire_requirements_level_id_fkey to season_umpire_requirements_level_id_fkey;
alter table division_umpire_priorities rename constraint division_umpire_priorities_division_id_not_null to season_umpire_priorities_season_id_not_null;
alter table division_umpire_priorities rename constraint division_umpire_priorities_division_id_fkey to season_umpire_priorities_season_id_fkey;
alter table division_umpire_priorities rename constraint division_umpire_priorities_position_not_null to season_umpire_priorities_position_not_null;
alter table division_umpire_priorities rename constraint division_umpire_priorities_position_check to season_umpire_priorities_position_check;
alter table division_umpire_priorities rename constraint division_umpire_priorities_pkey to season_umpire_priorities_pkey;
alter table division_teams rename constraint division_teams_team_id_not_null to season_teams_team_id_not_null;
alter table division_teams rename constraint division_teams_team_id_fkey to season_teams_team_id_fkey;
alter table division_teams rename constraint division_teams_division_id_not_null to season_teams_season_id_not_null;
alter table division_teams rename constraint division_teams_division_id_fkey to season_teams_season_id_fkey;
alter table division_teams rename constraint division_teams_pkey to season_teams_pkey;
alter table division_teams rename constraint division_teams_joined_at_not_null to season_teams_joined_at_not_null;
alter table division_teams rename constraint division_teams_active_not_null to season_teams_active_not_null;
alter table division_team_parents rename constraint division_team_parents_team_id_not_null to season_team_parents_team_id_not_null;
alter table division_team_parents rename constraint division_team_parents_team_id_fkey to season_team_parents_team_id_fkey;
alter table division_team_parents rename constraint division_team_parents_division_id_not_null to season_team_parents_season_id_not_null;
alter table division_team_parents rename constraint division_team_parents_division_id_fkey to season_team_parents_season_id_fkey;
alter table division_team_parents rename constraint division_team_parents_pkey to season_team_parents_pkey;
alter table division_team_parents rename constraint division_team_parents_created_at_not_null to season_team_parents_created_at_not_null;
alter table division_team_flags rename constraint division_team_flags_team_id_not_null to season_team_flags_team_id_not_null;
alter table division_team_flags rename constraint division_team_flags_team_id_fkey to season_team_flags_team_id_fkey;
alter table division_team_flags rename constraint division_team_flags_division_id_not_null to season_team_flags_season_id_not_null;
alter table division_team_flags rename constraint division_team_flags_division_id_fkey to season_team_flags_season_id_fkey;
alter table division_team_flags rename constraint division_team_flags_pkey to season_team_flags_pkey;
alter table division_team_flags rename constraint division_team_flags_exhibition_not_null to season_team_flags_exhibition_not_null;
alter table division_schedule_settings rename constraint division_schedule_settings_windows_not_null to season_schedule_settings_windows_not_null;
alter table division_schedule_settings rename constraint division_schedule_settings_updated_at_not_null to season_schedule_settings_updated_at_not_null;
alter table division_schedule_settings rename constraint division_schedule_settings_starts_on_not_null to season_schedule_settings_starts_on_not_null;
alter table division_schedule_settings rename constraint division_schedule_settings_division_id_not_null to season_schedule_settings_season_id_not_null;
alter table division_schedule_settings rename constraint division_schedule_settings_division_id_fkey to season_schedule_settings_season_id_fkey;
alter table division_schedule_settings rename constraint division_schedule_settings_regular_games_not_null to season_schedule_settings_regular_games_not_null;
alter table division_schedule_settings rename constraint division_schedule_settings_regular_games_check to season_schedule_settings_regular_games_check;
alter table division_schedule_settings rename constraint division_schedule_settings_prefer_game_on_not_null to season_schedule_settings_prefer_game_on_not_null;
alter table division_schedule_settings rename constraint division_schedule_settings_prefer_game_on_check to season_schedule_settings_prefer_game_on_check;
alter table division_schedule_settings rename constraint division_schedule_settings_pkey to season_schedule_settings_pkey;
alter table division_schedule_settings rename constraint division_schedule_settings_max_games_on_weekend_not_null to season_schedule_settings_max_games_on_weekend_not_null;
alter table division_schedule_settings rename constraint division_schedule_settings_max_games_on_weekend_check to season_schedule_settings_max_games_on_weekend_check;
alter table division_schedule_settings rename constraint division_schedule_settings_max_games_on_weekdays_not_null to season_schedule_settings_max_games_on_weekdays_not_null;
alter table division_schedule_settings rename constraint division_schedule_settings_max_games_on_weekdays_check to season_schedule_settings_max_games_on_weekdays_check;
alter table division_schedule_settings rename constraint division_schedule_settings_game_minutes_not_null to season_schedule_settings_game_minutes_not_null;
alter table division_schedule_settings rename constraint division_schedule_settings_game_minutes_check to season_schedule_settings_game_minutes_check;
alter table division_schedule_settings rename constraint division_schedule_settings_field_size_not_null to season_schedule_settings_field_size_not_null;
alter table division_schedule_settings rename constraint division_schedule_settings_field_size_check to season_schedule_settings_field_size_check;
alter table division_schedule_settings rename constraint division_schedule_settings_field_ids_not_null to season_schedule_settings_field_ids_not_null;
alter table division_schedule_settings rename constraint division_schedule_settings_exhibition_games_not_null to season_schedule_settings_exhibition_games_not_null;
alter table division_schedule_settings rename constraint division_schedule_settings_exhibition_games_check to season_schedule_settings_exhibition_games_check;
alter table division_schedule_settings rename constraint division_schedule_settings_ends_on_not_null to season_schedule_settings_ends_on_not_null;
alter table division_schedule_settings rename constraint division_schedule_settings_doubleheaders_not_null to season_schedule_settings_doubleheaders_not_null;
alter table division_schedule_settings rename constraint division_schedule_settings_doubleheaders_check to season_schedule_settings_doubleheaders_check;
alter table division_schedule_settings rename constraint division_schedule_settings_dates to season_schedule_settings_dates;
alter table division_schedule_settings rename constraint division_schedule_settings_buffer_minutes_not_null to season_schedule_settings_buffer_minutes_not_null;
alter table division_schedule_settings rename constraint division_schedule_settings_buffer_minutes_check to season_schedule_settings_buffer_minutes_check;
alter table division_schedule_settings rename constraint division_schedule_settings_blackouts_not_null to season_schedule_settings_blackouts_not_null;
alter table division_members rename constraint division_members_user_id_division_id_key to season_members_user_id_season_id_key;
alter table division_members rename constraint division_members_user_id_not_null to season_members_user_id_not_null;
alter table division_members rename constraint division_members_user_id_fkey to season_members_user_id_fkey;
alter table division_members rename constraint division_members_source_not_null to season_members_source_not_null;
alter table division_members rename constraint division_members_source_check to season_members_source_check;
alter table division_members rename constraint division_members_division_id_not_null to season_members_season_id_not_null;
alter table division_members rename constraint division_members_division_id_fkey to season_members_season_id_fkey;
alter table division_members rename constraint division_members_role_not_null to season_members_role_not_null;
alter table division_members rename constraint division_members_role_check to season_members_role_check;
alter table division_members rename constraint division_members_pkey to season_members_pkey;
alter table division_members rename constraint division_members_joined_at_not_null to season_members_joined_at_not_null;
alter table division_members rename constraint division_members_id_not_null to season_members_id_not_null;
alter table schedule_preview_games rename constraint schedule_preview_games_division_id_not_null to schedule_preview_games_season_id_not_null;
alter table schedule_preview_games rename constraint schedule_preview_games_division_id_fkey to schedule_preview_games_season_id_fkey;
alter table league_schedule_setups rename constraint league_schedule_setups_division_ids_not_null to league_schedule_setups_season_ids_not_null;
alter table games rename constraint games_division_id_fkey to games_season_id_fkey;
alter table division_umpire_type_requirements rename column division_id to season_id;
alter table division_umpire_requirements rename column division_id to season_id;
alter table division_umpire_priorities rename column division_id to season_id;
alter table division_teams rename column division_id to season_id;
alter table division_team_parents rename column division_id to season_id;
alter table division_team_flags rename column division_id to season_id;
alter table division_schedule_settings rename column division_id to season_id;
alter table division_members rename column division_id to season_id;
alter table schedule_preview_games rename column division_id to season_id;
alter table league_schedule_setups rename column division_ids to season_ids;
alter table games rename column division_id to season_id;
alter table divisions rename to seasons;
alter table division_umpire_type_requirements rename to season_umpire_type_requirements;
alter table division_umpire_requirements rename to season_umpire_requirements;
alter table division_umpire_priorities rename to season_umpire_priorities;
alter table division_teams rename to season_teams;
alter table division_team_parents rename to season_team_parents;
alter table division_team_flags rename to season_team_flags;
alter table division_schedule_settings rename to season_schedule_settings;
alter table division_members rename to season_members;

alter table chat_conversations add constraint chat_conversations_kind_check CHECK ((kind = ANY (ARRAY['teamStaff'::text, 'teamMembers'::text, 'teamFans'::text, 'seasonStaff'::text, 'seasonAllStaff'::text, 'seasonAnnouncements'::text, 'leagueOrg'::text, 'leagueUmpires'::text, 'dm'::text])));
alter table chat_conversations add constraint chat_conversations_scope_of_kind CHECK (
CASE
    WHEN (kind = 'dm'::text) THEN ((scope_type IS NULL) AND (scope_id IS NULL))
    WHEN (kind ~~ 'team%'::text) THEN ((scope_type = 'team'::text) AND (scope_id IS NOT NULL))
    WHEN (kind ~~ 'season%'::text) THEN ((scope_type = 'season'::text) AND (scope_id IS NOT NULL))
    ELSE ((scope_type = 'league'::text) AND (scope_id IS NOT NULL))
END);
alter table chat_dirty add constraint chat_dirty_scope_type_check CHECK ((scope_type = ANY (ARRAY['team'::text, 'season'::text, 'league'::text, 'user'::text])));
alter table follows add constraint follows_group_type_check CHECK ((group_type = ANY (ARRAY['league'::text, 'season'::text, 'team'::text])));
alter table group_request_sides add constraint group_request_sides_scope_type_check CHECK ((scope_type = ANY (ARRAY['league'::text, 'season'::text, 'team'::text, 'user'::text])));
alter table group_requests add constraint group_requests_sender_scope_type_check CHECK ((sender_scope_type = ANY (ARRAY['league'::text, 'season'::text, 'team'::text])));
alter table invites add constraint invites_scope_type_check CHECK ((scope_type = ANY (ARRAY['league'::text, 'season'::text, 'team'::text])));
alter table scope_roles add constraint admin_roles_scope_type_check CHECK ((scope_type = ANY (ARRAY['league'::text, 'season'::text, 'team'::text])));
alter table seasons add constraint seasons_spectator_access_check CHECK ((spectator_access = ANY (ARRAY['team'::text, 'season'::text])));
alter table teams add constraint teams_custodian_type_check CHECK ((custodian_type = ANY (ARRAY['league'::text, 'season'::text, 'team'::text])));
create trigger chat_dirty_season_members AFTER INSERT OR DELETE ON public.season_members FOR EACH ROW EXECUTE FUNCTION chat_dirty_row('season:season_id');
create trigger chat_dirty_season_members_update AFTER UPDATE ON public.season_members FOR EACH ROW WHEN (((old.season_id IS DISTINCT FROM new.season_id) OR (old.user_id IS DISTINCT FROM new.user_id) OR (old.role IS DISTINCT FROM new.role))) EXECUTE FUNCTION chat_dirty_row('season:season_id');
create trigger chat_dirty_season_teams AFTER INSERT OR DELETE ON public.season_teams FOR EACH ROW EXECUTE FUNCTION chat_dirty_row('season:season_id', 'team:team_id');
create trigger chat_dirty_season_teams_update AFTER UPDATE ON public.season_teams FOR EACH ROW WHEN (((old.season_id IS DISTINCT FROM new.season_id) OR (old.team_id IS DISTINCT FROM new.team_id))) EXECUTE FUNCTION chat_dirty_row('season:season_id', 'team:team_id');
create trigger chat_dirty_seasons AFTER INSERT OR DELETE ON public.seasons FOR EACH ROW EXECUTE FUNCTION chat_dirty_row('season:id');
create trigger chat_dirty_seasons_update AFTER UPDATE ON public.seasons FOR EACH ROW WHEN ((old.league_id IS DISTINCT FROM new.league_id)) EXECUTE FUNCTION chat_dirty_row('season:id');
CREATE OR REPLACE FUNCTION public.creation_check_parents()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
begin
  if exists (
    select 1 from season_team_parents p
    join teams t on t.id = p.team_id join seasons s on s.id = p.season_id
    where t.league_id is distinct from s.league_id
  ) then
    raise exception 'Parent seasons and team must share their league'
      using errcode = '23514';
  end if;
  if exists (
    select p.team_id from season_team_parents p join seasons s on s.id = p.season_id
    group by p.team_id having count(*) > 1 and bool_or(s.league_id is null)
  ) then
    raise exception 'Multiple parent seasons require one non-null league'
      using errcode = '23514';
  end if;
  return null;
end $function$
;

do $modes$
declare
  saved record;
  enabled_sql text;
begin
  for saved in select * from pg_temp.chat_trigger_modes loop
    enabled_sql := case saved.enabled when 'O' then 'enable' when 'D' then 'disable'
      when 'R' then 'enable replica' when 'A' then 'enable always' end;
    if enabled_sql is null then
      raise exception 'Unexpected mode of trigger %', saved.name;
    end if;
    execute format('alter table %I %s trigger %I', saved.table_name, enabled_sql, saved.name);
  end loop;
end $modes$;
drop table pg_temp.chat_trigger_modes;
`
}

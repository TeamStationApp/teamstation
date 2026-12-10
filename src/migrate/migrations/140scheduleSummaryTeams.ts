import type { Migration } from '../runner'

export const migration140ScheduleSummaryTeams: Migration = {
  name: '140scheduleSummaryTeams',
  up: `
create table pending_schedule_summary_teams (
  season_id text not null references seasons(id) on delete cascade,
  team_id text not null references teams(id) on delete cascade,
  primary key (season_id, team_id)
);
insert into pending_schedule_summary_teams (season_id, team_id)
select distinct g.season_id, side.team_id from games g
cross join lateral (values (g.home_team_id), (g.away_team_id)) side(team_id)
left join season_schedule_sends s on s.season_id = g.season_id
where g.season_id is not null and g.cancellation_reason = 'cleared'
  and (s.sent_at is null or g.updated_at >= s.sent_at);
`,
  down: 'drop table pending_schedule_summary_teams;'
}

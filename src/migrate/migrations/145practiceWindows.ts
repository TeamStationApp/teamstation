import type { Migration } from '../runner'

/**
 * A division's practice length, same day and sharing move onto each of its
 * practice date windows, the elements of `blocks`, and the division gains its
 * teams' preferred practice times. `down` gives the division back its first
 * window's values, or the defaults when it has none, and takes them off the
 * windows; the preferred times go.
 */
export const migration145PracticeWindows: Migration = {
  name: '145practiceWindows',
  up: `
update division_practice_settings set blocks = (
  select jsonb_agg(
    listed.block || jsonb_build_object(
      'practiceMinutes', practice_minutes,
      'sameSlot', same_slot,
      'shareTeams', share_teams
    ) order by listed.place
  )
  from jsonb_array_elements(blocks) with ordinality as listed (block, place)
) where jsonb_array_length(blocks) > 0;
alter table division_practice_settings
  drop column practice_minutes,
  drop column same_slot,
  drop column share_teams,
  add column team_preferences jsonb not null default '{}';
`,
  down: `
alter table division_practice_settings
  add column practice_minutes integer not null default 90 check (practice_minutes between 30 and 240 and practice_minutes % 30 = 0),
  add column same_slot boolean not null default true,
  add column share_teams smallint not null default 0 check (share_teams between 0 and 4),
  drop column team_preferences;
update division_practice_settings set
  practice_minutes = coalesce((blocks -> 0 ->> 'practiceMinutes')::integer, 90),
  same_slot = coalesce((blocks -> 0 ->> 'sameSlot')::boolean, true),
  share_teams = coalesce((blocks -> 0 ->> 'shareTeams')::smallint, 0),
  blocks = (
    select jsonb_agg(
      listed.block - 'practiceMinutes' - 'sameSlot' - 'shareTeams'
      order by listed.place
    )
    from jsonb_array_elements(blocks) with ordinality as listed (block, place)
  )
where jsonb_array_length(blocks) > 0;
`
}

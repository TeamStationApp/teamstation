import type { Migration } from '../runner'

/**
 * No date windows is stored as an empty list, which means open all day,
 * every day. Until now a venue saved with no hours held one undated window
 * with every day off, which closes every date, and a field that took its
 * venue's hours as its own copied it; both now hold the empty list, and a
 * new venue starts with it. Any other window with every day off still
 * closes its dates, so only that exact window is rewritten.
 *
 * The rollback writes the window back where the list is empty, built from
 * the row's weekly hours as the windows were first filled in (none for a
 * field with no hours), so the windows still match the hours a rollback of
 * those reads.
 */
export const migration142OpenByDefault: Migration = {
  name: '142openByDefault',
  up: `
alter table venues alter column default_windows set default '[]';
update venues set default_windows = '[]'
where default_windows = '[{"from":"0001-01-01","hours":[]}]'::jsonb;
update venue_fields set windows = '[]'
where windows = '[{"from":"0001-01-01","hours":[]}]'::jsonb;
`,
  down: `
update venue_fields
set windows = case when hours is null then null else jsonb_build_array(jsonb_build_object('from', '0001-01-01', 'hours', hours)) end
where windows = '[]'::jsonb;
update venues
set default_windows = jsonb_build_array(jsonb_build_object('from', '0001-01-01', 'hours', default_hours))
where default_windows = '[]'::jsonb;
alter table venues alter column default_windows set default '[{"from":"0001-01-01","hours":[]}]';
`
}

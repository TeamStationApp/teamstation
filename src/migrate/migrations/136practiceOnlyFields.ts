import type { Migration } from '../runner'

const allowedSizes =
  "array['T-ball','46/60 MP','46/60','50/70','55/80','60/90']"

export const migration136PracticeOnlyFields: Migration = {
  name: '136practiceOnlyFields',
  up: `
alter table venue_fields drop constraint venue_fields_sizes_check,
  add constraint venue_fields_sizes_check check (sizes <@ ${allowedSizes});
`,
  down: `
lock table venue_fields in access exclusive mode;
do $refuse$ begin
  if exists (select 1 from venue_fields where cardinality(sizes) = 0) then
    raise exception 'Practice-only fields exist. Give them a game size before rolling back.';
  end if;
end $refuse$;
alter table venue_fields drop constraint venue_fields_sizes_check,
  add constraint venue_fields_sizes_check check (cardinality(sizes) > 0 and sizes <@ ${allowedSizes});
`
}

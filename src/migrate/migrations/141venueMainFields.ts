import type { Migration } from '../runner'

/**
 * Every venue has a field, so every game and practice names one: a venue
 * with no live field gets a sizeless `Main field`, which takes the venue's
 * point, hours and blackouts as any field without its own does.
 *
 * The rollback removes only the `Main field`s this migration made that nothing
 * points at: still the venue's only live field, still sizeless, used by no
 * game or practice and named in no league's or season's field list. One that
 * is used stays, so a booking never loses its field. A field this migration
 * made has its record's `applied_at` as its `created_at`, since the runner
 * writes both in one transaction and `now()` is that transaction's start, so a
 * `Main field` a venue had before it, or was given after it, stays.
 */
export const migration141VenueMainFields: Migration = {
  name: '141venueMainFields',
  up: `
insert into venue_fields (id, venue_id, name, sizes)
select ts_make_id('fld'), v.id, 'Main field', '{}' from venues v
where not exists (
  select 1 from venue_fields f where f.venue_id = v.id and f.deleted_at is null
);
`,
  down: `
delete from venue_fields f
where f.name = 'Main field' and cardinality(f.sizes) = 0 and f.deleted_at is null
  and f.created_at = (
    select applied_at from schema_migrations where name = '141venueMainFields'
  )
  and not exists (
    select 1 from venue_fields o
    where o.venue_id = f.venue_id and o.id <> f.id and o.deleted_at is null
  )
  and not exists (select 1 from games g where g.field_id = f.id)
  and not exists (select 1 from team_events e where e.field_id = f.id)
  and not exists (
    select 1 from league_schedule_setups s
    where f.id = any(s.field_ids) or f.id = any(s.added_field_ids)
  )
  and not exists (
    select 1 from season_schedule_settings s where f.id = any(s.field_ids)
  )
  and not exists (
    select 1 from season_practice_settings s where f.id = any(s.field_ids)
  );
`
}

import type { Migration } from '../runner'

/**
 * What a change Tess proposed holds only until it ends: a one-time code, an
 * API key, or a whole game's plays. `clears` marks a change whose body still
 * holds one, and the partial index finds the marked ones past their time
 * without reading the rest. `plays` counts the plays of a whole game's body,
 * so a change is shown without reading it, and those of an attached file, so
 * the file is known for a game's without reading it either.
 *
 * On the way down a marked change loses its body, so one still waiting
 * expires: the older app would offer to run it.
 */
export const migration146TessClearing: Migration = {
  name: '146tessClearing',
  up: `
alter table tess_attachments add column plays integer;
alter table tess_changes add column plays integer;
alter table tess_changes add column clears boolean not null default false;
create index tess_changes_clears on tess_changes (expires_at) where clears;
`,
  down: `
update tess_changes set
  body = null,
  status = case status when 'pending' then 'expired' else status end
  where clears;
drop index tess_changes_clears;
alter table tess_changes drop column clears;
alter table tess_changes drop column plays;
alter table tess_attachments drop column plays;
`
}

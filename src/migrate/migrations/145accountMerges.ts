import type { Migration } from '../runner'

/**
 * Merging another account into one's own through the API: the code mailed to
 * the other account's address has a purpose of its own, so a sign-in code
 * never merges and a merge code never signs in.
 *
 * The indexes find the games a merge must check without reading every game.
 * Those naming a person among their guests or left-out players are found by
 * the lists themselves, written straight to their index: a list of entries
 * still to be added would be read by every lookup. The games not yet final, whose current play or
 * pregame may name anybody, are few; no pitch changes a column `games_open`
 * holds, so scoring does not maintain it.
 */
export const migration145AccountMerges: Migration = {
  name: '145accountMerges',
  up: `
alter table email_codes drop constraint email_codes_purpose_check;
alter table email_codes add constraint email_codes_purpose_check
  check (purpose in ('login', 'verify', 'reset', 'merge'));
create index games_guests on games using gin (guests) with (fastupdate = off);
create index games_unrostered on games using gin (unrostered) with (fastupdate = off);
create index games_open on games (status) where status <> 'final';
`,
  down: `
drop index games_open;
drop index games_unrostered;
drop index games_guests;
delete from email_codes where purpose = 'merge';
alter table email_codes drop constraint email_codes_purpose_check;
alter table email_codes add constraint email_codes_purpose_check
  check (purpose in ('login', 'verify', 'reset'));
`
}

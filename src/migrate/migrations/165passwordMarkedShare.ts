import type { Migration } from '../runner'

/**
 * Drops the kept share of password records marked canonical. Sign-in
 * handshakes no longer say whether a record is marked, so nothing reads it.
 * It was only ever a count, so `down` has nothing to put back.
 */
export const migration165PasswordMarkedShare: Migration = {
  name: '165passwordMarkedShare',
  up: `
delete from system_settings where key = 'password.markedShare';
`,
  down: `
select 1;
`
}

import type { Migration } from '../runner'

/** Resume a partially read registration file after its original message was summarized. */
export const migration136TessRegistrationPages: Migration = {
  name: '136tessRegistrationPages',
  up: `
alter table tess_attachments
  add column registration_next_offset integer check (registration_next_offset >= 0),
  add column registration_read_at timestamptz;
`,
  down: `
alter table tess_attachments drop column registration_next_offset, drop column registration_read_at;
`
}

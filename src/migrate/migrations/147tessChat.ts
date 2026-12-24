import type { Migration } from '../runner'

/**
 * What Tess asks the person's open app to do with their chats, whose keys
 * never leave their device. An ask waits for one answer, until `expires_at`:
 * `box` is that answer, sealed to a key only the turn that asked holds in
 * memory, so nothing of a chat can be read from the row. The turn deletes it
 * as it takes the answer, and a sweep deletes what is left behind.
 *
 * A change of `kind` `chat` is run by the app rather than sent to the API.
 * `after_chat` marks a change to the API proposed once a chat had been read
 * in the same turn: its body may quote a message, so it goes, and the
 * server's answer with it, when the change ends.
 */
export const migration147TessChat: Migration = {
  name: '147tessChat',
  up: `
create table tess_chat_asks (
  id uuid primary key,
  user_id text not null references users(id) on delete cascade,
  turn uuid not null,
  expires_at timestamptz not null,
  outcome text,
  box bytea,
  constraint tess_chat_asks_box check (box is null or outcome is not null)
);
create index tess_chat_asks_user on tess_chat_asks (user_id);
create index tess_chat_asks_expires on tess_chat_asks (expires_at);
alter table tess_changes add column kind text not null default 'api'
  constraint tess_changes_kind check (kind in ('api','chat'));
alter table tess_changes add column after_chat boolean not null default false;
`,
  down: `
delete from tess_changes where kind = 'chat';
update tess_changes set
  body = null,
  result = null,
  clears = false,
  status = case status when 'pending' then 'expired' else status end
  where after_chat;
alter table tess_changes drop column after_chat;
alter table tess_changes drop column kind;
drop table tess_chat_asks;
`
}

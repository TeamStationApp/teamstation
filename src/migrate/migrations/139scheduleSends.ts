import type { Migration } from '../runner'

export const migration139ScheduleSends: Migration = {
  name: '139scheduleSends',
  up: `
alter table group_requests add column held boolean not null default false;
create index group_requests_held_sender on group_requests(sender_scope_type,sender_scope_id) where held;
create table season_schedule_sends (
  season_id text primary key references seasons(id) on delete cascade,
  changed_at timestamptz,
  sent_at timestamptz
);
`,
  down: `
do $refuse$ begin
  if exists (select 1 from group_requests where held and status='pending') then
    raise exception 'Send or clear held schedule requests before rolling this back';
  end if;
end $refuse$;
drop table season_schedule_sends;
alter table group_requests drop column held;
`
}

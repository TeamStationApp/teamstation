import type { Migration } from '../runner'

/**
 * Lets one transaction hold back the bell's row-by-row notice
 * (`130refreshNotices`) when it writes many requests, request sides or
 * notification events, and tell the people and scopes they touch once
 * (`holdingBadgeNotices`). Every other writer leaves the setting unset, so
 * each row tells as it always has. `create or replace` so the tables' locks
 * stay ones that readers pass.
 */
export const migration133BadgeNoticesHold: Migration = {
  name: '133badgeNoticesHold',
  up: `
create or replace trigger notification_events_user_notices
after insert or update or delete on notification_events
for each row
when (current_setting('teamstation.badge_notices_held', true) is distinct from 'on')
execute function notification_events_user_notices();

create or replace trigger group_requests_user_notices
after insert or update or delete on group_requests
for each row
when (current_setting('teamstation.badge_notices_held', true) is distinct from 'on')
execute function group_requests_user_notices();

create or replace trigger group_request_sides_user_notices
after insert or update or delete on group_request_sides
for each row
when (current_setting('teamstation.badge_notices_held', true) is distinct from 'on')
execute function group_request_sides_user_notices();
`,
  down: `
create or replace trigger group_request_sides_user_notices
after insert or update or delete on group_request_sides
for each row execute function group_request_sides_user_notices();

create or replace trigger group_requests_user_notices
after insert or update or delete on group_requests
for each row execute function group_requests_user_notices();

create or replace trigger notification_events_user_notices
after insert or update or delete on notification_events
for each row execute function notification_events_user_notices();
`
}

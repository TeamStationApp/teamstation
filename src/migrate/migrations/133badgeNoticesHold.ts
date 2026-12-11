import type { Migration } from '../runner'

/**
 * Lets one transaction hold back the bell's row-by-row notice
 * (`130refreshNotices`) when it writes many requests, request sides or
 * notification events, and tell the people and scopes they touch once
 * (`holdingBadgeNotices`): each of the three trigger functions first returns
 * when `teamstation.badge_notices_held` is 'on'. Unset, empty or 'off', every
 * row tells as it always has.
 *
 * It replaces the functions, not the triggers: replacing a function takes no
 * lock on the tables, so the migration never waits on, or deadlocks with, a
 * request being written, whichever order that writer locks the tables in
 * (creating a request writes group_requests first, deciding one writes
 * notification_events first). Down puts back `130refreshNotices`'s bodies.
 */
export const migration133BadgeNoticesHold: Migration = {
  name: '133badgeNoticesHold',
  up: `
create or replace function group_requests_user_notices() returns trigger
language plpgsql as $$
begin
  if current_setting('teamstation.badge_notices_held', true) = 'on' then
    return null;
  end if;
  if tg_op = 'DELETE' then
    perform pg_notify('user_notices', json_build_object(
      't', 'badge', 'u', array[old.sender_id::text]
    )::text);
  else
    perform request_badge_notice(new.id);
  end if;
  return null;
end
$$;

create or replace function group_request_sides_user_notices() returns trigger
language plpgsql as $$
begin
  if current_setting('teamstation.badge_notices_held', true) = 'on' then
    return null;
  end if;
  if tg_op <> 'INSERT' then
    perform pg_notify('user_notices', json_build_object(
      't', 'badge', 's', json_build_array(
        json_build_array(old.scope_type, old.scope_id))
    )::text);
  end if;
  if tg_op <> 'DELETE' then
    perform request_badge_notice(new.request_id);
  end if;
  return null;
end
$$;

create or replace function notification_events_user_notices() returns trigger
language plpgsql as $$
begin
  if current_setting('teamstation.badge_notices_held', true) = 'on' then
    return null;
  end if;
  if tg_op <> 'INSERT' then
    perform notify_users('badge', old.recorded_recipients);
  end if;
  if tg_op <> 'DELETE' then
    perform notify_users('badge', new.recorded_recipients);
  end if;
  return null;
end
$$;
`,
  down: `
create or replace function group_requests_user_notices() returns trigger
language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    perform pg_notify('user_notices', json_build_object(
      't', 'badge', 'u', array[old.sender_id::text]
    )::text);
  else
    perform request_badge_notice(new.id);
  end if;
  return null;
end
$$;

create or replace function group_request_sides_user_notices() returns trigger
language plpgsql as $$
begin
  if tg_op <> 'INSERT' then
    perform pg_notify('user_notices', json_build_object(
      't', 'badge', 's', json_build_array(
        json_build_array(old.scope_type, old.scope_id))
    )::text);
  end if;
  if tg_op <> 'DELETE' then
    perform request_badge_notice(new.request_id);
  end if;
  return null;
end
$$;

create or replace function notification_events_user_notices() returns trigger
language plpgsql as $$
begin
  if tg_op <> 'INSERT' then
    perform notify_users('badge', old.recorded_recipients);
  end if;
  if tg_op <> 'DELETE' then
    perform notify_users('badge', new.recorded_recipients);
  end if;
  return null;
end
$$;
`
}

import type { Migration } from '../runner'

/**
 * Invites to one game, and what stops somebody guessing one.
 *
 * A code is six characters that keep their case, good for anybody until it
 * expires, and a redemption row says who used it. It goes with its game,
 * found by index, and a redemption with its account.
 *
 * An account's incorrect codes are counted by their rows, each code once, so
 * the same one sent again counts nothing. `wait_until` is when the account may
 * send another, and its row is what one attempt at a time locks.
 */
export const migration167GameInvites: Migration = {
  name: '167gameInvites',
  up: `
create table game_invites (
  code text primary key,
  game_id text not null references games(id) on delete cascade,
  created_by text references users(id) on delete set null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);
create index game_invites_game on game_invites (game_id);

create table game_invite_redemptions (
  code text not null references game_invites(code) on delete cascade,
  user_id text not null references users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (code, user_id)
);
create index game_invite_redemptions_user on game_invite_redemptions (user_id);

create table invite_code_attempts (
  user_id text primary key references users(id) on delete cascade,
  wait_until timestamptz
);

create table incorrect_invite_codes (
  user_id text not null references users(id) on delete cascade,
  code text not null,
  created_at timestamptz not null default now(),
  primary key (user_id, code)
);
`,
  down: `
drop table incorrect_invite_codes;
drop table invite_code_attempts;
drop table game_invite_redemptions;
drop table game_invites;
`
}

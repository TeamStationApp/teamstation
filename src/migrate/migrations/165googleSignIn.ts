import type { Migration } from '../runner'

/**
 * Sign in with Google. `google_links` ties a Google account to a person: one
 * person may hold several, and `subject`, Google's own id for the account,
 * never changes, where `email` is only what Google last gave it. A merge
 * leaves a link on the row that made it, as it leaves an address, so a link
 * goes with its own row.
 *
 * `google_sign_ins` holds one row per attempt, for the ten minutes it may
 * take. The secrets the browser or app holds are kept as hashes. `subject`,
 * `email` and `name` are what Google said, once it has: nothing else it says
 * is stored. Each start deletes the expired rows through the `expires_at`
 * index.
 */
export const migration165GoogleSignIn: Migration = {
  name: '165googleSignIn',
  up: `
create table google_links (
  id text primary key,
  user_id text not null references users (id) on delete cascade,
  subject text not null unique,
  email text not null,
  created_at timestamptz not null default now(),
  last_used_at timestamptz not null default now()
);
create index google_links_user on google_links (user_id);
create table google_sign_ins (
  id text primary key,
  state_hash text not null unique,
  client_secret_hash text not null,
  code_verifier text not null,
  nonce text not null,
  platform text not null check (platform in ('web', 'ios', 'android')),
  return_scheme text,
  next_path text,
  return_code_hash text,
  subject text,
  email text,
  name text,
  created_at timestamptz not null default now(),
  returned_at timestamptz,
  consumed_at timestamptz,
  expires_at timestamptz not null
);
create index google_sign_ins_expiry on google_sign_ins (expires_at);
`,
  down: `
drop table google_sign_ins;
drop table google_links;
`
}

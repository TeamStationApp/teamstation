import type { PoolClient } from 'pg'

import type { Migration } from '../runner'

/** How long `cutOver` keeps asking for its lock before the migration fails. */
const LOCK_WAIT_MS = 30_000
/** How long it waits between two asks. */
const LOCK_RETRY_MS = 50
/** How long `settle` may hold that lock. */
const LOCK_HELD_MS = 1000

const PERSON_BASE =
  "ts_slug_base('user', u.display_name, u.first_name, u.last_name)"

/**
 * Gives a slug to every team, and every person who is not deleted, that has
 * none, and answers how many collided and still have none.
 */
const MINT_MISSING = `
with missing as materialized (
  select u.id as user_id, null as team_id, ${PERSON_BASE} as base
    from users u
   where u.deleted_at is null
     and not exists (select 1 from slugs s where s.user_id = u.id)
  union all
  select null, t.id, ts_slug_base('team', t.name)
    from teams t
   where not exists (select 1 from slugs s where s.team_id = t.id)
), minted as (
  insert into slugs (slug, user_id, team_id)
  select ts_slug_draw(base), user_id, team_id from missing
  on conflict (slug) do nothing
  returning 1
)
select ((select count(*) from missing) - (select count(*) from minted))::int
  as "left"`

async function mintMissing(
  query: (text: string) => Promise<{ rows: Array<{ left: number }> }>
): Promise<void> {
  for (;;) {
    const { rows } = await query(MINT_MISSING)
    if (rows[0].left === 0) return
  }
}

/**
 * Gives every row there is its slug. `slugs` has no foreign key yet, so the
 * inserts check none and lock no row of `users` or `teams`: the server goes
 * on writing both, and `settle` puts right what it changes meanwhile.
 */
export async function fill(client: PoolClient): Promise<void> {
  // Compiling the statements here and in `settle` takes longer than they do.
  await client.query('set local jit = off')
  await mintMissing(async text => await client.query(text))
  await client.query('analyze slugs')
}

/**
 * Takes the lock that keeps every other session from writing `users` and
 * `teams` until the commit, and answers when it was asked for
 * (`performance.now()`), which is where `settle`'s second starts.
 *
 * It never queues (`nowait`), because every write behind a queued lock waits
 * too: refused, it lets go and asks again, for up to `waitMs`. It is granted
 * only when no open transaction has written to either table, so `settle` sees
 * every earlier write, and it lets reads and row locks go on, so no
 * transaction that already locked its rows can deadlock with it.
 */
export async function cutOver(
  client: PoolClient,
  waitMs = LOCK_WAIT_MS
): Promise<number> {
  const deadline = performance.now() + waitMs
  await client.query('savepoint slugs_cut_over')
  for (;;) {
    const askedAt = performance.now()
    try {
      await client.query(
        'lock table users, teams in share row exclusive mode nowait'
      )
      await client.query('release savepoint slugs_cut_over')
      return askedAt
    } catch (error) {
      // lock_not_available
      if ((error as { code?: string }).code !== '55P03') throw error
      await client.query('rollback to savepoint slugs_cut_over')
      if (performance.now() >= deadline)
        throw new Error(
          `users and teams were being written to for ${waitMs} ms: run the migration again`
        )
    }
    await new Promise(resolve => setTimeout(resolve, LOCK_RETRY_MS))
  }
}

/**
 * Under `cutOver`'s lock, puts right what changed since `fill` read it, then
 * makes the triggers and foreign keys that keep the table right from the
 * commit on. Each statement gets what is left of `heldMs` since `lockedAt`,
 * so a write waiting for the lock never waits longer: past it this throws,
 * and the runner rolls the whole migration back.
 */
export async function settle(
  client: PoolClient,
  lockedAt: number,
  heldMs = LOCK_HELD_MS
): Promise<void> {
  const limit = async (): Promise<void> => {
    const left = Math.floor(lockedAt + heldMs - performance.now())
    if (left < 1)
      throw new Error(
        `the lock on users and teams was held for ${heldMs} ms: run the migration again`
      )
    await client.query(`set local statement_timeout = ${left}`)
  }
  const query = async (
    text: string
  ): Promise<{ rows: Array<{ left: number }> }> => {
    await limit()
    return await client.query(text)
  }
  // Gone, or deleted by its owner.
  await query(`
    delete from slugs s
     where (s.user_id is not null and not exists (
             select 1 from users u
              where u.id = s.user_id and u.deleted_at is null))
        or (s.team_id is not null and not exists (
             select 1 from teams t where t.id = s.team_id))`)
  // Made from the signup placeholder, for a person who has a name now. The
  // names are read as they are: working out each base would take too long.
  await query(`
    delete from slugs s using users u
     where u.id = s.user_id
       and split_part(s.slug, '-', 1) = ts_slug_base('user', 'New account')
       and not ts_slug_unnamed(u.display_name, u.first_name, u.last_name)`)
  await mintMissing(query)
  await query(`
    create trigger users_slug_inserted after insert on users
      for each row execute function ts_user_slug()`)
  await query(`
    create trigger users_slug_updated
      after update of display_name, first_name, last_name, deleted_at on users
      for each row execute function ts_user_slug()`)
  await query(`
    create trigger teams_slug_inserted after insert on teams
      for each row execute function ts_team_slug()`)
  await query(`
    alter table slugs
      add constraint slugs_user_id_fkey
        foreign key (user_id) references users(id) on delete cascade,
      add constraint slugs_team_id_fkey
        foreign key (team_id) references teams(id) on delete cascade`)
  // What is left covers the runner's own last statement too.
  await limit()
}

/**
 * Every team and every person who is not deleted has one slug, unique across
 * both: `moob-7k2q9xwd` for Mookie Betts, `sandiego-4f8m` for San Diego
 * Padres. `slugOf` in `common/slug.ts` reads the same format.
 *
 * - The base is the first 3 characters of a person's first name and the first
 *   of their last name, never a whole longer name: anybody who may open a
 *   person's page reads the slug, whatever name privacy shows them. Without
 *   either name it is the same from the first and last words of
 *   `display_name`. A team's is its first word, and its second too when the
 *   first has fewer than 5 characters.
 * - The suffix is random, from 34 characters (no `l` or `o`), and longer the
 *   shorter the base is.
 *
 * Triggers mint and remove slugs, so every code path, fixture and older
 * server that writes the two tables keeps them right. A rename keeps the
 * slug, except the first one away from the signup placeholder `New account`.
 *
 * `up` locks neither table and `steps` locks both only at its end, briefly,
 * because the old server goes on serving while this runs.
 */
export const migration160Slugs: Migration = {
  name: '160slugs',
  up: `
create table slugs (
  slug text primary key,
  user_id text unique,
  team_id text unique,
  created_at timestamptz not null default now(),
  constraint slugs_one_owner check (num_nonnulls(user_id, team_id) = 1)
);

create function ts_slug_word(word text) returns text
language sql immutable parallel safe as $$
  select regexp_replace(ts_name_fold(word), '[^a-z0-9]', '', 'g')
$$;

create function ts_slug_base(
  kind text, name text, first_name text default null, last_name text default null
) returns text
language plpgsql immutable parallel safe as $base$
declare words text[]; base text; first text; last text;
begin
  select coalesce(array_agg(word order by place), '{}') into words
    from (
      select ts_slug_word(part) as word, place
        from regexp_split_to_table(ts_name_fold(name), '\\s+')
          with ordinality as parts(part, place)
    ) cleaned
   where word <> '';
  if kind = 'team' then
    base := coalesce(words[1], '');
    if length(base) < 5 then base := base || coalesce(words[2], ''); end if;
    return left(coalesce(nullif(base, ''), 'team'), 30);
  end if;
  first := ts_slug_word(first_name);
  last := ts_slug_word(last_name);
  if first = '' and last = '' then
    first := coalesce(words[1], '');
    if cardinality(words) > 1 then last := words[cardinality(words)]; end if;
  end if;
  return coalesce(nullif(left(first, 3) || left(last, 1), ''), 'player');
end
$base$;

create function ts_slug_suffix(size int) returns text
language plpgsql volatile as $suffix$
declare
  alphabet constant text := 'abcdefghijkmnpqrstuvwxyz0123456789';
  suffix text := ''; bytes bytea; i int;
begin
  while length(suffix) < size loop
    bytes := gen_random_bytes(size - length(suffix));
    for i in 0..length(bytes) - 1 loop
      -- 238 is 7 times 34: a byte above it would favour some characters.
      if get_byte(bytes, i) < 238 then
        suffix := suffix || substr(alphabet, get_byte(bytes, i) % 34 + 1, 1);
      end if;
    end loop;
  end loop;
  return suffix;
end
$suffix$;

create function ts_slug_draw(base text) returns text
language sql volatile as $$
  select base || '-' || ts_slug_suffix(greatest(4, 12 - length(base)))
$$;

create function ts_mint_slug(kind text, id text, base text) returns void
language plpgsql volatile as $mint$
begin
  loop
    insert into slugs (slug, user_id, team_id)
    values (
      ts_slug_draw(base),
      case when kind = 'user' then id end,
      case when kind = 'team' then id end
    )
    on conflict (slug) do nothing;
    exit when found;
  end loop;
end
$mint$;

create function ts_slug_unnamed(name text, first_name text, last_name text)
returns boolean
language sql immutable parallel safe as $$
  select name = 'New account'
     and coalesce(first_name, '') = '' and coalesce(last_name, '') = ''
$$;

create function ts_user_slug() returns trigger
language plpgsql as $user$
begin
  -- Before the names: an account deleted before it was named sets both, and
  -- a deleted person has no slug, which would hold letters of their name.
  if new.deleted_at is not null then
    delete from slugs where user_id = new.id;
    return null;
  end if;
  if tg_op = 'UPDATE' then
    if old.deleted_at is not null
      or not ts_slug_unnamed(old.display_name, old.first_name, old.last_name)
      or ts_slug_unnamed(new.display_name, new.first_name, new.last_name)
    then
      return null;
    end if;
    delete from slugs where user_id = new.id;
  end if;
  perform ts_mint_slug('user', new.id,
    ts_slug_base('user', new.display_name, new.first_name, new.last_name));
  return null;
end
$user$;

create function ts_team_slug() returns trigger
language plpgsql as $team$
begin
  perform ts_mint_slug('team', new.id, ts_slug_base('team', new.name));
  return null;
end
$team$;
`,
  steps: async client => {
    await fill(client)
    await settle(client, await cutOver(client))
  },
  down: `
drop trigger teams_slug_inserted on teams;
drop trigger users_slug_updated on users;
drop trigger users_slug_inserted on users;
drop function ts_team_slug();
drop function ts_user_slug();
drop function ts_slug_unnamed(text, text, text);
drop function ts_mint_slug(text, text, text);
drop function ts_slug_draw(text);
drop function ts_slug_suffix(int);
drop function ts_slug_base(text, text, text, text);
drop function ts_slug_word(text);
drop table slugs;
`
}

// A dump world on a pool stack: the committed `pg_dump -Fc` file
// (`e2e/fixtures/dumps/<world>.dump` in the TeamStation checkout) restored
// into the stack's own Postgres by `pg_restore` on the droplet, then the
// ref's migrations run forward, before the scenario starts. The stack's
// services are stopped while its database is replaced, and started again
// after. Over mason ssh as root on the stack's machine, the script on stdin.
import { existsSync } from 'node:fs'
import { join } from 'node:path'

import { remote } from '../mason/remote.mjs'
import { Blocked } from '../secrets.mjs'
import { API_PORT, FAULT_PORT, PG_PORT, SERVER, shellQuote } from './pool.mjs'

export const DUMPS = join('e2e', 'fixtures', 'dumps')

/** The dump file of each of the spec's fixtures that is a dump world, by world. */
export function dumpWorlds(checkout, fixtures) {
  return fixtures
    .map(world => ({ world, file: join(checkout, DUMPS, `${world}.dump`) }))
    .filter(row => existsSync(row.file))
}

/** The database role the stack's handle connects as. */
export function roleOf(handle) {
  const role = /^postgres(?:ql)?:\/\/([^:@/]+)[:@]/.exec(
    String(handle.databaseUrl ?? '')
  )?.[1]
  if (role == null)
    throw new Blocked(`stack ${handle.id} names no database role`)
  return decodeURIComponent(role)
}

/** What root runs on the droplet to replace the database with the dump at `path` and migrate it. */
export function restoreScript({ role, path, world }) {
  const readable = `/var/lib/postgresql/${world}.dump`
  const units = 'teamstation-e2e-faults teamstation-ingest teamstation'
  return `set -euo pipefail
export PATH=/opt/node/bin:$PATH
step() { printf '== %s\\n' "$*"; }
step "stopping the stack's services"
systemctl stop ${units} 2>/dev/null || true
step "pg_restore ${world}"
runuser -u postgres -- psql -X -q -p ${PG_PORT} -v ON_ERROR_STOP=1 <<'SQL'
drop database if exists teamstation with (force);
create database teamstation owner ${role};
\\c teamstation
create extension if not exists pg_trgm;
create extension if not exists pgcrypto;
create extension if not exists citext;
SQL
# Postgres reads the dump from its own home: root's is closed to it.
install -o postgres -g postgres -m 0600 ${shellQuote(path)} ${shellQuote(readable)}
rm -f ${shellQuote(path)}
runuser -u postgres -- pg_restore -p ${PG_PORT} --dbname teamstation --no-owner --no-privileges --no-comments --role ${role} --exit-on-error ${shellQuote(readable)}
rm -f ${shellQuote(readable)}
step "migrations"
cd ${SERVER.app}
runuser -u teamstation -- env "PATH=$PATH" npm run -s migrate -- up
step "starting the stack's services"
systemctl start teamstation teamstation-ingest
if systemctl cat teamstation-e2e-faults >/dev/null 2>&1; then systemctl start teamstation-e2e-faults; fi
for i in $(seq 1 90); do
  curl -fsS --max-time 3 http://127.0.0.1:${API_PORT}/api/v1/health >/dev/null 2>&1 && break
  [ "$i" = 90 ] && { echo "the API did not come back" >&2; journalctl -u teamstation -n 30 --no-pager >&2; exit 1; }
  sleep 2
done
if systemctl cat teamstation-e2e-faults >/dev/null 2>&1; then
  for i in $(seq 1 60); do curl -fsS --max-time 3 http://127.0.0.1:${FAULT_PORT}/__e2e/health >/dev/null 2>&1 && break; sleep 2; done
fi
step "restored ${world}"
`
}

/** How long copying one dump, or restoring it, may take before `mason` is ended and the restore blocks. */
export const RESTORE_TIMEOUT_MS = 30 * 60_000

/**
 * Restores each dump world of the spec on the stack, in order; blocks
 * naming the world when a restore or its migrations fail, or when its copy
 * or its restore is still running after `timeoutMs`, and before the next
 * world once `signal` (the run's abandon signal) is aborted. `remoteFor(id)`
 * is the pool context's, asked with the key the stack was made with; by
 * default, `mason ssh` and `mason scp` through `exec` under the run's Mason
 * `homes` (none given: refused, never ~/.mason).
 */
export async function restoreWorlds(
  handle,
  worlds,
  {
    exec,
    homes,
    remoteFor = machine => remote(machine, { exec, homes }),
    say = () => {},
    timeoutMs = RESTORE_TIMEOUT_MS,
    signal
  }
) {
  if (worlds.length === 0) return []
  if (handle.machine == null)
    throw new Blocked(
      `stack ${handle.id} names no Mason machine to restore ${worlds[0].world} on`
    )
  const host = remoteFor(handle.machine)
  const role = roleOf(handle)
  const done = []
  for (const { world, file } of worlds) {
    // A run the sweep abandoned restores no further world: the stack is no longer its own.
    if (signal?.aborted)
      throw new Blocked(
        `could not restore ${world}: ${signal.reason?.message ?? 'the run was abandoned'}`
      )
    const path = `/root/${world}.dump`
    say(
      `restoring the dump world ${world} on ${handle.id}: pg_restore, then the migrations`
    )
    const sent = await host.copyTo(file, path, { timeoutMs })
    if (sent.code !== 0)
      throw new Blocked(
        `could not restore ${world}: copying the dump failed: ${sent.stderr.trim()}`
      )
    const ran = await host.ssh(
      'bash -s',
      restoreScript({ role, path, world }),
      { timeoutMs }
    )
    for (const line of `${ran.stdout}`
      .split('\n')
      .filter(line => line.trim() !== ''))
      say(line)
    if (ran.code !== 0)
      throw new Blocked(
        `could not restore ${world}: ${`${ran.stderr}`.trim().split('\n').slice(-5).join(' / ') || `exit ${ran.code}`}`
      )
    done.push(world)
  }
  return done
}

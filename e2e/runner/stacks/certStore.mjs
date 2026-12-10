// Caddy's certificate store for each pool name: the name's and its pages
// site's certificates and the ACME account, packed as one archive, kept
// between the name's stacks so a name asks Let's Encrypt for either only when
// it renews. Every read and write of the store goes through this module, so
// where it lives can change in this one place.
//
// It lives on this machine: `TS_E2E_CERTIFICATES`, else the runner's state
// directory's `certificates` (certificatesLocation), at mode 0700, holding one
// `<name>.tgz` per name at mode 0600.
import { chmodSync, existsSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** A pool name a store's file may be named for: never a path. */
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

/** Where the certificate store lives, from the environment. */
export function certificatesLocation(env = process.env) {
  return (
    env.TS_E2E_CERTIFICATES ??
    join(env.HOME ?? homedir(), '.config', 'teamstation-e2e', 'certificates')
  )
}

/** The archive the store keeps for `name` at `location`; a name that is not a plain pool name throws. */
export function certificateFile(location, name) {
  if (!NAME.test(String(name)))
    throw new Error(
      `not a pool name for a certificate store: ${JSON.stringify(name)}`
    )
  return join(location, `${name}.tgz`)
}

/**
 * The certificate store at `location`:
 * - `load(name)`: the archive kept for the name, as a file on this machine
 *   to copy to the stack, or undefined when none is kept;
 * - `save(name, write)`: hands `write` the file to put the name's archive
 *   in (the store made at mode 0700 first), and when `write` answers
 *   `{ code: 0 }` keeps it at mode 0600. Answers whether it was kept.
 */
export function certStore(location) {
  return {
    location,
    load: async name => {
      const file = certificateFile(location, name)
      return existsSync(file) ? file : undefined
    },
    save: async (name, write) => {
      const file = certificateFile(location, name)
      mkdirSync(location, { recursive: true, mode: 0o700 })
      chmodSync(location, 0o700)
      const written = await write(file)
      if (written?.code !== 0) return false
      chmodSync(file, 0o600)
      return true
    }
  }
}

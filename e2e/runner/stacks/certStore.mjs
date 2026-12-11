// Caddy's certificate store for each pool name: the name's and its pages
// site's certificates and the ACME account, packed as one archive, kept
// between the name's stacks so a name asks Let's Encrypt for either only when
// it renews. Every read and write of the store goes through this module, so
// where it lives can change in this one place.
//
// It lives in the testing Space, `stack-certificates/<name>.tgz`, read and
// written with the `testingSpace` key, so any machine with the Mason key
// finds the name's archive. An archive holds a private TLS key: it is never
// committed, printed or left on this machine. `TS_E2E_CERTIFICATES` names a
// local directory instead (for a developer offline), at mode 0700, holding
// one `<name>.tgz` per name at mode 0600.
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'

import { Blocked } from '../secrets.mjs'

/** A pool name a store's file may be named for: never a path. */
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

/** Where in the testing Space the archives are kept. */
export const CERTIFICATES_PREFIX = 'stack-certificates/'

/** The local directory the store is in, `TS_E2E_CERTIFICATES`; undefined: the testing Space. */
export function certificatesLocation(env = process.env) {
  const given = env.TS_E2E_CERTIFICATES
  return given == null || given === '' ? undefined : given
}

const checkedName = name => {
  if (!NAME.test(String(name)))
    throw new Error(
      `not a pool name for a certificate store: ${JSON.stringify(name)}`
    )
  return name
}

/** The archive the local store keeps for `name` at `location`; a name that is not a plain pool name throws. */
export function certificateFile(location, name) {
  return join(location, `${checkedName(name)}.tgz`)
}

/** The testing Space object that holds `name`'s archive; a name that is not a plain pool name throws. */
export function certificateKey(name) {
  return `${CERTIFICATES_PREFIX}${checkedName(name)}.tgz`
}

/**
 * The certificate store in the local directory `location`:
 * - `load(name)`: the archive's bytes, or undefined when none is kept;
 * - `save(name, bytes)`: keeps them at mode 0600 (written whole and renamed
 *   into place), the directory made at mode 0700 first. Answers true.
 * `where` says where it is, for a run's log.
 */
export function certStore(location) {
  return {
    location,
    where: `${location} (TS_E2E_CERTIFICATES)`,
    load: async name => {
      const file = certificateFile(location, name)
      return existsSync(file) ? readFileSync(file) : undefined
    },
    save: async (name, bytes) => {
      const file = certificateFile(location, name)
      mkdirSync(location, { recursive: true, mode: 0o700 })
      chmodSync(location, 0o700)
      writeFileSync(`${file}.new`, bytes, { mode: 0o600 })
      chmodSync(`${file}.new`, 0o600)
      renameSync(`${file}.new`, file)
      return true
    }
  }
}

/**
 * The certificate store in the testing Space, under CERTIFICATES_PREFIX.
 * `space()` answers the Space's client (goldens.mjs spaceClient), and is
 * asked when the store is first used, so a stack that never reaches its
 * certificate never needs the key. Same `load` and `save` as certStore.
 */
export function spaceCertStore(space) {
  let client
  const clientOf = async () => (client ??= await space())
  return {
    where: `the testing Space (${CERTIFICATES_PREFIX})`,
    load: async name => {
      const key = certificateKey(name)
      return (await (await clientOf()).get(key)) ?? undefined
    },
    save: async (name, bytes) => {
      const key = certificateKey(name)
      await (await clientOf()).put(key, bytes, 'application/gzip')
      return true
    }
  }
}

/** The store `env` names: TS_E2E_CERTIFICATES's directory, else the testing Space through `space()`. */
export function certificateStoreOf({ env = process.env, space }) {
  const location = certificatesLocation(env)
  return location == null ? spaceCertStore(space) : certStore(location)
}

/**
 * `stack certificates import <dir>`: each `<name>.tgz` in `dir` saved in
 * `store`, by name, in order. Every name must be one of `pool`: one that is
 * not refuses the whole import (Blocked), before anything is saved. Says
 * names only, never an archive's contents. Answers the names saved.
 */
export async function importCertificates({ dir, store, pool, say = () => {} }) {
  let entries
  try {
    entries = readdirSync(dir)
  } catch (error) {
    throw new Blocked(
      `no directory of certificate archives at ${dir}: ${error.message}`
    )
  }
  const names = entries
    .filter(entry => entry.endsWith('.tgz'))
    .map(entry => entry.slice(0, -'.tgz'.length))
    .sort()
  if (names.length === 0)
    throw new Blocked(`no <name>.tgz certificate archive in ${dir}`)
  const outsiders = names.filter(name => !pool.includes(name))
  if (outsiders.length > 0)
    throw new Blocked(
      `not pool names (${pool[0]} … ${pool.at(-1)}), so nothing was imported: ${outsiders.map(name => `${name}.tgz`).join(', ')}`
    )
  for (const name of names) {
    await store.save(name, readFileSync(join(dir, `${name}.tgz`)))
    say(`imported ${name} to ${store.where}`)
  }
  return names
}

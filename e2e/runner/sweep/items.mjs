// What a sweep runs: every scenario of a TeamStation checkout's
// e2e/manifest.json on each surface it declares. A checkout whose harness
// reads handoff version 2 still declares its streaming specs (under
// e2e/tests/streaming/) in the legacy vocabulary, so for it those are left
// out; from version 3 they are items like any other. An item is one
// scenario on one surface, and it goes to one of two passes:
//
//   - the droplet pass: a browser surface with no device role, whose
//     browser needs neither `video` nor `gpu`, and no dump world (a dump is
//     restored over the stack's ssh, which only the bench reaches);
//   - the Mac pass: everything else, on hub devices, simulators where the
//     spec allows them, and the Mac's own browser (Chrome for Testing) for
//     video and GPU scenarios.
//
// Longest first: by the duration recorded the last time the item ran
// (config.durations), else the spec's own `minutes`.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { harnessVersionOf, NEWEST_HANDOFF } from '../load.mjs'
import { Blocked } from '../secrets.mjs'
import { dumpWorlds } from '../stacks/restore.mjs'

/** The streaming specs, which a checkout of harness version 2 declares in the legacy vocabulary. */
export const STREAMING = 'e2e/tests/streaming/'

/** The first harness version whose streaming specs a sweep runs. */
export const STREAMING_FROM = 3

/** An item's key: `<spec>#<scenario>@<surface>`. */
export const keyOf = item => `${item.id}@${item.surface}`

/** The surfaces whose browser is the runner's own. */
const OWN_BROWSER = new Set(['web-chromium'])

/** Where an item runs: `droplet` or `mac`. */
export function placementOf(scenario, surface, { checkout } = {}) {
  const needs = scenario.surfaces[surface]
  if ((needs.devices ?? []).length > 0 || !OWN_BROWSER.has(surface))
    return 'mac'
  const browser = needs.browser?.needs ?? []
  if (browser.includes('video') || browser.includes('gpu')) return 'mac'
  if (
    checkout != null &&
    dumpWorlds(checkout, scenario.fixtures ?? []).length > 0
  )
    return 'mac'
  return 'droplet'
}

/** The manifest's scenarios, read from the checkout. */
export function readManifest(checkout) {
  const file = join(checkout, 'e2e', 'manifest.json')
  if (!existsSync(file))
    throw new Blocked(`${checkout} has no e2e/manifest.json`)
  return JSON.parse(readFileSync(file, 'utf8')).scenarios ?? []
}

/** Whether `--only` names the item: by `<spec>#<scenario>`, or with `@<surface>`. */
const named = (only, item) =>
  only.some(word => word === item.id || word === keyOf(item))

/**
 * Every item of the manifest a sweep runs: `category` keeps one category
 * (the id's first part), `only` the scenarios it names. A name in `only`
 * that matches nothing blocks, so a typo never runs an empty sweep.
 * `harnessVersion` is the checkout's (harnessVersionOf, read from its
 * harness file when `checkout` is given), else the newest the runner
 * writes; below STREAMING_FROM, the streaming specs are left out.
 */
export function itemsOf(
  scenarios,
  {
    category,
    only = [],
    checkout,
    harnessVersion = checkout == null
      ? NEWEST_HANDOFF
      : harnessVersionOf(checkout)
  } = {}
) {
  const items = []
  const streaming = harnessVersion >= STREAMING_FROM
  for (const scenario of scenarios) {
    if (!streaming && String(scenario.file).startsWith(STREAMING)) continue
    if (category != null && scenario.id.split('/')[0] !== category) continue
    for (const surface of Object.keys(scenario.surfaces ?? {})) {
      const item = {
        id: scenario.id,
        surface,
        file: scenario.file,
        scenario: scenario.id.split('#')[1],
        minutes: scenario.minutes,
        exclusive: scenario.exclusive === true,
        manual: scenario.manual === true,
        services: scenario.services ?? [],
        secrets: scenario.secrets ?? [],
        fixtures: scenario.fixtures ?? [],
        roles: scenario.surfaces[surface].devices ?? [],
        // The app kinds the scenario installs, whose builds the sweep obtains before its Mac pass.
        apps: scenario.apps ?? [],
        // The spec's installs, by scenario and role: the kinds a role installs in place of `apps`' (buildRuns.mjs roleKindsOf).
        ...(scenario.installs == null ? {} : { installs: scenario.installs }),
        browser: scenario.surfaces[surface].browser,
        placement: placementOf(scenario, surface, { checkout })
      }
      if (only.length > 0 && !named(only, item)) continue
      items.push(item)
    }
  }
  const unmatched = only.filter(
    word => !items.some(item => named([word], item))
  )
  if (unmatched.length > 0)
    throw new Blocked(
      `--only names no scenario of the sweep: ${unmatched.join(', ')}`
    )
  return items
}

/** The recorded durations, item key to seconds; none when there is no file. */
export function readDurations(file) {
  if (file == null || !existsSync(file)) return {}
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    return parsed != null && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

/**
 * Records each finished item's seconds, beside those already recorded. A
 * blocked item ran no scenario, and a harness error's time is not the
 * scenario's (a run ended at its ceiling took the ceiling, an item ended
 * once every stack was retired took none), so neither records anything:
 * the item keeps the time it last ran, else its manifest minutes.
 */
export function writeDurations(file, results) {
  if (file == null) return
  const durations = readDurations(file)
  for (const result of results) {
    if (
      result.status === 'blocked' ||
      result.status === 'harness-error' ||
      typeof result.seconds !== 'number'
    )
      continue
    durations[result.key] = Math.round(result.seconds)
  }
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, `${JSON.stringify(durations, null, 2)}\n`)
}

/** How long an item is expected to take, in seconds: as it last ran, else its spec's minutes. */
export const expectedSeconds = (item, durations) =>
  durations[keyOf(item)] ?? (item.minutes ?? 1) * 60

/** The items, longest expected first; equals keep their manifest order. */
export function longestFirst(items, durations = {}) {
  return items
    .map((item, index) => ({
      item,
      index,
      seconds: expectedSeconds(item, durations)
    }))
    .sort((a, b) => b.seconds - a.seconds || a.index - b.index)
    .map(row => row.item)
}

/**
 * The items dealt longest first to `count` shares: each next item to the
 * share with the least expected time so far, so the shares end together.
 */
export function dealLongestFirst(items, count, durations = {}) {
  const shares = Array.from(
    { length: Math.max(0, Math.min(count, items.length)) },
    () => ({ items: [], seconds: 0 })
  )
  if (shares.length === 0) return []
  for (const item of longestFirst(items, durations)) {
    const share = shares.reduce((least, row) =>
      row.seconds < least.seconds ? row : least
    )
    share.items.push(item)
    share.seconds += expectedSeconds(item, durations)
  }
  return shares.map(share => share.items)
}

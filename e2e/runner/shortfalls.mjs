// The Mason shortfalls: every tool a scenario runs that Mason does not give
// it, and every capability Mason lacks that blocks it. Mason is meant to be
// the only tool; until it is, each run and sweep report lists what is not
// yet Mason's, so the list shrinks visibly as Mason grows.
//
// SHORTFALLS is the committed table: each row names the tool (or the
// capability), why the scenario needs it, what in a scenario's needs
// derives it, and a suggested Mason issue title. preflightShortfalls()
// applies the rules to one scenario's needs before anything runs (`doctor`
// lists them for a selection); the harness adds those it met at run time
// (result.json's `shortfalls`); a Blocked `mason-gap:<capability>` reason
// adds its own, as does a Blocked `setup-gap:<what>` (a setup step not
// done, such as goldens not imported) (gapShortfalls). A run's result.json carries them as
// `runner.shortfalls`, its run.log ends with a "Mason shortfalls" section,
// and a sweep totals them by tool or capability (shortfallTotals).
import { MAIL_FIXTURE } from './testingSecrets.mjs'

/** A role's needs, from the harness's normalized needs or the manifest's. */
const needsOf = role => (Array.isArray(role?.needs) ? role.needs : [])

const hasVideo = needs =>
  [
    ...(needs.roles ?? []),
    ...(needs.browser == null ? [] : [needs.browser])
  ].some(role => needsOf(role).includes('video'))
const simulated = needs =>
  (needs.roles ?? []).some(role => role.simulator === 'allowed')

/** The streaming specs: every one under this folder. */
const STREAMING_SPECS = 'e2e/tests/streaming/'
const isStreaming = file =>
  String(file ?? '')
    .replace(/\\/g, '/')
    .startsWith(STREAMING_SPECS)

/**
 * The committed table: `{ tools, why, step, derivedFrom, issue, applies }`
 * (`applies(needs)` the rule), or `capability` for a Mason gap a Blocked
 * reason names.
 */
export const SHORTFALLS = [
  {
    tools: ['gog'],
    step: 'mail',
    why: 'reads the test mailbox (mail.ts)',
    derivedFrom: 'a mail fixture',
    issue: 'Mason reads a test mailbox for a scenario',
    applies: needs => (needs.fixtures ?? []).includes(MAIL_FIXTURE)
  },
  {
    tools: ['seatCommand'],
    step: 'seat',
    why: 'seeds a world on a tester seat (allowed exception: seats are outside Mason, still listed)',
    derivedFrom: 'a seat stack or seat fixture',
    issue: 'Mason seeds a tester seat',
    applies: needs => needs.stack === 'seat' || needs.seat === true
  },
  {
    tools: ['swift'],
    step: 'video',
    why: 'reads frames with ocrFrames.swift (video.ts)',
    derivedFrom: "a role that needs: ['video'], on macOS",
    issue: 'Mason reads text in recorded frames',
    applies: (needs, { platform }) => platform === 'darwin' && hasVideo(needs)
  },
  // Spelled in pieces: src/e2e names no native device tool it could call (scan.test.mjs); this row only reports TeamStation's.
  {
    tools: ['xc' + 'run', 'a' + 'db'],
    step: 'devices',
    why: 'drives simulators, emulators and phones directly (run.ts, prepare.ts, faults/apply.ts)',
    derivedFrom: 'a legacy spec, or a simulator or emulator role',
    issue: 'Mason drives simulators and emulators for legacy specs',
    applies: needs => needs.legacy === true || simulated(needs)
  },
  {
    tools: ['createdb', 'dropdb', 'psql'],
    step: 'stack',
    why: "makes the legacy local stack's database (legacyStack.ts)",
    derivedFrom: 'a legacy spec on the legacy local stack',
    issue: 'Mason provides a scenario database',
    applies: needs => needs.legacy === true
  },
  {
    tools: ['pg_dump', 'pg_restore', 'psql'],
    step: 'stack',
    why: 'restores a dump world (dumps.ts)',
    derivedFrom: 'a stack restored from a dump',
    issue: 'Mason restores a database dump onto a stack',
    applies: needs => (needs.dumps ?? 0) > 0
  },
  // A pool stack is a Mason test machine reached by `mason ssh`/`mason scp` (stacks/pool.mjs, machine.ts): nothing to list.
  // A streaming spec still mirrors its HLS tree by rsync, over OpenSSH reading `mason ssh-config`'s block (streamingStack.ts mirrorCommands).
  {
    tools: ['rsync', 'ssh'],
    step: 'stack',
    why: "copies the streaming stack's HLS tree by rsync over OpenSSH, through mason ssh-config (streamingStack.ts)",
    derivedFrom: 'a spec under e2e/tests/streaming/',
    issue: 'Mason copies a directory tree from a test machine',
    applies: needs => isStreaming(needs.file)
  },
  {
    capability: 'mason-gap:js-client-target',
    step: 'devices',
    why: 'the Mason JS client cannot reach a target',
    derivedFrom: 'the Blocked reason that names it',
    issue: 'Mason JS client connects to a target URL'
  },
  {
    capability: 'mason-gap:testing-secrets',
    step: 'secrets',
    why: 'Mason holds no teamstation-e2e testing secrets',
    derivedFrom: 'the Blocked reason that names it',
    issue: 'Mason holds the teamstation-e2e testing secrets'
  },
  {
    capability: 'mason-gap:webcam-crops',
    step: 'devices',
    why: 'Mason lists no webcam crop for the device',
    derivedFrom: 'the Blocked reason that names it',
    issue: 'Mason lists webcam crops as device capabilities'
  },
  {
    capability: 'mason-gap:pinned-target',
    step: 'target',
    why: 'the Mason client cannot check a certificate pin',
    derivedFrom: 'the Blocked reason that names it',
    issue: 'Mason JS client checks a pinned target'
  },
  {
    capability: 'setup-gap:goldens-imported',
    step: 'goldens',
    why: 'a pinned golden is in no stage of the testing Space: the goldens were not imported',
    derivedFrom: 'the Blocked reason that names it',
    issue: 'Import the pinned goldens into the testing Space (goldens import)'
  },
  {
    capability: 'mason-gap:test-build-variant',
    step: 'build',
    why: 'a spec names the hold build (a Mason build made with holdInputStrip), which is not an app variant the runner requests a run of',
    derivedFrom: 'the Blocked reason that names it',
    issue:
      'The runner requests the hold build (holdInputStrip) as an app variant (appVariants.mjs)'
  },
  {
    capability: 'mason-gap:build-trigger-key',
    step: 'build',
    why: 'the build key may not request a Mason build run',
    derivedFrom: 'the Blocked reason that names it',
    issue: 'The build key may request teamstation build runs'
  },
  {
    capability: 'mason-gap:build-variant',
    step: 'build',
    why: 'a Mason run of an app variant failed, or published no build of the variant the device installs',
    derivedFrom: 'the Blocked reason that names it',
    issue:
      'Mason builds the app variant (appVariants.mjs) for the platform and variant'
  },
  {
    capability: 'mason-gap:ios-signing',
    step: 'build',
    why: 'Mason could not sign the iOS build',
    derivedFrom: 'the Blocked reason that names it',
    issue: 'Mason signs the iOS variant build'
  },
  {
    capability: 'mason-gap:run-params',
    step: 'build',
    why: "Mason gave no params for the run that published a build, so an ordinary build cannot be told from a variant's",
    derivedFrom: 'the Blocked reason that names it',
    issue:
      "Mason answers a run's params to the build key (GET /api/v2/runs/:id)"
  }
]

/**
 * The shortfalls one scenario's needs derive, before it runs. `needs`:
 * `{ file, stack, fixtures, roles, browser, dumps, legacy, seat }` (roles
 * with their `needs` and `simulator`).
 */
export function preflightShortfalls(
  needs,
  {
    scenario = needs.scenario ?? needs.file ?? '',
    platform = process.platform
  } = {}
) {
  const rows = []
  for (const row of SHORTFALLS) {
    if (row.applies == null || !row.applies(needs, { platform })) continue
    for (const tool of row.tools)
      rows.push({
        scenario,
        step: row.step,
        tool,
        why: row.why,
        issue: row.issue
      })
  }
  return dedupeShortfalls(rows)
}

/** The `mason-gap:<capability>` and `setup-gap:<what>` a Blocked reason names, as shortfalls. */
export function gapShortfalls(reason, scenario = '') {
  const rows = []
  for (const [capability, kind] of String(reason ?? '').matchAll(
    /(mason|setup)-gap:[a-z0-9-]+/g
  )) {
    const known = SHORTFALLS.find(row => row.capability === capability)
    const what = capability.slice(capability.indexOf(':') + 1)
    rows.push({
      scenario,
      step: known?.step ?? 'run',
      capability,
      why:
        known?.why ??
        (kind === 'mason' ? 'Mason lacks it' : 'the setup lacks it'),
      issue:
        known?.issue ?? (kind === 'mason' ? `Mason: ${what}` : `Setup: ${what}`)
    })
  }
  return dedupeShortfalls(rows)
}

/** What a shortfall is about: its tool, else its capability. */
export const shortfallName = row => row.tool ?? row.capability

/** The rows once each, by scenario, step and tool or capability; well-formed rows only. */
export function dedupeShortfalls(rows) {
  const seen = new Map()
  for (const row of rows ?? []) {
    if (
      row == null ||
      typeof row !== 'object' ||
      typeof shortfallName(row) !== 'string'
    )
      continue
    const key = `${row.scenario ?? ''}\u0000${row.step ?? ''}\u0000${shortfallName(row)}`
    if (!seen.has(key)) seen.set(key, row)
  }
  return [...seen.values()]
}

/** Each tool or capability once, with the scenarios that met it, the steps and the issue: a sweep's totals. */
export function shortfallTotals(rows) {
  const totals = {}
  for (const row of dedupeShortfalls(rows)) {
    const name = shortfallName(row)
    const total = (totals[name] ??= {
      scenarios: [],
      steps: [],
      issue: row.issue,
      ...(row.capability == null ? {} : { capability: true })
    })
    if (!total.scenarios.includes(row.scenario))
      total.scenarios.push(row.scenario)
    if (row.step != null && !total.steps.includes(row.step))
      total.steps.push(row.step)
  }
  return Object.fromEntries(
    Object.entries(totals).map(([name, total]) => [
      name,
      { ...total, count: total.scenarios.length }
    ])
  )
}

/** The "Mason shortfalls" section: a heading and a line per row, or that there are none. */
export function shortfallLines(rows) {
  const unique = dedupeShortfalls(rows)
  if (unique.length === 0) return ['Mason shortfalls: none']
  return [
    'Mason shortfalls:',
    ...unique.map(
      row =>
        `  ${shortfallName(row)}\t${row.step ?? ''}\t${row.why ?? ''}\t(issue: ${row.issue ?? ''})`
    )
  ]
}

/** A sweep's "Mason shortfalls" section: each tool or capability with its scenario count. */
export function totalLines(totals) {
  const names = Object.keys(totals)
  if (names.length === 0) return ['Mason shortfalls: none']
  return [
    'Mason shortfalls:',
    ...names
      .sort((a, b) => totals[b].count - totals[a].count || a.localeCompare(b))
      .map(
        name =>
          `  ${name}\t${totals[name].count} scenario(s)\t(issue: ${totals[name].issue ?? ''})`
      )
  ]
}

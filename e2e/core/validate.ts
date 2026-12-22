import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { migrations } from '../../src/migrate/migrations'
import { faultProblems } from '../faults/catalogue'
import { excuseProblems } from '../faults/excuseProblems'
import { capabilityProblems, gpuProblems } from './capabilities'
import { dumpProblems, type PgTool } from './dumps'
import { globToRegExp } from './glob'
import { readGoldenSuite } from './goldens'
import { type LegacyReport, legacyReport, readLegacy } from './legacy'
import { lintFile, noInfraProblems, noRunnerImportProblems } from './lint'
import {
  buildManifest,
  loadSpec,
  renderManifest,
  ROOT,
  testFiles
} from './manifest'
import {
  filesReaching,
  isUnitTest,
  legacyOnlyRigs,
  moduleOf,
  moduleProblems
} from './modules'
import { ownSurfacesProblems, scenarioNeedsProblems } from './scenarioNeeds'
import { type E2eSpec, OLD_SERVICES, SERVICES, specProblems } from './spec'

export interface ValidationReport extends LegacyReport {
  problems: string[]
  /** Under `--strict`: how many rigs only unconverted legacy modules reach, which the lint waits on. */
  lintSkipped?: number
}

/** The source files the `no-infra` rule reads: every test and rig, in any language a helper could be written in. */
const NO_INFRA_FILE = /^e2e\/(?:tests|rigs)\/.*\.(?:tsx?|[cm]?js|swift)$/

/**
 * A spec in the old vocabulary: `hardware`, a `seat` stack, an old service
 * name, or a role that does not say whether a simulator may stand in.
 */
export function oldVocabularyProblems(
  spec: Pick<E2eSpec, 'stack' | 'services' | 'surfaces'>
): string[] {
  const problems: string[] = []
  if (spec.stack === 'seat') {
    problems.push("stack 'seat' is gone: use 'isolated' with a world")
  }
  for (const service of spec.services) {
    if ((OLD_SERVICES as readonly string[]).includes(service)) {
      problems.push(`service "${service}" is an old name`)
    }
  }
  for (const [surface, needs] of Object.entries(spec.surfaces)) {
    for (const need of needs?.devices ?? []) {
      if ('hardware' in need) {
        problems.push(
          `${surface}: role "${need.role}" says hardware: say simulator`
        )
      }
      if (need.simulator == null) {
        problems.push(
          `${surface}: role "${need.role}" must say simulator: 'allowed' or 'never'`
        )
      }
    }
  }
  return problems
}

/**
 * `no-runner-import` over every test and rig source file, and `no-infra` and
 * `no-ask` over the same files less the rigs waiting on their legacy
 * category, and mocha unit tests, which run on no runner.
 */
export function infraProblems(
  root: string,
  tracked: string[],
  waiting: ReadonlySet<string>
): string[] {
  const problems: string[] = []
  for (const file of tracked) {
    if (!NO_INFRA_FILE.test(file)) continue
    const text = readFileSync(join(root, file), 'utf8')
    for (const problem of noRunnerImportProblems(file, text)) {
      problems.push(`${problem.file}: ${problem.rule}: ${problem.detail}`)
    }
    if (isUnitTest(file) || waiting.has(file)) continue
    for (const problem of noInfraProblems(file, text)) {
      problems.push(`${problem.file}: ${problem.rule}: ${problem.detail}`)
    }
    for (const problem of askProblems(text)) {
      problems.push(`${file}: no-ask: ${problem}`)
    }
  }
  return problems
}

/** The helper that shapes a leased phone's link through Mason. */
export const PHONE_NETWORK = 'e2e/rigs/platform/phoneNetwork.ts'

/** Whether a spec asks for `network-shaping` on any role or any scenario. */
function declaresShaping(
  spec: Pick<E2eSpec, 'surfaces' | 'scenarioNeeds' | 'ownSurfaces'>
): boolean {
  const onRole = [
    ...Object.values(spec.surfaces),
    ...Object.values(spec.ownSurfaces ?? {}).flatMap(own => Object.values(own))
  ].some(needs =>
    (needs?.devices ?? []).some(need => need.needs.includes('network-shaping'))
  )
  const onScenario = Object.values(spec.scenarioNeeds ?? {}).some(features =>
    features.includes('network-shaping')
  )
  return onRole || onScenario
}

/**
 * A spec that reaches the phone-network helper and declares `network-shaping` on no role and no scenario: the runner
 * would place its shaped scenarios on a phone Mason cannot shape. The specs
 * that reach it come from one walk over their shared imports
 * (`filesReaching`), not one closure per spec.
 *
 * The check is per spec, not per scenario: a spec that declares
 * `network-shaping` for one scenario passes, even when another of its
 * scenarios also calls `drop`, `stall` or `shapeLink` without its own
 * `scenarioNeeds` entry. That scenario is placed on any phone (or a
 * simulator, where the role allows one) and blocks mid-run on a phone Mason
 * cannot shape. Telling which scenario reaches the helper would take
 * static analysis of each scenario's calls, which this check does not do.
 */
export function shapingProblems(
  root: string,
  files: string[],
  load: (
    file: string
  ) => Pick<E2eSpec, 'surfaces' | 'scenarioNeeds' | 'ownSurfaces'> = file =>
    loadSpec(file, root)
): string[] {
  const problems: string[] = []
  const reaching = filesReaching(PHONE_NETWORK, files, root)
  for (const file of files) {
    if (!reaching.has(file)) continue
    if (declaresShaping(load(file))) continue
    problems.push(
      `${file}: reaches ${PHONE_NETWORK} but declares network-shaping on no role and no scenario`
    )
  }
  return problems
}

/** A checkpoint asking the frozen judge: `compare: 'ai'` with a `prompt` asks the waterfall. */
export function askProblems(text: string): string[] {
  const problems: string[] = []
  for (const match of text.matchAll(/(?:^|[\s{,])ask\s*:/gm)) {
    const line = text.slice(0, match.index).split('\n').length
    problems.push(`line ${line}: ask is the frozen judge: use compare: 'ai'`)
  }
  return problems
}

export function trackedFiles(root = ROOT): string[] {
  return execFileSync(
    'git',
    ['ls-files', '--cached', '--others', '--exclude-standard'],
    {
      cwd: root,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024
    }
  )
    .trim()
    .split('\n')
    .filter(Boolean)
}

/** Every framework and test file the lint applies to. */
function lintedFiles(tracked: string[], strict: boolean): string[] {
  return tracked.filter(
    file =>
      /^e2e\/(?:tests|core)\/.*\.tsx?$/.test(file) ||
      (strict && /^e2e\/(?:rigs|fixtures)\/.*\.tsx?$/.test(file))
  )
}

/** Every fault each category's specs name. */
function namedFaults(root: string): Record<string, string[]> {
  const named: Record<string, string[]> = {}
  for (const file of testFiles(root)) {
    const spec = loadSpec(file, root)
    const category = spec.id.split('/')[0]
    named[category] = [...(named[category] ?? []), ...spec.faults]
  }
  return named
}

/**
 * The fault catalogue's problems: `faultProblems` and `excuseProblems` over
 * the faults each category's specs name, read once, with one
 * `pendingCategories` (`[]` when `legacy.json` has none).
 */
export function catalogueProblems(
  named: () => Record<string, string[]>,
  legacy: { pendingCategories?: string[] }
): string[] {
  const faults = named()
  const pending = legacy.pendingCategories ?? []
  return [...faultProblems(faults, pending), ...excuseProblems(faults, pending)]
}

/**
 * A spec's needs outside `specProblems`: its capabilities, its scenarios'
 * added features and its services. A call without `scenarioNeeds` checks
 * none. `stack-builds` needs `exclusive`: what a scenario serves, every page
 * on the stack gets, and the sweep shares a spec's stack that is not
 * exclusive with other specs.
 */
export function needProblems(
  spec: {
    surfaces: Parameters<typeof capabilityProblems>[0]['surfaces']
    services: string[]
  } & Partial<
    Pick<
      E2eSpec,
      | 'scenarios'
      | 'scenarioNeeds'
      | 'scenarioOn'
      | 'ownSurfaces'
      | 'disabled'
      | 'exclusive'
    >
  >
): string[] {
  const problems = [
    ...capabilityProblems(spec),
    ...scenarioNeedsProblems(spec),
    ...ownSurfacesProblems(spec)
  ]
  // A misspelt entry would leave its scenario running.
  for (const [name, off] of Object.entries(spec.disabled ?? {})) {
    if (!(name in (spec.scenarios ?? {})))
      problems.push(`disabled: "${name}" names no scenario`)
    if (off.surfaces?.length === 0)
      problems.push(
        `disabled: "${name}" lists no surfaces; leave \`surfaces\` out to switch it off everywhere`
      )
    for (const surface of off.surfaces ?? []) {
      if (!(surface in spec.surfaces))
        problems.push(
          `disabled: "${name}" names ${surface}, which it does not run on`
        )
    }
  }
  const known: readonly string[] = [...SERVICES, ...OLD_SERVICES]
  for (const service of spec.services) {
    if (!known.includes(service)) problems.push(`unknown service "${service}"`)
  }
  if (spec.services.includes('stack-builds') && spec.exclusive !== true) {
    problems.push(
      'service "stack-builds" needs `exclusive: true`: a build served on the stack serves every page on it'
    )
  }
  return problems
}

export function validate(
  root = ROOT,
  options: { strict?: boolean; pg?: PgTool } = {}
): ValidationReport {
  const strict = options.strict === true
  const problems: string[] = []
  const tracked = trackedFiles(root)
  const fresh = renderManifest(buildManifest(root))
  let stored = ''
  try {
    stored = readFileSync(join(root, 'e2e', 'manifest.json'), 'utf8')
  } catch {
    stored = ''
  }
  if (stored !== fresh) {
    problems.push('e2e/manifest.json is stale: run `e2e manifest`')
  }
  const legacyList = readLegacy(root)
  const waiting = strict
    ? legacyOnlyRigs(tracked, legacyList, root)
    : new Set<string>()
  for (const file of testFiles(root)) {
    const spec = loadSpec(file, root)
    for (const problem of [
      ...specProblems(spec),
      ...needProblems(spec),
      ...(strict ? [...oldVocabularyProblems(spec), ...gpuProblems(spec)] : [])
    ]) {
      problems.push(`${file}: ${problem}`)
    }
    for (const glob of spec.covers) {
      const pattern = globToRegExp(glob)
      if (!tracked.some(path => pattern.test(path))) {
        problems.push(`${file}: covers "${glob}" matches no file`)
      }
    }
  }
  for (const file of lintedFiles(tracked, strict)) {
    // The lint's own patterns would match themselves.
    if (/\.test\.tsx?$/.test(file) || file === 'e2e/core/lint.ts') continue
    // A rig only unconverted legacy modules reach is linted once its category converts.
    if (waiting.has(file)) continue
    const text = readFileSync(join(root, file), 'utf8')
    // `no-module-state` reads under --strict only, as the other conversion
    // rules do.
    for (const problem of lintFile(file, text, {
      moduleState: strict
    })) {
      problems.push(`${problem.file}: ${problem.rule}: ${problem.detail}`)
    }
  }
  if (strict) {
    problems.push(...infraProblems(root, tracked, waiting))
    problems.push(...shapingProblems(root, testFiles(root)))
  }
  problems.push(...catalogueProblems(() => namedFaults(root), legacyList))
  const report = legacyReport(legacyList, tracked)
  problems.push(...moduleProblems(legacyList, root))
  if (legacyList.modules != null) {
    for (const file of report.additions) {
      const found = moduleOf(file, root)
      if (found != null && legacyList.modules[file] == null) {
        problems.push(`${file}: a non-helper addition has no module`)
      }
    }
  }
  try {
    readGoldenSuite(root)
  } catch (error) {
    problems.push((error as Error).message)
  }
  if (strict) {
    for (const file of [...report.legacy, ...report.additions]) {
      problems.push(`${file}: tests belong under e2e/`)
    }
    problems.push(
      ...dumpProblems(
        root,
        tracked,
        migrations.map(migration => migration.name),
        { ...(options.pg == null ? {} : { pg: options.pg }) }
      )
    )
  }
  return {
    problems,
    ...report,
    ...(strict ? { lintSkipped: waiting.size } : {})
  }
}

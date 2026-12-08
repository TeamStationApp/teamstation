import { DEVICE_CLASSES, FEATURES, REAL_ONLY } from './capabilities'
import type { DeviceNeed, E2eSpec, SurfaceNeeds } from './spec'

/**
 * Per-scenario device needs: `E2eSpec.scenarioNeeds` names, for a scenario,
 * the features every device role of that scenario needs on top of the
 * spec's own, on every surface. The manifest folds them into the
 * scenario's row (`buildManifest`) and the harness into the scenario's
 * needs (`normalizedNeeds`), both through `scenarioSurfaces`.
 *
 * `manifest.ts` is in the streaming freeze and imports this file, so its
 * imports stay `./spec` and `./capabilities`, already in the freeze.
 */

/** The features `scenarioNeeds` adds to the roles of `scenario`, as declared. */
export function scenarioFeatures(
  spec: Pick<E2eSpec, 'scenarioNeeds'>,
  scenario: string
): string[] {
  const declared = spec.scenarioNeeds ?? {}
  return Object.hasOwn(declared, scenario) ? declared[scenario] : []
}

/** A role with `features` added after its own needs, each once. */
function withFeatures(need: DeviceNeed, features: string[]): DeviceNeed {
  const needs = [...need.needs]
  for (const feature of features) {
    if (!needs.includes(feature)) needs.push(feature)
  }
  const realOnly = needs.some(cap =>
    (REAL_ONLY as readonly string[]).includes(cap)
  )
  return realOnly ? { ...need, needs, simulator: 'never' } : { ...need, needs }
}

/**
 * The spec's surfaces as `scenario` needs them: each device role on each
 * surface gains the scenario's features, and a role that now needs a
 * real-only one may not use a simulator. Browsers are left as they are. A
 * scenario with no entry answers the spec's own `surfaces`.
 */
export function scenarioSurfaces(
  spec: Pick<E2eSpec, 'surfaces' | 'scenarioNeeds'>,
  scenario: string
): E2eSpec['surfaces'] {
  const features = scenarioFeatures(spec, scenario)
  if (features.length === 0) return spec.surfaces
  const surfaces: Record<string, SurfaceNeeds | undefined> = {}
  for (const [surface, needs] of Object.entries(spec.surfaces) as Array<
    [string, SurfaceNeeds | undefined]
  >) {
    surfaces[surface] =
      needs == null
        ? needs
        : {
            ...needs,
            devices: needs.devices.map(need => withFeatures(need, features))
          }
  }
  return surfaces
}

/** Every problem of a spec's `scenarioNeeds`, so `validate` can name them all. */
export function scenarioNeedsProblems(spec: {
  surfaces: E2eSpec['surfaces']
  scenarios?: Record<string, unknown>
  scenarioNeeds?: Record<string, string[]>
}): string[] {
  if (spec.scenarioNeeds == null) return []
  const problems: string[] = []
  const names = Object.keys(spec.scenarios ?? {})
  const entries = Object.entries(spec.scenarioNeeds)
  for (const [scenario, features] of entries) {
    if (!names.includes(scenario)) {
      problems.push(`scenarioNeeds: "${scenario}" names no scenario`)
    }
    if (features.length === 0) {
      problems.push(`scenarioNeeds "${scenario}": lists no feature`)
    }
    for (const feature of features) {
      if ((DEVICE_CLASSES as readonly string[]).includes(feature)) {
        problems.push(
          `scenarioNeeds "${scenario}": "${feature}" is a device class, not a feature`
        )
      } else if (!(FEATURES as readonly string[]).includes(feature)) {
        problems.push(
          `scenarioNeeds "${scenario}": unknown feature "${feature}"`
        )
      }
    }
  }
  const hasRole = Object.values(spec.surfaces).some(
    needs => (needs?.devices.length ?? 0) > 0
  )
  if (entries.length > 0 && !hasRole) {
    problems.push('scenarioNeeds: the spec has no device role to add them to')
  }
  return problems
}

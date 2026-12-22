import {
  capabilityProblems,
  DEVICE_CLASSES,
  FEATURES,
  REAL_ONLY
} from './capabilities'
import {
  type DeviceNeed,
  type E2eSpec,
  type SurfaceNeeds,
  SURFACES
} from './spec'

/**
 * Per-scenario device needs: `E2eSpec.scenarioNeeds` names, for a scenario,
 * the features every device role of that scenario needs on top of the
 * spec's own, on every surface, and `E2eSpec.ownSurfaces` the surfaces a
 * scenario runs on in place of the spec's, so a device it never touches is
 * not leased for it.
 * The manifest folds them into the scenario's row (`buildManifest`) and the
 * harness into the scenario's needs (`normalizedNeeds`), both through
 * `scenarioSurfaces`.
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
 * The surfaces `scenario` runs on: its own (`ownSurfaces`) in place of the
 * spec's where it has them, cut to those `scenarioOn` names for it.
 */
function onlyOn(
  spec: Pick<E2eSpec, 'surfaces' | 'scenarioOn' | 'ownSurfaces'>,
  scenario: string
): E2eSpec['surfaces'] {
  const own = spec.ownSurfaces ?? {}
  const base = Object.hasOwn(own, scenario) ? own[scenario] : spec.surfaces
  const on = spec.scenarioOn ?? {}
  if (!Object.hasOwn(on, scenario)) return base
  return Object.fromEntries(
    Object.entries(base).filter(([surface]) =>
      (on[scenario] as string[]).includes(surface)
    )
  )
}

/**
 * The surfaces `scenario` runs on (`onlyOn`) as it needs them: each device
 * role on each surface gains the scenario's features, and a role that now
 * needs a real-only one may not use a simulator. Browsers are left as they
 * are. A scenario with no entry answers the spec's own `surfaces`.
 */
export function scenarioSurfaces(
  spec: Pick<
    E2eSpec,
    'surfaces' | 'scenarioNeeds' | 'scenarioOn' | 'ownSurfaces'
  >,
  scenario: string
): E2eSpec['surfaces'] {
  const own = onlyOn(spec, scenario)
  const features = scenarioFeatures(spec, scenario)
  if (features.length === 0) return own
  const surfaces: Record<string, SurfaceNeeds | undefined> = {}
  for (const [surface, needs] of Object.entries(own) as Array<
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

/**
 * Every problem of a spec's `ownSurfaces`: an entry naming no scenario, a
 * surface that is none or that the spec's own `surfaces` do not list (the
 * runner picks the surface from those), an entry with no surface, and each
 * surface's device and browser needs as `capabilityProblems` reads them.
 */
export function ownSurfacesProblems(spec: {
  surfaces: E2eSpec['surfaces']
  scenarios?: Record<string, unknown>
  ownSurfaces?: E2eSpec['ownSurfaces']
}): string[] {
  if (spec.ownSurfaces == null) return []
  const problems: string[] = []
  const names = Object.keys(spec.scenarios ?? {})
  for (const [scenario, surfaces] of Object.entries(spec.ownSurfaces)) {
    if (!names.includes(scenario))
      problems.push(`ownSurfaces: "${scenario}" names no scenario`)
    const listed = Object.keys(surfaces)
    if (listed.length === 0)
      problems.push(`ownSurfaces "${scenario}": lists no surface`)
    for (const surface of listed) {
      if (!(SURFACES as readonly string[]).includes(surface))
        problems.push(`ownSurfaces "${scenario}": unknown surface "${surface}"`)
      else if (!(surface in spec.surfaces))
        problems.push(
          `ownSurfaces "${scenario}": "${surface}" is not among the spec's surfaces`
        )
    }
    for (const problem of capabilityProblems({ surfaces }))
      problems.push(`ownSurfaces "${scenario}": ${problem}`)
  }
  return problems
}

/** Every problem of a spec's `scenarioNeeds`, so `validate` can name them all. */
export function scenarioNeedsProblems(spec: {
  surfaces: E2eSpec['surfaces']
  scenarios?: Record<string, unknown>
  scenarioNeeds?: Record<string, string[]>
  scenarioOn?: Record<string, string[]>
}): string[] {
  const problems: string[] = []
  const names = Object.keys(spec.scenarios ?? {})
  for (const [scenario, surfaces] of Object.entries(spec.scenarioOn ?? {})) {
    if (!names.includes(scenario))
      problems.push(`scenarioOn: "${scenario}" names no scenario`)
    if (surfaces.length === 0)
      problems.push(`scenarioOn "${scenario}": lists no surface`)
    for (const surface of surfaces)
      if (!Object.hasOwn(spec.surfaces, surface))
        problems.push(
          `scenarioOn "${scenario}": "${surface}" is not one of the spec's surfaces`
        )
  }
  if (spec.scenarioNeeds == null) return problems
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

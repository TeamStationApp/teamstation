/** The fields a division schedules on: those it selected that take its size. */
export function divisionFields<
  F extends { id: string; sizes: readonly string[] }
>(
  fields: Iterable<F>,
  settings: { fieldIds?: string[]; fieldSize: string }
): F[] {
  // A run of several leagues can hold hundreds of fields.
  const chosen = new Set(settings.fieldIds)
  return [...fields].filter(
    field => chosen.has(field.id) && field.sizes.includes(settings.fieldSize)
  )
}

/** The selected fields' zones, with the same fallback for search and validation. */
export function divisionZones(
  fields: Iterable<{
    id: string
    sizes: readonly string[]
    availability: { timezone: string }
  }>,
  settings: { fieldIds?: string[]; fieldSize: string }
): string[] {
  const all = [...fields]
  const selected = divisionFields(all, settings)
  const zones = (selected.length > 0 ? selected : all.slice(0, 1)).map(
    field => field.availability.timezone
  )
  return zones.length > 0 ? [...new Set(zones)] : ['UTC']
}

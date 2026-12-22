import { placeholderTeamName } from './placeholderNames'
import { placeLabel, type PlaceName } from './venues'

/**
 * A field as its pill names it: the venue shortened the way a team's name
 * is for its roster placeholders, then the field, with no spaces around the
 * slash. `Morley Field Sports Complex` and `TB1` read `MFS/TB1`.
 * A venue's only Main field reads the shortened venue alone: `MFS`.
 */
export function fieldPillLabel(field: PlaceName): string {
  return placeLabel({
    ...field,
    venueName: placeholderTeamName(field.venueName)
  })
}

/**
 * Each field's label, by id: `fieldPillLabel`, except where two fields'
 * would read the same (two venues sharing the shortened name), or the venue
 * has nothing to shorten (no letter or digit, or only "The", which the
 * shortener reads as a placeholder "Team"); those read in full,
 * `venue/field`, or the venue alone.
 */
export function fieldLabels(
  fields: Array<PlaceName & { id: string }>
): Map<string, string> {
  const short = fields.map(field => fieldPillLabel(field))
  return new Map(
    fields.map((field, index) => {
      const label = short[index]
      const clashes = short.filter(each => each === label).length > 1
      const nothingToShorten =
        !/[\p{L}\p{N}]/u.test(field.venueName) ||
        (placeholderTeamName(field.venueName) === 'TEAM' &&
          field.venueName.trim().toUpperCase() !== 'TEAM')
      return [field.id, clashes || nothingToShorten ? placeLabel(field) : label]
    })
  )
}

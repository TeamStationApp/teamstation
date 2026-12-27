import { GRID_COLUMNS } from '../app/screens/DivisionScheduleGrid'

/**
 * Counts what the division grids draw: `drawn` holds the division of each row
 * drawn since it was last emptied, in every grid on the page. `stop` ends it.
 */
export function gridDraws(): { drawn: string[]; stop: () => void } {
  // Every row asks its first column for its value once a draw.
  const [column] = GRID_COLUMNS
  const { value } = column
  const drawn: string[] = []
  column.value = (division, group) => {
    drawn.push(division.id)
    return value(division, group)
  }
  return {
    drawn,
    stop: () => {
      column.value = value
    }
  }
}

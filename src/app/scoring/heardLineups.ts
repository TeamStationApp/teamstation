import { useMemo } from 'react'

import type {
  Lineup,
  LineupPerson,
  SideLineups
} from '../../common/scoring/lineupHistory'
import { lineupIn, unsavedLineups } from '../../common/scoring/startingSetup'
import type { GameState, Side } from '../../common/scoring/state'
import { heldSides, sideChangedSince } from './currentSetup'
import type { RosterEditorDraft } from './RosterEditor'
import type { HeardLineups } from './rosterLive'
import { ALL_POSITIONS } from './scoringTypes'

/**
 * A person as the lineups digest counts him: by name only without an id. An
 * empty spot in the order is nobody, and not a placeholder with no name.
 */
function personKey(person: LineupPerson | null | undefined): unknown {
  if (person == null) return null
  if (person.empty === true) return 'empty'
  return [person.gumboId ?? person.name, person.jersey]
}

/**
 * A lineup by who bats and who fields: a corrected name is no change, nor is
 * a position nobody plays where the other lineup names none.
 */
export function lineupKey(lineup: Lineup): string {
  return JSON.stringify([
    lineup.batters.map(personKey),
    ALL_POSITIONS.map(position => personKey(lineup.defense[position]))
  ])
}

/** The changes a side has announced, by what each did and not its wording. */
export function changesKey(changes: SideLineups['changes']): string {
  return JSON.stringify(
    changes.map(change => [
      change.eventType,
      personKey(change.player),
      personKey(change.replaced),
      change.position,
      change.battingOrder,
      change.inning
    ])
  )
}

/**
 * Whether what was heard changed `side` under a roster edit opened over
 * `base`: undefined when it cannot be told. A side heard as `base` has it is
 * as he sees it. Otherwise it is compared with the server's lineups before,
 * which word and number everybody as these do; with none saved yet, with those
 * a save that left the side alone gives it. What the lineup does not show
 * (`SideLineups.unshown`) can be his own doing, as a pinch runner he has just
 * sent is, so a difference in it alone tells nothing.
 */
export function sideHeard(
  { was, now }: HeardLineups,
  base: GameState,
  side: Side
): boolean | undefined {
  // A notice can say only to read the game again, and name no side.
  const is = (now as Partial<HeardLineups['now']>)[side]
  const had = (was as Partial<HeardLineups['now']> | undefined)?.[side]
  if (is == null || had == null) return undefined
  if (is.current == null) {
    if (had.current != null) return undefined
  } else {
    const key = lineupKey(is.current)
    if (key !== lineupKey(lineupIn(base, side))) {
      const before =
        had.current == null
          ? unsavedLineups(base, side, is.arranged)
          : [had.current]
      if (
        changesKey(is.changes) !== changesKey(had.changes) ||
        !before.some(lineup => lineupKey(lineup) === key)
      )
        return true
    }
  }
  return is.unshown === undefined || is.unshown !== had.unshown
    ? undefined
    : false
}

/**
 * Whether somebody else changed a team an open roster edit holds, so that
 * saving it may overwrite theirs: as the game read since shows, and for a
 * change not read in yet, as what was heard says. One that cannot be told
 * apart counts once its read is held up, and not while the read is on its way.
 */
export function useTeamTaken({
  heard,
  readIn,
  heldUp,
  edit,
  session
}: {
  heard: HeardLineups | undefined
  /** The game behind the edit has been read since the last change heard. */
  readIn: boolean
  /** That read failed, or waits for a save of this device's own. */
  heldUp: boolean
  edit: RosterEditorDraft | undefined
  session: GameState
}): boolean {
  // Each alone: the editor gives a new object as its list scrolls.
  const { base, draft, runners, nextBatter } = edit ?? {}
  return useMemo(
    () =>
      heard != null &&
      base != null &&
      draft != null &&
      heldSides(base, draft, runners, nextBatter).some(
        side =>
          sideChangedSince(base, session, side) ||
          (!readIn && (sideHeard(heard, base, side) ?? heldUp))
      ),
    [heard, readIn, heldUp, base, draft, runners, nextBatter, session]
  )
}

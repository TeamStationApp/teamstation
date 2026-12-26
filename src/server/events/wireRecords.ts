import type { PostEventsBody } from '../../common/gumboPlay'
import { retargetRecord, type SideTeams } from '../../common/scoring/teamRecord'
import { playFromWire } from '../../common/scoring/wireRecord'
import type { FilledSides } from '../games/openSides'

/**
 * Records as they travel (`common/scoring/wireRecord`): stored by team,
 * carried by side. The phone swaps its own copy with the same transforms.
 */
export {
  playForWire,
  playFromWire,
  recordIn
} from '../../common/scoring/wireRecord'

/** A post's plays and at-bat in progress, as they are stored. */
export function bodyFromWire(
  body: PostEventsBody,
  teams: SideTeams
): PostEventsBody {
  return {
    ...body,
    plays: body.plays.map(play => playFromWire(play, teams)),
    ...(body.scoringHistory == null
      ? {}
      : {
          scoringHistory: body.scoringHistory.map(play =>
            playFromWire(play, teams)
          )
        }),
    ...(body.currentPlay == null
      ? {}
      : { currentPlay: playFromWire(body.currentPlay, teams) })
  }
}

/**
 * A post's plays and at-bat once its game's open side was filled: every
 * answer names an open side `''`, so where a credit or a record names that
 * id it means the side's new team. With both sides open `''` could be either
 * and is left as it came: a credit then names no team (`teamIdsOnCredits`),
 * and a record by team is refused as another game's.
 */
export function filledBody(
  body: PostEventsBody,
  filled: FilledSides
): PostEventsBody {
  const open = (['away', 'home'] as const).filter(
    side => filled.before[side] == null
  )
  if (open.length !== 1) return body
  const teamId = filled.after[open[0]]
  const named = <T extends Record<string, unknown>>(play: T): T => {
    const { credits, teamStation } = play
    return {
      ...play,
      ...(Array.isArray(credits)
        ? {
            credits: credits.map((credit: Record<string, unknown>) =>
              credit.teamId === '' ? { ...credit, teamId } : credit
            )
          }
        : {}),
      ...(teamStation == null
        ? {}
        : { teamStation: retargetRecord(teamStation, '', teamId) })
    }
  }
  const stored = bodyFromWire(body, {
    away: { id: filled.after.away },
    home: { id: filled.after.home }
  })
  return {
    ...stored,
    plays: stored.plays.map(named),
    ...(stored.scoringHistory == null
      ? {}
      : { scoringHistory: stored.scoringHistory.map(named) }),
    ...(stored.currentPlay == null
      ? {}
      : { currentPlay: named(stored.currentPlay) })
  }
}

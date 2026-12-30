import React, { useMemo, useRef } from 'react'
import { Platform } from 'react-native'

import { FieldRowsCard } from '../components/FieldRowsCard'
import { useMovedAround } from '../components/Moved'
import { Reveal } from '../components/Reveal'
import type { RunLeague } from '../scheduling/schedulerRun'
import { GroupRelationshipRow } from './GroupRelationshipRow'

/** The box's key for `useMovedAround`, its only one. */
const BOX = 'box'

/**
 * The leagues added to a run, one card of rows: a tap on one opens it, and
 * Remove takes it out. The card goes with its last league, and is not there
 * without one. Memoized: a letter typed over it draws no row.
 */
export const AddedLeagues = React.memo(function AddedLeagues({
  leagues,
  gap,
  onOpen,
  onRemove
}: {
  leagues: readonly RunLeague[]
  /** The gap the page leaves above it. */
  gap: number
  onOpen: (leagueId: string) => void
  onRemove: (leagueId: string) => void
}): React.ReactElement {
  const kept = useRef(leagues)
  if (leagues.length > 0) kept.current = leagues
  const listed = kept.current
  const rows = useMemo(
    () => listed.map(league => ({ id: league.leagueId, league })),
    [listed]
  )
  // A phone moves a view by its place in its parent, so what comes and goes
  // above moves this box and not the card in it. A browser goes by the window,
  // where the card moves itself.
  const { moved, resized } = useMovedAround(
    new Map([[BOX, leagues.map(({ leagueId }) => leagueId).join(' ')]])
  )
  const carried =
    Platform.OS !== 'web' && leagues.length > 0 && !resized.has(BOX)
  return (
    <Reveal
      shown={leagues.length > 0}
      gapBefore={gap}
      layout={carried ? moved : undefined}
    >
      <FieldRowsCard
        fields={rows}
        row={({ id, league }) => (
          <GroupRelationshipRow
            group={{
              id,
              kind: 'league',
              name: league.name,
              imageUrl: league.imageUrl
            }}
            detail={league.detail === '' ? undefined : league.detail}
            action="Remove"
            label={`Remove ${league.name}`}
            onOpen={() => {
              onOpen(id)
            }}
            onLeave={() => {
              onRemove(id)
            }}
          />
        )}
      />
    </Reveal>
  )
})

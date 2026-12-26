import React, { useMemo, useRef } from 'react'

import { FieldRowsCard } from '../components/FieldRowsCard'
import { Reveal } from '../components/Reveal'
import type { RunLeague } from '../scheduling/schedulerRun'
import { GroupRelationshipRow } from './GroupRelationshipRow'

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
  return (
    <Reveal shown={leagues.length > 0} gapBefore={gap}>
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

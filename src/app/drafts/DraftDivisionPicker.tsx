import React, { useCallback, useMemo, useRef, useState } from 'react'
import { ScrollView, Text, View } from 'react-native'

import type { TeamStationClient } from '../../common/api'
import type { DraftBoard, DraftDivision } from '../../common/leagueDrafts'
import { Button, ListCard, ListRow } from '../components'
import { Expanding } from '../components/Expanding'
import { PagedListEmpty } from '../components/PagedListEnd'
import { PersonAffiliationLine } from '../components/PersonAffiliationLine'
import { StateCrossFade } from '../components/StateCrossFade'
import { EMPTY_PAGE, usePagedList } from '../hooks/usePagedList'
import { useTheme } from '../theme/ThemeContext'
import { UmpireHeading, useUmpireStyles } from '../umpires/shared'

const divisionId = (division: DraftDivision): string => division.id

/**
 * Adds every team of one division to a draft in setup: the divisions of its
 * season, each over its teams. Pressing one adds its teams and leaves; one
 * with no team, or none that is not in the draft already, cannot be pressed.
 * An add that fails says so under the head, and the page stays.
 *
 * A page of its own in its host, as `SeasonPoolPicker` is.
 */
export function DraftDivisionPicker({
  client,
  leagueId,
  board,
  onAdd,
  onBack
}: {
  client: TeamStationClient
  leagueId: string
  board: DraftBoard
  /** Adds the division's teams, and reads again whatever shows them. */
  onAdd: (division: DraftDivision) => Promise<void>
  /** Leaves the page: once added, or on Cancel. */
  onBack: () => void
}): React.ReactElement {
  const theme = useTheme()
  const s = useUmpireStyles()
  const adding = useRef(false)
  /** The draft's teams as they stood when a division was pressed. */
  const [before, setBefore] = useState<DraftBoard['teams']>()
  const [error, setError] = useState('')
  const list = usePagedList<DraftDivision>({
    listKey: JSON.stringify([leagueId, board.id]),
    keyOf: divisionId,
    read: useCallback(
      async () => ({
        ...EMPTY_PAGE,
        items: (await client.drafts.divisions(leagueId, board.id)).divisions
      }),
      [client, leagueId, board.id]
    )
  })
  const { rows } = list
  // While they are added the rows stay as they were pressed: the board that
  // has them is read before the page leaves, and would change its row first.
  const teams = before ?? board.teams
  const drafted = useMemo(() => new Set(teams.map(t => t.teamId)), [teams])
  const add = (division: DraftDivision): void => {
    if (adding.current) return
    adding.current = true
    setBefore(board.teams)
    setError('')
    onAdd(division)
      .then(onBack)
      .catch((e: unknown) => {
        adding.current = false
        setBefore(undefined)
        setError(e instanceof Error ? e.message : 'Could not add the teams.')
      })
  }
  const state =
    rows.length > 0
      ? 'divisions'
      : list.loading
        ? 'loading'
        : list.error != null
          ? 'failed'
          : 'none'
  return (
    <View
      testID="draft-division-picker"
      style={{ flex: 1, gap: theme.rem(0.45) }}
    >
      <View style={[HEAD, { gap: theme.rem(0.5) }]}>
        <View style={{ flexBasis: '100%' }}>
          <UmpireHeading>Add teams from division</UmpireHeading>
        </View>
        <Button
          compact
          kind="text"
          label="Cancel"
          textColor={theme.dangerColor}
          disabled={before != null}
          onPress={onBack}
        />
      </View>
      <Expanding
        testID="draft-division-error"
        gap={theme.rem(0.45)}
        open={error !== ''}
      >
        <Text accessibilityRole="alert" style={s.error}>
          {error}
        </Text>
      </Expanding>
      <StateCrossFade id={state} fill>
        {rows.length > 0 ? (
          <ScrollView testID="draft-division-list" style={{ flex: 1 }}>
            <ListCard>
              {rows.map(division => {
                const none = division.teams.length === 0
                const inDraft =
                  !none && division.teams.every(t => drafted.has(t.id))
                const off = none || inDraft
                const names = division.teams.map(t => t.name).join(' · ')
                return (
                  // A division whose teams somebody else adds or takes out
                  // while the page shows changes in place.
                  <StateCrossFade
                    key={division.id}
                    id={inDraft ? 'in draft' : 'offered'}
                  >
                    <ListRow
                      testID={'draft-division-row-' + division.id}
                      title={division.name}
                      group={{
                        kind: 'division',
                        id: division.id,
                        name: division.name,
                        uri: division.logoUrl,
                        leagueId,
                        leagueUri: division.leaguePictureUrl
                      }}
                      accessibilityLabel={[
                        division.name,
                        none ? 'No teams' : names,
                        ...(inDraft ? ['In draft'] : [])
                      ].join(', ')}
                      detail={none ? 'No teams' : undefined}
                      detailContent={
                        <PersonAffiliationLine
                          affiliations={names}
                          color={off ? theme.tertiaryTextColor : undefined}
                        />
                      }
                      badgeLabel={inDraft ? 'In draft' : undefined}
                      chevron={false}
                      disabled={off}
                      muted={off}
                      onPress={() => {
                        add(division)
                      }}
                    />
                  </StateCrossFade>
                )
              })}
            </ListCard>
          </ScrollView>
        ) : (
          <PagedListEmpty
            list={list}
            loadingWords={<Text style={s.hint}>Loading divisions…</Text>}
            failure="The divisions could not load."
            none={<Text style={s.hint}>This season has no divisions yet.</Text>}
          />
        )}
      </StateCrossFade>
    </View>
  )
}

/** The page's head: its title, and Cancel under it, to the right. */
const HEAD = {
  flexDirection: 'row',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'flex-end'
} as const

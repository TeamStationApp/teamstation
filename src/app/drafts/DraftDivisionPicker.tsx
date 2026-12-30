import React, { useCallback, useMemo, useState } from 'react'
import { ScrollView, Text, View } from 'react-native'

import type { TeamStationClient } from '../../common/api'
import type { DraftBoard, DraftDivision } from '../../common/leagueDrafts'
import { Button, ListRow } from '../components'
import { DisabledFade } from '../components/DisabledFade'
import { Expanding } from '../components/Expanding'
import { MotionListCard } from '../components/MotionListCard'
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
 * An add that fails says so under the head, and the page stays, over the
 * divisions read again: a team may have left its division since. No row can
 * be pressed from a press until then, and each looks it.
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
  /** From a press until the page leaves, or its divisions are read again. */
  const [busy, setBusy] = useState(false)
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
  const { rows, refresh } = list
  // While they are added the rows stay as they were pressed: the board that
  // has them is read before the page leaves, and would change its row first.
  const teams = before ?? board.teams
  const drafted = useMemo(() => new Set(teams.map(t => t.teamId)), [teams])
  const add = (division: DraftDivision): void => {
    if (busy) return
    setBusy(true)
    setBefore(board.teams)
    setError('')
    onAdd(division)
      .then(onBack)
      .catch(async (e: unknown) => {
        setBefore(undefined)
        setError(e instanceof Error ? e.message : 'Could not add the teams.')
        // The next press sends the teams its division has now. A read that
        // fails leaves the rows as they were, to be pressed again.
        await refresh()
        setBusy(false)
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
        <View style={{ flex: 1 }}>
          <UmpireHeading>Add teams from division</UmpireHeading>
        </View>
        <DisabledFade disabled={before != null}>
          <Button
            compact
            kind="text"
            label="Cancel"
            textColor={theme.dangerColor}
            disabled={before != null}
            style={LIT}
            onPress={onBack}
          />
        </DisabledFade>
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
            <MotionListCard>
              {rows.map(division => {
                const none = division.teams.length === 0
                const inDraft =
                  !none && division.teams.every(t => drafted.has(t.id))
                const off = busy || none || inDraft
                const names = division.teams.map(t => t.name).join(' · ')
                return (
                  // A division whose teams somebody else adds, takes out or
                  // moves while the page shows changes in place.
                  <StateCrossFade
                    key={division.id}
                    id={(inDraft ? 'in draft:' : 'offered:') + names}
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
                          muted={off}
                        />
                      }
                      badgeLabel={inDraft ? 'In draft' : undefined}
                      chevron={false}
                      disabled={off}
                      muted={off}
                      fadeMuted
                      onPress={() => {
                        add(division)
                      }}
                    />
                  </StateCrossFade>
                )
              })}
            </MotionListCard>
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

/** The page's head: its title, and Cancel beside it, at the right. */
const HEAD = { flexDirection: 'row', alignItems: 'center' } as const
/** Cancel's own opacity, which its `DisabledFade` holds in its place. */
const LIT = { opacity: 1 } as const

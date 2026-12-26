import React, { useCallback, useMemo, useState } from 'react'
import { FlatList, type ListRenderItem, Text, View } from 'react-native'

import type { TeamStationClient } from '../../common/api'
import {
  type SeasonPlayer,
  type SeasonPlayerChoice,
  seasonTeamsLine
} from '../../common/seasons'
import { Button, ListCard } from '../components'
import { CardThemeScope } from '../components/ActionRow'
import { Expanding } from '../components/Expanding'
import { listGap } from '../components/listGap'
import { PagedListEmpty, PagedListEnd } from '../components/PagedListEnd'
import { SaveAction } from '../components/SaveAction'
import { StateCrossFade } from '../components/StateCrossFade'
import { SwitchRow } from '../components/SwitchRow'
import { usePagedList } from '../hooks/usePagedList'
import { useTheme } from '../theme/ThemeContext'
import { UmpireHeading, useUmpireStyles } from '../umpires/shared'
import { useUnsavedWarning } from '../umpires/UmpireSelector'

/** The most rows the server answers in one read. */
const PAGE = 100
/** How far from the list's end the next page is read, in screens. */
const NEXT_PAGE_AT = 1.5
/** The id of the row that is everybody, which no player's is. */
const EVERYBODY = 'everybody'
const NOBODY: ReadonlySet<string> = new Set()
const playerId = (player: SeasonPlayer): string => player.userId

/**
 * Adds players of a season to one of its assessments or drafts: whom that
 * one may add, by name, each with a switch, under a first one, Everybody,
 * that turns them all on, those not yet loaded too. Nothing is written until
 * Add, which says how many it adds; Cancel leaves with nothing written. An
 * add that fails says so under the head and keeps every switch as it was.
 *
 * A page of its own in its host: the head stays in view above the list.
 */
export function SeasonPoolPicker({
  client,
  seasonId,
  offer,
  onAdd,
  onBack
}: {
  client: TeamStationClient
  seasonId: string
  /** The assessment or the draft that adds them. */
  offer: { forAssessment: string } | { forDraft: string }
  /** Adds them, and reads again whatever shows them. */
  onAdd: (choice: SeasonPlayerChoice) => Promise<void>
  /** Leaves the page: once added, or on Cancel. */
  onBack: () => void
}): React.ReactElement {
  const theme = useTheme()
  const s = useUmpireStyles()
  const [total, setTotal] = useState<number>()
  /** With Everybody on, `turned` are those turned off; else those turned on. */
  const [all, setAll] = useState(false)
  const [turned, setTurned] = useState(NOBODY)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const key = JSON.stringify([seasonId, offer])
  const list = usePagedList<SeasonPlayer>({
    listKey: key,
    keyOf: playerId,
    largestPage: PAGE,
    read: useCallback(
      async (cursor, count) => {
        const [season, asked] = JSON.parse(key) as [string, typeof offer]
        const page = await client.seasonPlayers(season, {
          ...asked,
          cursor: cursor ?? undefined,
          limit: count ?? PAGE
        })
        if (page.total != null) setTotal(page.total)
        return page
      },
      [client, key]
    )
  })
  const { rows, loadMore, refreshHeld } = list
  // Somebody no longer offered is neither added nor counted.
  const flipped = useMemo(
    () => rows.filter(row => turned.has(row.userId)).map(playerId),
    [rows, turned]
  )
  const count = all
    ? Math.max(0, (total ?? rows.length) - flipped.length)
    : flipped.length
  useUnsavedWarning(count > 0)
  const toggle = useCallback((id: string, on: boolean): void => {
    if (id === EVERYBODY) {
      setAll(on)
      setTurned(NOBODY)
      return
    }
    setTurned(held => {
      const next = new Set(held)
      if (!next.delete(id)) next.add(id)
      return next
    })
  }, [])
  const add = (): void => {
    if (busy || count === 0) return
    setBusy(true)
    setError('')
    onAdd(all ? { all: true, exceptIds: flipped } : { playerIds: flipped })
      .then(onBack)
      .catch((e: unknown) => {
        setError(e instanceof Error ? e.message : 'Could not add the players.')
        setBusy(false)
        // What was offered may have changed under the choice.
        refreshHeld().catch(() => undefined)
      })
  }
  const label = count === 0 ? 'Add' : `Add ${count.toLocaleString('en-US')}`
  const everybodyOn = all && flipped.length === 0
  const state =
    rows.length > 0
      ? 'players'
      : list.loading
        ? 'loading'
        : list.error != null
          ? 'failed'
          : 'nobody'
  const row = useCallback<ListRenderItem<SeasonPlayer>>(
    ({ item }) => (
      <ListCard>
        <CardThemeScope>
          <SwitchRow
            id={item.userId}
            title={item.name}
            subtitle={seasonTeamsLine(item.teams)}
            switchLabel={'Add ' + item.name}
            disabled={busy}
            value={turned.has(item.userId) !== all}
            onToggle={toggle}
          />
        </CardThemeScope>
      </ListCard>
    ),
    [all, busy, toggle, turned]
  )
  return (
    <View testID="season-pool-picker" style={{ flex: 1, gap: theme.rem(0.45) }}>
      {/* Turning a switch moves nothing here. The title has a line of its
          own: beside the buttons, a wider count would wrap it onto one more
          line, and push the whole list down under the finger that turned
          the switch. Add, under the title, is as wide at every count from
          none to thousands, so Cancel beside it stays where it is and the
          number alone changes, in the button's own cross-fade. */}
      <View testID="pool-picker-head" style={[HEAD, { gap: theme.rem(0.5) }]}>
        <View style={{ flexBasis: '100%' }}>
          <UmpireHeading>Add players from the season</UmpireHeading>
        </View>
        <Button
          compact
          kind="text"
          label="Cancel"
          textColor={theme.dangerColor}
          disabled={busy}
          onPress={onBack}
        />
        <StateCrossFade id={label} style={{ minWidth: theme.rem(6.75) }}>
          <SaveAction
            label={label}
            changed={count > 0}
            busy={busy}
            onPress={add}
          />
        </StateCrossFade>
      </View>
      <Expanding
        testID="season-pool-error"
        gap={theme.rem(0.45)}
        open={error !== ''}
      >
        <Text accessibilityRole="alert" style={s.error}>
          {error}
        </Text>
      </Expanding>
      <StateCrossFade id={state} fill>
        {rows.length > 0 ? (
          <FlatList
            testID="season-pool-list"
            data={rows}
            keyExtractor={playerId}
            renderItem={row}
            ItemSeparatorComponent={ROW_GAP}
            initialNumToRender={12}
            windowSize={5}
            onEndReachedThreshold={NEXT_PAGE_AT}
            onEndReached={() => {
              loadMore().catch(() => undefined)
            }}
            style={{ flex: 1 }}
            ListHeaderComponent={
              <View style={{ paddingBottom: theme.rem(theme.spaceSmRem) }}>
                <ListCard>
                  <CardThemeScope>
                    <SwitchRow
                      id={EVERYBODY}
                      title="Everybody"
                      subtitle={
                        total == null
                          ? undefined
                          : `${total.toLocaleString('en-US')} ${total === 1 ? 'player' : 'players'}`
                      }
                      switchLabel="Add everybody"
                      disabled={busy}
                      value={everybodyOn}
                      onToggle={toggle}
                    />
                  </CardThemeScope>
                </ListCard>
              </View>
            }
            ListFooterComponent={<PagedListEnd list={list} />}
          />
        ) : (
          <PagedListEmpty
            list={list}
            loadingLabel="Loading players"
            failure="The players could not load."
            none={
              <Text style={s.hint}>
                Everybody in the season who can be added has been.
              </Text>
            }
          />
        )}
      </StateCrossFade>
    </View>
  )
}

/** The space between the rows' cards. */
const ROW_GAP = listGap(theme => theme.spaceSmRem)

/** The page's head: its title, and under it Cancel and Add, to the right. */
const HEAD = {
  flexDirection: 'row',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'flex-end'
} as const

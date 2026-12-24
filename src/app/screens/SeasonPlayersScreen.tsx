import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { StyleSheet, Text, View } from 'react-native'
import Animated from 'react-native-reanimated'

import type { TeamStationClient } from '../../common/api'
import { HttpError } from '../../common/errors'
import type { SeasonPlayer } from '../../common/seasons'
import {
  DangerText,
  ListCard,
  PersonEmblem,
  Screen,
  SectionHeader
} from '../components'
import { ActionRow, CardThemeScope } from '../components/ActionRow'
import { InPlaceFade } from '../components/InPlaceFade'
import { PagedList } from '../components/PagedList'
import { PagedListEmpty, PagedListEnd } from '../components/PagedListEnd'
import { FADE_IN, FADE_OUT, useGoneRow } from '../components/presenceMotion'
import { Reveal } from '../components/Reveal'
import { useSceneShown } from '../components/sceneShown'
import {
  useColumnSide,
  useDockBottom,
  useScreenBottom
} from '../components/Screen'
import { SEARCH_FIELD_HEIGHT, SearchField } from '../components/SearchField'
import { useConfirmedAction } from '../components/useConfirmedAction'
import { useMotionPreference } from '../components/useMotionPreference'
import { useReducedSwap } from '../components/useReducedSwap'
import { useTitleHandoff } from '../components/useTitleHandoff'
import { useDebouncedValue } from '../hooks/useDebouncedValue'
import { usePagedList } from '../hooks/usePagedList'
import { useReadSignal } from '../hooks/useReadSignal'
import { CANDIDATE_DEBOUNCE_MS } from '../hooks/useRosterCandidates'
import { useStableCallback } from '../hooks/useStableCallback'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { AddSeasonPlayerScene } from './AddSeasonPlayerScene'
import { dismissKeyboard } from './SearchDock'
import {
  SearchFieldClearance,
  SearchFieldDock,
  searchFieldOnTop
} from './SearchFieldDock'

export interface SeasonPlayersScreenProps {
  client: TeamStationClient
  seasonId: string
}

/** The most rows the server answers in one read. */
const LARGEST_PAGE = 100
/** The most characters of a name the server takes. */
const QUERY_MAX = 100
/** A row's height before it has been measured. */
const ROW_HEIGHT = 84
const NOBODY: ReadonlySet<string> = new Set()
const playerId = (player: SeasonPlayer): string => player.userId

/**
 * Everybody in a season, for its league's administrators: whoever plays on
 * one of its teams and whoever was added straight to it, each once, by name.
 * They search it, add people of the league to it, and take back those added.
 */
export function SeasonPlayersScreen({
  client,
  seasonId
}: SeasonPlayersScreenProps): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const handoff = useTitleHandoff('Players')
  const top = searchFieldOnTop()
  const bottom = useDockBottom()
  const pageBottom = useScreenBottom()
  const side = useColumnSide()
  const sceneShown = useSceneShown()
  const [dockHeight, setDockHeight] = useState(SEARCH_FIELD_HEIGHT)
  const [name, setName] = useState('')
  const [total, setTotal] = useState<number>()
  const [query, setQuery] = useState('')
  const asked = useDebouncedValue(
    query.trim().slice(0, QUERY_MAX),
    CANDIDATE_DEBOUNCE_MS
  )
  const [adding, setAdding] = useState(false)
  /** Added while the scene is up: they grow in once it is closed. */
  const joined = useRef(new Set<string>())
  /** Taken back, whose rows are closing. */
  const [leaving, setLeaving] = useState(NOBODY)

  useEffect(() => {
    let current = true
    client.season(seasonId).then(
      season => {
        if (current) setName(season.name)
      },
      // The line goes without it: what failed, the list says.
      () => undefined
    )
    return () => {
      current = false
    }
  }, [client, seasonId])

  const signal = useReadSignal(`${seasonId} ${asked}`)
  const list = usePagedList<SeasonPlayer>({
    listKey: `${seasonId} ${asked}`,
    keyOf: playerId,
    largestPage: LARGEST_PAGE,
    read: useCallback(
      async (cursor, count) => {
        const page = await client.seasonPlayers(seasonId, {
          q: asked,
          cursor: cursor ?? undefined,
          limit: count,
          signal: signal()
        })
        if (page.total != null) setTotal(page.total)
        return page
      },
      [client, seasonId, asked, signal]
    )
  })
  const { rows, loadMore, refresh, refreshHeld, remove, update } = list
  const refused = list.error instanceof HttpError && list.error.status === 403
  const confirmation = useConfirmedAction(client, seasonId, {
    keepDrawn: true
  })
  const { open } = confirmation

  /** Counts and reads those added. */
  const take = (count: number): void => {
    // Nobody offered was in the season, so each one is one more.
    setTotal(held => (held == null ? held : held + count))
    ;(rows.length === 0 ? refresh() : refreshHeld()).catch(() => undefined)
  }
  const close = (): void => {
    setAdding(false)
    if (joined.current.size > 0) take(joined.current.size)
  }
  const add = useStableCallback((userId: string): void => {
    joined.current.add(userId)
    // The scene was closed while they were being added.
    if (!adding) take(1)
  })

  // With Reduce Motion a row does not close: the list fades out as it stood,
  // and back in without it.
  const reduced = useMotionPreference(true)
  const [dropped, setDropped] = useState(0)
  const drop = useCallback(
    (userId: string): void => {
      remove(userId)
      setDropped(count => count + 1)
      // They may be added again, and then stand here again.
      setLeaving(held => {
        const next = new Set(held)
        next.delete(userId)
        return next
      })
    },
    [remove]
  )
  const gone = useGoneRow(drop)
  // Once nobody is left, the list gives way to the words for that instead.
  const { drawn, fade } = useReducedSwap(
    rows,
    rows.length === 0 ? undefined : String(dropped)
  )

  const takeBack = useCallback(
    (player: SeasonPlayer): void => {
      const rostered = player.teams.length > 0
      open({
        title: `Remove ${player.name} from this season?`,
        detail: rostered
          ? 'They stay in the season while they are on one of its teams.'
          : 'They leave the season’s players. You can add them again.',
        label: `Remove ${player.name}`,
        fallback: 'The player could not be removed. Try again.',
        run: async current => {
          await client.removeSeasonPlayer(seasonId, player.userId)
          if (!current()) return
          if (rostered) {
            update(player.userId, held => ({ ...held, added: false }))
            return
          }
          setTotal(held => (held == null ? held : held - 1))
          if (reduced) drop(player.userId)
          else setLeaving(held => new Set(held).add(player.userId))
        }
      })
    },
    [client, drop, open, reduced, seasonId, update]
  )
  const row = useCallback(
    (player: SeasonPlayer) => (
      <PlayerRow
        player={player}
        shown={!leaving.has(player.userId)}
        joined={joined.current}
        busy={confirmation.busy}
        onGone={gone}
        onRemove={takeBack}
      />
    ),
    [confirmation.busy, gone, leaving, takeBack]
  )
  const extraData = useMemo(
    () => ({ busy: confirmation.busy, leaving }),
    [confirmation.busy, leaving]
  )

  const line = [
    ...(name === '' ? [] : [name]),
    ...(total == null
      ? []
      : [
          `${total.toLocaleString('en-US')} ${total === 1 ? 'player' : 'players'}`
        ])
  ].join(' · ')
  const state =
    drawn.length > 0
      ? `players ${asked}`
      : list.loading
        ? 'loading'
        : list.error != null
          ? 'failed'
          : `nobody ${asked}`
  const field = (
    <SearchField
      testID="Season player search"
      placeholder="Search players"
      value={query}
      onChangeText={setQuery}
      autoCapitalize="words"
    />
  )
  return (
    <View style={styles.fill}>
      <Screen
        pagedList
        onScroll={handoff.handleScroll}
        onScrollBeginDrag={top ? undefined : dismissKeyboard}
      >
        <View style={styles.page}>
          <View style={styles.head}>
            <View ref={handoff.ref} collapsable={false}>
              <Text accessibilityRole="header" style={styles.title}>
                Players
              </Text>
            </View>
            <InPlaceFade id={line}>
              <Text style={styles.line}>{line === '' ? ' ' : line}</Text>
            </InPlaceFade>
          </View>
          <InPlaceFade id={refused ? 'refused' : 'players'}>
            {refused ? (
              <Text accessibilityRole="alert" style={styles.line}>
                Only this league’s administrators can see a season’s players.
              </Text>
            ) : (
              <View style={styles.page}>
                <SectionHeader
                  title="In this season"
                  awaitsActions
                  actions={
                    total == null
                      ? undefined
                      : [
                          {
                            label: 'Add Player',
                            accessibilityLabel: 'Add Player to this season',
                            onPress: () => {
                              joined.current.clear()
                              setAdding(true)
                            }
                          }
                        ]
                  }
                />
                {top && field}
                <InPlaceFade id={state}>
                  {drawn.length > 0 ? (
                    <Animated.View style={fade}>
                      <PagedList
                        data={drawn}
                        keyOf={playerId}
                        renderItem={row}
                        extraData={extraData}
                        estimatedItemSize={ROW_HEIGHT}
                        footer={<PagedListEnd list={list} />}
                        onEndReached={() => {
                          loadMore().catch(() => undefined)
                        }}
                      />
                    </Animated.View>
                  ) : (
                    <PagedListEmpty
                      list={list}
                      loadingLabel="Loading players"
                      failure="The players could not load."
                      none={
                        <Text style={styles.line}>
                          {asked === ''
                            ? 'No players in this season yet'
                            : `No players match “${asked}”.`}
                        </Text>
                      }
                    />
                  )}
                </InPlaceFade>
              </View>
            )}
          </InPlaceFade>
          {/* The last row clears the floating dock, and the keyboard. */}
          {!top && !refused && (
            <SearchFieldClearance
              dockHeight={dockHeight}
              under={bottom - pageBottom}
            />
          )}
        </View>
      </Screen>
      {!top && !refused && (
        <Animated.View
          entering={FADE_IN}
          exiting={FADE_OUT}
          pointerEvents="box-none"
          style={StyleSheet.absoluteFill}
        >
          <SearchFieldDock
            bottom={bottom}
            active={sceneShown}
            side={side}
            field={field}
            onHeight={setDockHeight}
          />
        </Animated.View>
      )}
      <AddSeasonPlayerScene
        client={client}
        seasonId={seasonId}
        visible={adding}
        onAdded={add}
        onClose={close}
      />
      {confirmation.sheet}
    </View>
  )
}

/**
 * One player, in a card of their own. The gap under the card is inside its
 * `Reveal`, so it closes with the row. Remove is for whoever was added
 * straight to the season; taken back while on one of its teams, they keep
 * their row and it fades where it stood. Its room stays, as their teams
 * beside it would wrap anew in the wider row and change its height.
 */
function PlayerRow({
  player,
  shown,
  joined,
  busy,
  onGone,
  onRemove
}: {
  player: SeasonPlayer
  shown: boolean
  /** Those just added, each until their row has been drawn. */
  joined: Set<string>
  busy: boolean
  onGone: (userId: string) => void
  onRemove: (player: SeasonPlayer) => void
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const { userId, name, teams, added } = player
  const [appear] = useState(() => joined.has(userId))
  useEffect(() => {
    joined.delete(userId)
  }, [joined, userId])
  // Whether Remove has stood here, to fade away; its size as it stood.
  const removable = useRef(added)
  if (added) removable.current = true
  const room = useRef<{ width: number; height: number } | undefined>(undefined)
  return (
    <Reveal
      shown={shown}
      appear={appear}
      onGone={() => {
        onGone(userId)
      }}
    >
      <View style={styles.card}>
        <CardThemeScope>
          <ListCard>
            <ActionRow
              title={name}
              detail={
                teams.length === 0
                  ? 'Not on a team'
                  : teams
                      .map(team => `${team.name} · ${team.division}`)
                      .join(', ')
              }
              leading={
                <PersonEmblem
                  userId={userId}
                  name={name}
                  uri={player.avatarUrl}
                />
              }
              end={
                removable.current ? (
                  <InPlaceFade
                    id={added ? 'remove' : 'none'}
                    anchor="end"
                    style={added ? undefined : room.current}
                  >
                    {added ? (
                      <View
                        onLayout={event => {
                          const { width, height } = event.nativeEvent.layout
                          room.current = { width, height }
                        }}
                      >
                        <DangerText
                          label="Remove"
                          accessibilityLabel={`Remove ${name} from this season`}
                          disabled={busy}
                          style={styles.remove}
                          onPress={() => {
                            onRemove(player)
                          }}
                        />
                      </View>
                    ) : null}
                  </InPlaceFade>
                ) : undefined
              }
            />
          </ListCard>
        </CardThemeScope>
      </View>
    </Reveal>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  fill: { flex: 1 },
  page: { gap: theme.rem(theme.spaceMdRem) },
  head: { gap: theme.rem(0.25) },
  title: {
    fontSize: theme.rem(1.5),
    color: theme.primaryTextColor,
    fontFamily: theme.semiBoldTextFont
  },
  line: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.875),
    color: theme.secondaryTextColor
  },
  card: { paddingBottom: theme.rem(theme.spaceSmRem) },
  remove: { minWidth: 48, alignItems: 'center' as const }
}))

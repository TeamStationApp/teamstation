import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ActivityIndicator, Pressable, Text, View } from 'react-native'

import type { TeamStationClient } from '../../common/api'
import type { VenueSummary } from '../../common/venues'
import {
  Badge,
  Button,
  Card,
  Screen,
  useDockBottom,
  useScreenBottom
} from '../components'
import { ButtonIcon } from '../components/ButtonIcon'
import { InPlaceFade } from '../components/InPlaceFade'
import { Moved, MoveScope } from '../components/Moved'
import { MovedReveal } from '../components/MovedReveal'
import { NameLine } from '../components/NameLine'
import { Reveal, useLeaving } from '../components/Reveal'
import { useSceneReveals, useSceneShown } from '../components/sceneShown'
import { useColumnSide } from '../components/Screen'
import { SEARCH_FIELD_HEIGHT, SearchField } from '../components/SearchField'
import { useDebouncedValue } from '../hooks/useDebouncedValue'
import { useLatestRequest } from '../hooks/useLatestRequest'
import { currentPosition, type Position } from '../platform/currentPosition'
import { markLeagueChanged } from '../scheduling/schedulerRun'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { dismissKeyboard } from './SearchDock'
import {
  SearchFieldClearance,
  SearchFieldDock,
  searchFieldOnTop
} from './SearchFieldDock'

/** How long typing pauses before it is searched for. */
const SEARCH_PAUSE_MS = 500

type Group = VenueSummary['group']
const GROUPS = ['yours', 'claimed', 'unclaimed'] as const
const GROUP_TITLES: Record<Group, string> = {
  yours: 'Your leagues’ venues',
  claimed: 'Claimed venues',
  unclaimed: 'Unclaimed venues'
}

/**
 * The group a venue is listed in. For one league, its own venues are the
 * first group, and any other venue is claimed or not, whoever claimed it.
 */
function groupOf(item: VenueSummary, forLeague: boolean): Group {
  if (!forLeague) return item.group
  if (item.league) return 'yours'
  return item.group === 'unclaimed' ? 'unclaimed' : 'claimed'
}

const keyOf = (item: VenueSummary): string => item.id ?? item.placeId

/**
 * Finds venues. It opens on the person's leagues' venues and the claimed
 * venues near them; a search adds unclaimed venues and places from Google
 * Maps after those. For one league (`leagueId`) it opens on the venues that
 * league claims or uses alone, and a search adds the others.
 */
export function FieldManagerScreen({
  client,
  leagueId,
  runLeagueId,
  onOpenVenue,
  onOpenPlace,
  locate = currentPosition
}: {
  client: TeamStationClient
  /** The league whose venues these are. */
  leagueId?: string
  /** The league whose Auto-Scheduler opened this, when it is another one. */
  runLeagueId?: string
  onOpenVenue: (venueId: string) => void
  onOpenPlace: (placeId: string) => void
  /** Where the person is, for "nearby"; the device's position by default. */
  locate?: () => Promise<Position | null>
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const gap = theme.rem(1)
  const bottom = useDockBottom()
  const pageBottom = useScreenBottom()
  const side = useColumnSide()
  const shown = useSceneShown()
  const [dockHeight, setDockHeight] = useState(SEARCH_FIELD_HEIGHT)
  // A browser has no keyboard to rise over: the field is on top.
  const top = searchFieldOnTop()
  const [query, setQuery] = useState('')
  // Cleared, the first list comes back at once.
  const asked = useDebouncedValue(query, query === '' ? 0 : SEARCH_PAUSE_MS)
  const [position, setPosition] = useState<Position | null | undefined>()
  /** The last answer, and what was searched for. */
  const [answer, setAnswer] = useState<{
    query: string
    items: VenueSummary[]
  }>()
  const [leagueName, setLeagueName] = useState('')
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  const begin = useLatestRequest()
  useEffect(() => {
    let active = true
    locate().then(
      found => {
        if (active) setPosition(found)
      },
      () => {
        if (active) setPosition(null)
      }
    )
    return () => {
      active = false
    }
  }, [locate])
  useEffect(() => {
    if (leagueId == null) return
    let active = true
    client.leagueBrief(leagueId).then(
      ({ group }) => {
        if (active) setLeagueName(group.name)
      },
      // Without it the page still works, unnamed.
      () => undefined
    )
    return () => {
      active = false
    }
  }, [client, leagueId])
  const load = useCallback(
    (search: string, near: Position | null) => {
      const current = begin()
      setError('')
      client
        .venues({
          query: search,
          near: near ?? undefined,
          ...(leagueId == null ? {} : { leagueIds: [leagueId] })
        })
        .then(found => {
          if (current()) setAnswer({ query: search.trim(), items: found })
        })
        .catch(() => {
          if (current()) setError('Venues could not load. Try again.')
        })
    },
    [client, leagueId, begin]
  )
  // Lists at once, without waiting for a location prompt the person may
  // never answer; a position, when it comes, sorts the list by distance. And
  // again on coming back from a venue, which may have been claimed there.
  const reveals = useSceneReveals()
  useEffect(() => {
    load(asked, position ?? null)
  }, [asked, position, revision, reveals, load])
  const forLeague = leagueId != null
  const items = answer?.items
  const searching = query.trim() !== ''
  const groups = useMemo(
    () =>
      GROUPS.map(group => ({
        group,
        rows:
          // One league's list holds other venues only for a search.
          forLeague && !searching && group !== 'yours'
            ? []
            : (items ?? []).filter(item => groupOf(item, forLeague) === group)
      })),
    [items, forLeague, searching]
  )
  const titleOf = (group: Group): string =>
    group === 'yours' && forLeague
      ? leagueName === ''
        ? 'The league’s venues'
        : `${leagueName} venues`
      : group === 'claimed' && !searching && position != null
        ? 'Claimed venues nearby'
        : GROUP_TITLES[group]
  // The same one from letter to letter, so typing draws no venue again.
  const openers = useRef({ onOpenPlace, onOpenVenue })
  openers.current = { onOpenPlace, onOpenVenue }
  const open = useCallback(
    (item: VenueSummary): void => {
      // Whatever is changed there, the run reads that league's fields again.
      if (leagueId != null && runLeagueId != null)
        markLeagueChanged(client, leagueId)
      if (item.id == null) openers.current.onOpenPlace(item.placeId)
      else openers.current.onOpenVenue(item.id)
    },
    [client, leagueId, runLeagueId]
  )
  const none =
    answer?.query === ''
      ? 'No claimed venues yet. Search for a park, school or address to claim one.'
      : 'No venues match. Try another name or an address.'
  const nearbyNote = !forLeague && position === null && query === ''
  const loading = items == null && error === ''
  const field = (
    <SearchField
      testID="Field Manager search field"
      placeholder="Search venues"
      value={query}
      onChangeText={setQuery}
      autoCapitalize="words"
    />
  )
  return (
    <View style={styles.fill}>
      <Screen onScrollBeginDrag={top ? undefined : dismissKeyboard}>
        <MoveScope
          style={styles.page}
          // What comes and goes above something else on the page.
          arrangement={[
            leagueName,
            nearbyNote,
            error,
            loading,
            items?.length === 0 && none,
            ...groups.map(({ rows }) => rows.map(keyOf).join(' '))
          ].join('\n')}
        >
          <View>
            <Text accessibilityRole="header" style={styles.title}>
              Field Manager
            </Text>
            {forLeague && <NameLine name={leagueName} style={styles.note} />}
          </View>
          {top && <Moved>{field}</Moved>}
          <Reveal shown={nearbyNote} gapBefore={gap}>
            <Text style={styles.note}>
              Allow location access to see claimed venues near you. Your
              leagues’ venues are listed either way.
            </Text>
          </Reveal>
          <MovedReveal
            shown={error !== ''}
            gapBefore={gap}
            style={styles.errorRow}
          >
            <Text accessibilityRole="alert" style={styles.error}>
              {error}
            </Text>
            <Button
              label="Retry"
              kind="secondary"
              small
              onPress={() => {
                setRevision(value => value + 1)
              }}
            />
          </MovedReveal>
          <MovedReveal still appear shown={loading} gapBefore={gap}>
            <ActivityIndicator accessibilityLabel="Loading venues" />
          </MovedReveal>
          <MovedReveal
            resizes
            shown={items?.length === 0}
            size={none}
            gapBefore={gap}
          >
            <InPlaceFade id={none}>
              <Text style={styles.note}>{none}</Text>
            </InPlaceFade>
          </MovedReveal>
          <View style={styles.groups}>
            {groups.map(({ group, rows }) => (
              <VenueGroup
                key={group}
                title={titleOf(group)}
                rows={rows}
                onOpen={open}
              />
            ))}
          </View>
          {!top && (
            <SearchFieldClearance
              dockHeight={dockHeight}
              under={bottom - pageBottom}
            />
          )}
        </MoveScope>
      </Screen>
      {!top && (
        <SearchFieldDock
          bottom={bottom}
          active={shown}
          side={side}
          field={field}
          onHeight={setDockHeight}
        />
      )}
    </View>
  )
}

/**
 * A titled group of venues. Each grows in and shrinks out by itself, and the
 * title with the first and the last of them. Memoized: a letter typed in the
 * search draws none of them.
 */
const VenueGroup = React.memo(function VenueGroup({
  title,
  rows,
  onOpen
}: {
  title: string
  rows: VenueSummary[]
  onOpen: (item: VenueSummary) => void
}): React.ReactElement {
  const styles = getStyles(useTheme())
  const { entries, gone } = useLeaving(rows, keyOf)
  return (
    <>
      <MovedReveal
        shown={rows.length > 0}
        size={title}
        style={styles.groupHead}
      >
        <InPlaceFade id={title} stays>
          <Text accessibilityRole="header" style={styles.groupTitle}>
            {title}
          </Text>
        </InPlaceFade>
      </MovedReveal>
      {entries.map(({ key, item, shown, fresh }) => (
        <MovedReveal
          key={key}
          shown={shown}
          appear={fresh}
          size={JSON.stringify(item)}
          style={styles.groupRow}
          onGone={() => {
            gone(key)
          }}
        >
          <VenueCard
            item={item}
            onPress={() => {
              onOpen(item)
            }}
          />
        </MovedReveal>
      ))}
    </>
  )
})

/** One venue in a list: its name and address, and who owns it. */
export function VenueCard({
  item,
  onPress
}: {
  item: VenueSummary
  onPress: () => void
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  return (
    <Card style={styles.card}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Open ${item.name}`}
        onPress={onPress}
        style={styles.cardBody}
      >
        <View style={styles.tile}>
          <ButtonIcon name="stadium" size={1.5} />
        </View>
        <View style={styles.cardText}>
          <Text style={styles.name} numberOfLines={1}>
            {item.name}
          </Text>
          {item.address !== '' && (
            <Text style={styles.address} numberOfLines={2}>
              {item.address}
            </Text>
          )}
          <View style={styles.pills}>
            {item.owners.map(owner => (
              <Badge key={owner.claimId} label={owner.name} tone="win" />
            ))}
            {item.pendingClaim && <Badge label="Claim pending" tone="honour" />}
            {!item.claimed && !item.pendingClaim && <Badge label="Unclaimed" />}
            {item.distanceKm != null && (
              <Text style={styles.distance}>{item.distanceKm} km</Text>
            )}
          </View>
        </View>
        <ButtonIcon name="chevron_right" size={1.25} />
      </Pressable>
    </Card>
  )
}

export const getStyles = cacheStyles((theme: Theme) => ({
  fill: { flex: 1 },
  page: { gap: theme.rem(1) },
  title: {
    fontFamily: theme.primaryTextFont,
    fontSize: theme.rem(1.75),
    color: theme.primaryTextColor
  },
  note: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.9375),
    color: theme.secondaryTextColor
  },
  errorRow: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: theme.rem(0.75)
  },
  error: {
    flex: 1,
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.9375),
    color: theme.dangerColor
  },
  // Each part holds the gap above it, which comes and goes with it: the
  // page's own is taken back.
  groups: { marginTop: -theme.rem(1) },
  groupHead: { paddingTop: theme.rem(1) },
  groupRow: { paddingTop: theme.rem(0.75) },
  groupTitle: {
    fontFamily: theme.boldTextFont,
    fontSize: theme.rem(0.75),
    letterSpacing: 1,
    textTransform: 'uppercase' as const,
    color: theme.secondaryTextColor
  },
  card: { padding: 0 },
  cardBody: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: theme.rem(0.75),
    padding: theme.rem(0.875),
    minHeight: theme.rem(3)
  },
  tile: {
    width: theme.rem(2.75),
    height: theme.rem(2.75),
    borderRadius: theme.rem(0.75),
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    backgroundColor: theme.containerBackgroundColor
  },
  cardText: { flex: 1, gap: theme.rem(0.25) },
  name: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(1),
    color: theme.primaryTextColor
  },
  address: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.875),
    color: theme.secondaryTextColor
  },
  pills: {
    flexDirection: 'row' as const,
    flexWrap: 'wrap' as const,
    alignItems: 'center' as const,
    gap: theme.rem(0.375),
    marginTop: theme.rem(0.25)
  },
  distance: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.8125),
    color: theme.secondaryTextColor
  }
}))

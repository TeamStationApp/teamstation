import React, { useCallback, useRef, useState } from 'react'
import { Text, View } from 'react-native'

import type { TeamStationClient } from '../../common/api'
import type { GroupRef } from '../../common/groupCreation'
import {
  readEverySeason,
  type SeasonDetail,
  type SeasonDivision,
  type SeasonSummary
} from '../../common/seasons'
import { seasonPeriodLabel } from '../../common/seasonTimeFrames'
import {
  Button,
  Card,
  GroupEmblem,
  ListCard,
  ListRow,
  Screen,
  SectionHeader,
  SettingsGear
} from '../components'
import { CardThemeScope } from '../components/ActionRow'
import { ChoiceSheet } from '../components/ChoiceSheet'
import { KindPill } from '../components/KindPill'
import { SearchField } from '../components/SearchField'
import { useTitleHandoff } from '../components/useTitleHandoff'
import { useLatestRequest } from '../hooks/useLatestRequest'
import { useNoticedRead } from '../hooks/useNoticedRead'
import { RosterDrag, RosterDragGroup, RosterGrip } from '../scoring/RosterDrag'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { moveDivision } from '../umpires/UmpireRequirementsScreen'
import {
  type ExistingDivision,
  rankExistingDivisions,
  searchExistingDivisions
} from './existingDivisions'
import type { GroupLinkChoice } from './GroupScreen'

export interface SeasonScreenProps {
  client: TeamStationClient
  seasonId: string
  onOpenLeague: (league: GroupRef) => void
  onOpenDivision: (division: GroupRef) => void
  /** Season settings, from the hero's gear. */
  onSettings: (seasonId: string) => void
  /** The division form, for a division made in this season of the league. */
  onCreateDivision: (league: GroupRef, seasonId: string) => void
  /** A division with no league, linked into the league and this season. */
  onLink: (choice: GroupLinkChoice) => void
  /** The league's Auto-Scheduler, for its admins. */
  onAutoScheduler?: (league: GroupRef) => void
}

/** What the "+" menu has open: itself, or one of its sheets. */
type Menu = 'add' | 'copy' | 'existing'

/**
 * A league's season: its name, dates and league, then its divisions in the
 * season's order. Its admins sort them, add to them, and reach the league's
 * Auto-Scheduler below them.
 *
 * It holds no socket scope: it reads when first shown and each time it is
 * shown again (`useNoticedRead`).
 */
export function SeasonScreen(props: SeasonScreenProps): React.ReactElement {
  const { client, seasonId } = props
  const theme = useTheme()
  const styles = getStyles(theme)
  const [season, setSeason] = useState<SeasonDetail | undefined>()
  const [error, setError] = useState('')
  const [actionError, setActionError] = useState('')
  const [busy, setBusy] = useState(false)
  const working = useRef(false)
  /** In Sort mode, the order arranged, by id, which Done sends. */
  const [order, setOrder] = useState<string[] | undefined>()
  const [menu, setMenu] = useState<Menu | undefined>()
  /** The league's other seasons, newest-ending first, once read. */
  const [others, setOthers] = useState<SeasonSummary[] | undefined>()
  /** The league's divisions not in this season, for Add existing division. */
  const [existing, setExisting] = useState<ExistingDivision[]>([])
  /** What Add existing division's search holds. */
  const [existingQuery, setExistingQuery] = useState('')
  /**
   * A copy's retry key, by this season and the one it copies from, until the
   * copy answers: chosen again after a failure, a copy that was made but
   * whose answer was lost answers as it did, and is not made twice.
   */
  const copyKeys = useRef(new Map<string, string>())
  const handoff = useTitleHandoff(season?.name ?? '')
  const begin = useLatestRequest()
  /** Reads the season; a `quiet` read that fails leaves the screen as it is. */
  const load = useCallback(
    async (quiet = false): Promise<void> => {
      const current = begin()
      try {
        const read = await client.season(seasonId)
        if (!current()) return
        setSeason(read)
        setError('')
      } catch (caught) {
        if (!current() || quiet) return
        setError(
          caught instanceof Error
            ? caught.message
            : 'The season could not load.'
        )
      }
    },
    [begin, client, seasonId]
  )
  useNoticedRead(load)

  /**
   * Runs one change at a time; its answer, when it is the season, is shown,
   * then `saved` runs. While one runs, nothing that starts another is offered.
   */
  const run = (
    change: () => Promise<SeasonDetail | undefined>,
    saved?: () => void
  ): void => {
    if (working.current) return
    working.current = true
    setBusy(true)
    setActionError('')
    change()
      .then(answer => {
        if (answer != null) setSeason(answer)
        saved?.()
      })
      .catch((caught: unknown) => {
        setActionError(
          caught instanceof Error ? caught.message : 'That did not work. Retry.'
        )
      })
      .finally(() => {
        working.current = false
        setBusy(false)
      })
  }

  /** The league's seasons but this one, for the copy and add sheets. */
  const readOthers = (leagueId: string): void => {
    Promise.all([
      readEverySeason(client, leagueId),
      client.group({ kind: 'league', id: leagueId })
    ])
      .then(([seasons, league]) => {
        setExisting(
          rankExistingDivisions(
            league.children
              .filter(
                child =>
                  child.kind === 'division' && child.season?.id !== seasonId
              )
              .map(child => ({
                id: child.id,
                name: child.name,
                startsOn: child.startsOn ?? null,
                endsOn: child.endsOn ?? null,
                seasonName: child.season?.name ?? null
              }))
          )
        )
        setOthers(seasons.filter(other => other.id !== seasonId))
      })
      .catch((caught: unknown) => {
        setMenu(undefined)
        setActionError(
          caught instanceof Error
            ? caught.message
            : 'The seasons could not load.'
        )
      })
  }

  // A read that fails is shown in the season's place, even once one has
  // loaded: a season deleted elsewhere offers nothing to act on.
  if (season == null || error !== '')
    return (
      <Screen>
        {error === '' ? (
          <Text style={styles.muted}>Loading…</Text>
        ) : (
          <View style={styles.section}>
            <Text accessibilityRole="alert" style={styles.error}>
              {error}
            </Text>
            <Button
              label="Retry season"
              kind="secondary"
              onPress={() => {
                load().catch(() => undefined)
              }}
            />
          </View>
        )}
      </Screen>
    )

  const league: GroupRef = { kind: 'league', id: season.league.id }
  const leagueEmblem = {
    kind: 'league' as const,
    id: season.league.id,
    name: season.league.name,
    uri: season.league.logoUrl
  }
  const sorting = order != null && season.canManage
  // The season read again while it is sorted keeps up the order arranged, so
  // Done still lists every division once, as the server asks.
  const shown = sorting ? arranged(order, season.divisions) : season.divisions
  const startSort = (): void => {
    setActionError('')
    setOrder(season.divisions.map(division => division.id))
  }
  /** Moves the division at `from` in the order arranged to before `to`. */
  const arrange = (from: number, to: number): void => {
    setOrder(held =>
      held == null
        ? held
        : moveDivision(arranged(held, season.divisions), from, to).map(
            division => division.id
          )
    )
  }
  // The order arranged stays on show until the save answers: it is the
  // season's then, and after a failure it is still there to save again. A
  // save refused because the season's divisions changed meanwhile, here or
  // elsewhere, reads them again first, so the next Done lists them all.
  const finishSort = (): void => {
    const ids = shown.map(division => division.id)
    if (ids.join() === season.divisions.map(division => division.id).join()) {
      setOrder(undefined)
      return
    }
    run(
      async () => {
        try {
          return await client.sortSeasonDivisions(seasonId, ids)
        } catch (caught) {
          await load(true)
          throw caught
        }
      },
      () => {
        setOrder(undefined)
      }
    )
  }
  const divisionRow = (
    division: SeasonDivision,
    index: number
  ): React.ReactElement => {
    const row = (
      <ListRow
        title={division.name}
        accessibilityLabel={`Open ${division.name}`}
        group={{
          kind: 'division',
          id: division.id,
          leagueId: season.leagueId,
          name: division.name,
          uri: division.logoUrl,
          leagueUri: division.leaguePictureUrl
        }}
        onPress={() => {
          props.onOpenDivision({ kind: 'division', id: division.id })
        }}
      />
    )
    if (!sorting) return <View key={division.id}>{row}</View>
    return (
      <RosterDrag
        key={division.id}
        playerId={index + 1}
        targetId={`division-${index}`}
        label={`Reorder ${division.name}`}
        roleDescription="draggable division row"
        insertionLabel="Division insertion point"
        insertion="row"
        immediate
        immediateMouseDrag
        onDropPlayer={(id, edge) => {
          arrange(id - 1, index + (edge === 'after' ? 1 : 0))
        }}
        onReorder={delta => {
          arrange(index, delta > 0 ? index + delta + 1 : index + delta)
        }}
      >
        <View style={[styles.dragRow, styles.cardSurface]}>
          <View style={styles.grip}>
            <RosterGrip
              label={`Drag ${division.name}`}
              color={theme.secondaryTextColor}
            />
          </View>
          <View style={styles.dragContent}>{row}</View>
        </View>
      </RosterDrag>
    )
  }
  const list = <ListCard>{shown.map(divisionRow)}</ListCard>
  const copyFrom = others ?? []
  return (
    <Screen onScroll={handoff.handleScroll}>
      <View style={styles.page}>
        <Card style={styles.identity}>
          <CardThemeScope>
            <View style={styles.identityTop}>
              <GroupEmblem {...leagueEmblem} size={2.25} />
              <View ref={handoff.ref} collapsable={false} style={styles.words}>
                <Text style={styles.name}>{season.name}</Text>
              </View>
              <KindPill label="Season" />
              {season.canManage && (
                <SettingsGear
                  label="Season settings"
                  onPress={() => {
                    props.onSettings(seasonId)
                  }}
                />
              )}
            </View>
            <Text style={styles.meta}>
              {seasonPeriodLabel(season.startsOn, season.endsOn)}
            </Text>
          </CardThemeScope>
        </Card>
        <View style={styles.section}>
          <SectionHeader title="Parent League" />
          <ListCard>
            <ListRow
              title={season.league.name}
              group={leagueEmblem}
              onPress={() => {
                props.onOpenLeague(league)
              }}
            />
          </ListCard>
        </View>
        <View style={styles.section}>
          <SectionHeader
            title="Divisions"
            actions={
              !season.canManage || busy
                ? undefined
                : sorting
                  ? [
                      {
                        label: 'Cancel',
                        accessibilityLabel: 'Cancel sorting divisions',
                        onPress: () => {
                          setActionError('')
                          setOrder(undefined)
                        }
                      },
                      {
                        label: 'Done',
                        accessibilityLabel: 'Done sorting divisions',
                        onPress: finishSort
                      }
                    ]
                  : [
                      ...(season.divisions.length > 1
                        ? [
                            {
                              label: 'Sort',
                              accessibilityLabel: 'Sort divisions',
                              onPress: startSort
                            }
                          ]
                        : []),
                      {
                        label: 'Add Division',
                        accessibilityLabel: 'Add divisions',
                        onPress: () => {
                          setActionError('')
                          setOthers(undefined)
                          readOthers(season.leagueId)
                          setMenu('add')
                        }
                      }
                    ]
            }
          />
          {actionError !== '' && (
            <Text accessibilityRole="alert" style={styles.error}>
              {actionError}
            </Text>
          )}
          {busy && <Text style={styles.muted}>Saving…</Text>}
          {shown.length === 0 ? (
            <Card>
              <Text style={styles.muted}>No divisions yet</Text>
            </Card>
          ) : sorting ? (
            <RosterDragGroup>{list}</RosterDragGroup>
          ) : (
            list
          )}
        </View>
        {season.canManage && props.onAutoScheduler != null && (
          <View style={styles.autoScheduler}>
            <CardThemeScope>
              <ListCard>
                <ListRow
                  title="Auto-Scheduler"
                  subtitle="Fields, division settings and schedules"
                  emblemIcon="event"
                  onPress={() => {
                    props.onAutoScheduler?.(league)
                  }}
                />
              </ListCard>
            </CardThemeScope>
          </View>
        )}
      </View>
      {menu === 'add' && (
        <ChoiceSheet
          title="Add divisions"
          choices={[
            {
              label: 'Create division',
              onPress: () => {
                props.onCreateDivision(league, seasonId)
              }
            },
            {
              label: 'Copy divisions from a previous season',
              onPress: () => {
                setMenu('copy')
              }
            },
            {
              label: 'Add existing division',
              onPress: () => {
                setExistingQuery('')
                setMenu('existing')
              }
            }
          ]}
          onClose={() => {
            setMenu(undefined)
          }}
        />
      )}
      {menu === 'copy' && (
        <ChoiceSheet
          title={
            others == null
              ? 'Loading seasons…'
              : copyFrom.length === 0
                ? 'No other seasons in this league'
                : 'Copy divisions from'
          }
          choices={copyFrom.map(other => ({
            label: other.name,
            id: other.id,
            detail: seasonPeriodLabel(other.startsOn, other.endsOn),
            onPress: () => {
              const copy = `${seasonId} ${other.id}`
              const key =
                copyKeys.current.get(copy) ??
                `copy-${Date.now()}-${Math.random().toString(36).slice(2)}`
              copyKeys.current.set(copy, key)
              run(
                async () =>
                  await client.copySeasonDivisions(seasonId, other.id, key),
                () => {
                  copyKeys.current.delete(copy)
                }
              )
            }
          }))}
          onClose={() => {
            setMenu(undefined)
          }}
        />
      )}
      {menu === 'existing' && (
        <ChoiceSheet
          title={others == null ? 'Loading seasons…' : 'Add existing division'}
          scrollable
          header={
            <SearchField
              testID="existing-division-search"
              placeholder="Search divisions"
              value={existingQuery}
              onChangeText={setExistingQuery}
              autoCapitalize="words"
            />
          }
          choices={[
            // Every division of the league not in this season: those with no
            // date first, then newest to oldest; the search keeps every match.
            ...(others == null
              ? []
              : searchExistingDivisions(existing, existingQuery)
            ).map(division => ({
              label: division.name,
              id: division.id,
              detail: `${seasonPeriodLabel(division.startsOn, division.endsOn)} · ${
                division.seasonName == null
                  ? 'No season · Adds it to this season'
                  : `${division.seasonName} · Moves it into this season`
              }`,
              onPress: () => {
                run(async () => {
                  await client.updateGroup(
                    { kind: 'division', id: division.id },
                    { seasonId }
                  )
                  return await client.season(seasonId)
                })
              }
            })),
            {
              label: 'A division with no league',
              detail: `Links it into ${season.league.name}, in this season`,
              onPress: () => {
                props.onLink({
                  subject: league,
                  targetKind: 'division',
                  relationship: 'parent',
                  direction: 'children',
                  seasonId
                })
              }
            }
          ]}
          onClose={() => {
            setMenu(undefined)
          }}
        />
      )}
    </Screen>
  )
}

/**
 * The order arranged in Sort mode, kept up with the season's divisions as
 * last read: a division that has left it drops out, and those new to it
 * follow the rest, in the season's order.
 */
function arranged(
  order: readonly string[],
  divisions: readonly SeasonDivision[]
): SeasonDivision[] {
  const byId = new Map(divisions.map(division => [division.id, division]))
  const held = new Set(order)
  return [
    ...order.flatMap(id => byId.get(id) ?? []),
    ...divisions.filter(division => !held.has(division.id))
  ]
}

const getStyles = cacheStyles((theme: Theme) => ({
  page: { gap: theme.rem(theme.spaceLgRem) },
  identity: { gap: theme.rem(theme.spaceMdRem) },
  identityTop: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: theme.rem(theme.spaceSmRem)
  },
  words: { flex: 1 },
  name: {
    fontFamily: theme.boldTextFont,
    fontSize: theme.rem(1.5),
    fontWeight: '700',
    color: theme.primaryTextColor
  },
  meta: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.875),
    color: theme.secondaryTextColor
  },
  section: { gap: theme.rem(theme.spaceMdRem) },
  // In Sort mode: the grip at the left, then the row as it reads.
  dragRow: { flexDirection: 'row' },
  cardSurface: { backgroundColor: theme.cardBackgroundColor },
  grip: {
    alignSelf: 'stretch',
    justifyContent: 'center',
    paddingLeft: 16,
    paddingVertical: 10
  },
  dragContent: { flex: 1, minWidth: 0 },
  // The League page's gap above it, where it was: the last thing on show.
  autoScheduler: { marginTop: theme.rem(theme.spaceMdRem) },
  muted: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.9375),
    color: theme.secondaryTextColor
  },
  error: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.9375),
    color: theme.dangerColor
  }
}))

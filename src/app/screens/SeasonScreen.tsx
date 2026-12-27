import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Text, View } from 'react-native'
import Animated from 'react-native-reanimated'

import { seasonPath, type TeamStationClient } from '../../common/api'
import type { GroupRef } from '../../common/groupCreation'
import {
  asSeasonDetail,
  type SeasonDetail,
  type SeasonDivision
} from '../../common/seasons'
import { seasonPeriodLabel } from '../../common/seasonTimeFrames'
import {
  Button,
  Card,
  GroupEmblem,
  ListCard,
  ListRow,
  SectionHeader,
  SettingsGear
} from '../components'
import { CardThemeScope } from '../components/ActionRow'
import { ChoiceSheet } from '../components/ChoiceSheet'
import { HeroSlug } from '../components/HeroSlug'
import { InPlaceFade } from '../components/InPlaceFade'
import { KindPill } from '../components/KindPill'
import { MotionListCard } from '../components/MotionListCard'
import {
  useMovedTransition,
  useReorderedRows
} from '../components/presenceMotion'
import { Reveal, useLeaving } from '../components/Reveal'
import { useLastDefined } from '../components/stateMotion'
import { useReducedSwap } from '../components/useReducedSwap'
import { useTitleHandoff } from '../components/useTitleHandoff'
import { useLatestRequest } from '../hooks/useLatestRequest'
import { useNoticedRead } from '../hooks/useNoticedRead'
import { RosterDrag, RosterDragGroup } from '../scoring/RosterDrag'
import { useRosterPageScroll } from '../scoring/RosterDragContext'
import { RosterPage } from '../scoring/RosterPage'
import { SortGrip } from '../scoring/SortGrip'
import { StoredFirst } from '../sync/storedFirst'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { moveDivision } from '../umpires/UmpireRequirementsScreen'
import type { GroupLinkChoice } from './GroupScreen'
import { SeasonPicker } from './SeasonPicker'

export interface SeasonScreenProps {
  client: TeamStationClient
  seasonId: string
  onOpenLeague: (league: GroupRef) => void
  onOpenDivision: (division: GroupRef) => void
  /** Season settings, from the hero's gear. */
  onSettings: (seasonId: string) => void
  /** The season's players, for its league's admins. */
  onPlayers?: (seasonId: string) => void
  /** The division form, for a division made in this season of the league. */
  onCreateDivision: (league: GroupRef, seasonId: string) => void
  /** A division with no league, linked into the league and this season. */
  onLink: (choice: GroupLinkChoice) => void
  /** The league's Auto-Scheduler on this season, for its admins. */
  onAutoScheduler?: (league: GroupRef, seasonId: string) => void
  /** The season's assessments, for its admins and its assessors. */
  onAssessments?: (league: GroupRef, seasonId: string) => void
  /** The season's drafts, for its admins and head coaches of a team in one. */
  onDrafts?: (league: GroupRef, seasonId: string) => void
}

const NO_DIVISIONS: SeasonDivision[] = []
const divisionKey = (division: SeasonDivision): string => division.id

/** What Add Division has open: its menu, or the copy's picker. */
type Menu = 'add' | 'copy'

/**
 * A league's season: its name, dates and league, then its divisions in the
 * season's order. Its admins sort them, add to them, and reach the season's
 * players below them. Then come the season's assessments and its drafts, each
 * for whoever may open one, and last the league's Auto-Scheduler.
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
  /**
   * A copy's retry key, by this season and the one it copies from, until the
   * copy answers: chosen again after a failure, a copy that was made but
   * whose answer was lost answers as it did, and is not made twice.
   */
  const copyKeys = useRef(new Map<string, string>())
  // The page, which scrolls the division list with it.
  const page = useRosterPageScroll('season-page')
  const handoff = useTitleHandoff(season?.name ?? '')
  const begin = useLatestRequest()
  /** Reads the season; a `quiet` read that fails leaves the screen as it is. */
  const load = useCallback(
    async (quiet = false): Promise<void> => {
      const current = begin()
      // What the phone stored for the season paints at once while nothing is
      // shown: with no signal the read answers the same, but only once its
      // deadline has passed.
      const stored = new StoredFirst()
      stored
        .paint(
          client,
          seasonPath(seasonId),
          asSeasonDetail,
          value => {
            setSeason(shown => shown ?? value)
          },
          current
        )
        .catch(() => undefined)
      try {
        const read = await client.season(seasonId)
        stored.answered()
        if (!current()) return
        setSeason(read)
        setError('')
      } catch (caught) {
        // The server said why: that is shown, not the stored copy.
        stored.answered()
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
  const sorting = order != null && season?.canManage === true
  // With Reduce Motion the grips come and go inside the list's own fade.
  const { drawn: gripped, fade } = useReducedSwap(sorting, String(sorting))
  // The season read again while it is sorted keeps up the order arranged, so
  // Done still lists every division once, as the server asks.
  const shown = useMemo(
    () =>
      season == null
        ? NO_DIVISIONS
        : order != null && season.canManage
          ? arranged(order, season.divisions)
          : season.divisions,
    [order, season]
  )
  // Rows that join (a copy, or the season read again on the way back from
  // moving a division in) grow in; one that leaves collapses out. Those that
  // come with the season's first answer stand there.
  const rows = useLeaving(shown, divisionKey)
  const moved = useMovedTransition(
    rows.entries
      .filter(entry => entry.shown)
      .map(entry => entry.key)
      .sort()
      .join(' ')
  )
  // A drop or a key's move lands where it was aimed; any other change of
  // order (Cancel) slides the rows back.
  const dropped = useRef(false)
  const reordered = useReorderedRows(rows.entries, dropped)
  // Each program's row, for whoever may open one. The card keeps those it had
  // while it closes with its last, so they fold away as one.
  const assessments =
    season?.canOpenAssessments === true && props.onAssessments != null
  const drafts = season?.canOpenDrafts === true && props.onDrafts != null
  const programs = assessments || drafts
  const lastPrograms = useLastDefined(
    programs ? { assessments, drafts } : undefined
  )
  // With Reduce Motion they come and go while the Auto-Scheduler below them is
  // faded out, and it fades back in at its new place, rather than jumping.
  const {
    drawn: { programs: programsShown, rows: programRows },
    fade: schedulerFade
  } = useReducedSwap(
    { programs, rows: lastPrograms },
    season == null ? undefined : JSON.stringify([assessments, drafts])
  )
  const listed = rows.entries.length > 0
  const listedBefore = useRef(listed)
  useEffect(() => {
    listedBefore.current = listed
  })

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

  // A read that fails is shown in the season's place, even once one has
  // loaded: a season deleted elsewhere offers nothing to act on.
  if (season == null || error !== '')
    return (
      <RosterPage page={page} onScroll={handoff.handleScroll}>
        {/* The same fade the season comes in by, below. */}
        <InPlaceFade id={error === '' ? 'loading' : 'failed'}>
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
        </InPlaceFade>
      </RosterPage>
    )

  const league: GroupRef = { kind: 'league', id: season.league.id }
  const leagueEmblem = {
    kind: 'league' as const,
    id: season.league.id,
    name: season.league.name,
    uri: season.league.logoUrl
  }
  const startSort = (): void => {
    setActionError('')
    setOrder(season.divisions.map(division => division.id))
  }
  /** Moves the division at `from` in the order arranged to before `to`. */
  const arrange = (from: number, to: number): void => {
    dropped.current = true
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
  const sectionGap = theme.rem(theme.spaceMdRem)
  // For whoever may sort, each row keeps its drag wrapper whether or not Sort
  // is on, so nothing remounts as Sort starts or ends: outside Sort it holds
  // no drag (no player, no drop, no keys), and its grip has no width. Anybody
  // else's row is the row alone.
  const divisionRow = (
    division: SeasonDivision,
    index: number
  ): React.ReactElement => {
    const content = (
      <View style={styles.dragContent}>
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
      </View>
    )
    if (!season.canManage)
      return <View style={[styles.dragRow, styles.cardSurface]}>{content}</View>
    // A row on its way out is no longer in the order.
    const active = sorting && index >= 0
    return (
      <RosterDrag
        playerId={active ? index + 1 : undefined}
        targetId={`division-${index}`}
        label={active ? `Reorder ${division.name}` : undefined}
        roleDescription="draggable division row"
        insertionLabel="Division insertion point"
        insertion="row"
        immediateMouseDrag
        onDropPlayer={
          active
            ? (id, edge) => {
                arrange(id - 1, index + (edge === 'after' ? 1 : 0))
              }
            : undefined
        }
        onReorder={
          active
            ? delta => {
                arrange(index, delta > 0 ? index + delta + 1 : index + delta)
              }
            : undefined
        }
      >
        <View style={[styles.dragRow, styles.cardSurface]}>
          <SortGrip
            shown={gripped}
            label={`Drag ${division.name}`}
            color={theme.secondaryTextColor}
          />
          {content}
        </View>
      </RosterDrag>
    )
  }
  let index = -1
  const list = (
    <ListCard>
      {reordered.rows.map(({ key, item, shown: kept, fresh }) => {
        if (kept) index += 1
        return (
          <Reveal
            key={key}
            shown={kept}
            appear={fresh && listedBefore.current}
            layout={moved ?? reordered.layout}
            onGone={() => {
              rows.gone(key)
            }}
          >
            {divisionRow(item, kept ? index : -1)}
          </Reveal>
        )
      })}
    </ListCard>
  )
  return (
    <RosterPage page={page} onScroll={handoff.handleScroll}>
      <InPlaceFade id="season">
        <View style={styles.page}>
          <Card style={styles.identity}>
            <CardThemeScope>
              <View style={styles.identityTop}>
                <GroupEmblem {...leagueEmblem} size={2.25} />
                <View
                  ref={handoff.ref}
                  collapsable={false}
                  style={styles.words}
                >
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
              <HeroSlug
                of="group"
                name={season.name}
                slug={season.slug}
                gap={sectionGap}
              />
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
                          accessibilityLabel: 'Add Division',
                          onPress: () => {
                            setActionError('')
                            setMenu('add')
                          }
                        }
                      ]
              }
            />
            <Reveal shown={actionError !== ''} gapBefore={sectionGap}>
              <Text accessibilityRole="alert" style={styles.error}>
                {actionError}
              </Text>
            </Reveal>
            <Reveal shown={busy} gapBefore={sectionGap}>
              <Text style={styles.muted}>Saving…</Text>
            </Reveal>
            {/* The card and the list each come and go in their own Reveal: the
                first division to join grows the list in as the card collapses,
                and the last to leave the other way. The list holds a Reveal per
                row, so it is never in a box that `resizes`. */}
            <Reveal
              shown={rows.entries.length === 0}
              gapBefore={sectionGap}
              testID="season-no-divisions"
            >
              <Card>
                <Text style={styles.muted}>No divisions yet</Text>
              </Card>
            </Reveal>
            <Reveal
              shown={rows.entries.length > 0}
              gapBefore={sectionGap}
              testID="season-divisions"
            >
              {/* Drawn whether or not Sort is on, so its rows never remount. */}
              <RosterDragGroup pageScroll={page}>
                <Animated.View style={fade}>{list}</Animated.View>
              </RosterDragGroup>
            </Reveal>
          </View>
          {season.canManage && props.onPlayers != null && (
            <View style={styles.tool}>
              <CardThemeScope>
                <ListCard>
                  <ListRow
                    title="Players"
                    subtitle="On a team or added to the season"
                    emblemIcon="groups"
                    onPress={() => {
                      props.onPlayers?.(seasonId)
                    }}
                  />
                </ListCard>
              </CardThemeScope>
            </View>
          )}
          <Reveal shown={programsShown} gapBefore={theme.rem(theme.spaceLgRem)}>
            <View style={styles.tool}>
              <CardThemeScope>
                <MotionListCard testID="season-programs">
                  {programRows?.assessments === true && (
                    <ListRow
                      key="assessments"
                      title="Player Assessments"
                      emblemIcon="edit"
                      onPress={() => {
                        props.onAssessments?.(league, seasonId)
                      }}
                    />
                  )}
                  {programRows?.drafts === true && (
                    <ListRow
                      key="drafts"
                      title="Draft"
                      emblemIcon="groups"
                      onPress={() => {
                        props.onDrafts?.(league, seasonId)
                      }}
                    />
                  )}
                </MotionListCard>
              </CardThemeScope>
            </View>
          </Reveal>
          {season.canManage && props.onAutoScheduler != null && (
            <Animated.View style={[styles.tool, schedulerFade]}>
              <CardThemeScope>
                <ListCard>
                  <ListRow
                    title="Auto-Scheduler"
                    subtitle="Fields, division settings and schedules"
                    emblemIcon="event"
                    onPress={() => {
                      props.onAutoScheduler?.(league, seasonId)
                    }}
                  />
                </ListCard>
              </CardThemeScope>
            </Animated.View>
          )}
        </View>
      </InPlaceFade>
      {season.canManage && (
        <ChoiceSheet
          visible={menu === 'add'}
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
              opensModal: true,
              onPress: () => {
                setMenu('copy')
              }
            },
            {
              label: 'Add existing division',
              onPress: () => {
                // The league's search, its own divisions first: one already
                // in the league moves in, any other is invited.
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
      {season.canManage && (
        <SeasonPicker
          client={client}
          leagueId={season.leagueId}
          exceptId={seasonId}
          visible={menu === 'copy'}
          title="Copy divisions from"
          empty="No other seasons in this league"
          onChoose={other => {
            if (other == null) return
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
          }}
          onClose={() => {
            setMenu(undefined)
          }}
        />
      )}
    </RosterPage>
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
  // The grip at the left (no width outside Sort), then the row as it reads.
  dragRow: { flexDirection: 'row' },
  cardSurface: { backgroundColor: theme.cardBackgroundColor },
  dragContent: { flex: 1, minWidth: 0 },
  // A card of the season's own pages: a card's gap more above it.
  tool: { marginTop: theme.rem(theme.spaceMdRem) },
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

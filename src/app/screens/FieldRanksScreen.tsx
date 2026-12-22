import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ActivityIndicator, type ScrollView, Text, View } from 'react-native'

import type { TeamStationClient } from '../../common/api'
import {
  type FieldRanks,
  rankedFields,
  type RankKind
} from '../../common/autoScheduler/fieldRanks'
import type {
  ScheduleSetup,
  SetupDivision
} from '../../common/divisionScheduling'
import { Button, Screen, StepHeader } from '../components'
import { CrossFade } from '../components/CrossFade'
import { scrollPageToKeyboard } from '../components/GridNumberCell'
import { Moved, MoveScope } from '../components/Moved'
import {
  PriorityRankTable,
  rankColumnTitles,
  type RankFocus
} from '../components/PriorityRankTable'
import { Reveal } from '../components/Reveal'
import { useTitleHandoff } from '../components/useTitleHandoff'
import {
  markLeagueChanged,
  runSeasonOf,
  schedulerRun
} from '../scheduling/schedulerRun'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import {
  fieldRanksSettled,
  queueRankWrite,
  saveDivisionRanks
} from './fieldRankWrites'

type Ranks = ReadonlyMap<string, FieldRanks>

const TITLES: Record<RankKind, string> = {
  games: 'Rank fields for games',
  practices: 'Rank fields for practices'
}

/** Each division's stored numbers, by its id. */
function ranksOf(divisions: readonly SetupDivision[], kind: RankKind): Ranks {
  return new Map(
    divisions.map(division => [
      division.id,
      (kind === 'games'
        ? division.settings.fieldRanks
        : division.practices?.fieldRanks) ?? {}
    ])
  )
}

/** The numbers with a field's new ones over them. */
function withRanks(
  ranks: Ranks,
  fieldId: string,
  changed: ReadonlyMap<string, number>
): Ranks {
  return new Map(
    [...ranks].map(([divisionId, numbers]) => {
      const rank = changed.get(divisionId)
      return [
        divisionId,
        rank == null ? numbers : { ...numbers, [fieldId]: rank }
      ]
    })
  )
}

/**
 * One league's divisions and the fields they use, with each division's
 * priority on each field, for its games or its practices. A number is shown
 * at once and saved with every other number it moved; when one of those saves
 * fails, they all go back. The divisions are those of the season the run
 * schedules the league in.
 */
export function FieldRanksScreen({
  client,
  leagueId,
  runLeagueId = leagueId,
  runSeasonId,
  kind,
  onBack,
  onNotice
}: {
  client: TeamStationClient
  /** The league whose fields and divisions are ranked. */
  leagueId: string
  /** The league whose Auto-Scheduler this is, and its season. */
  runLeagueId?: string
  runSeasonId?: string
  kind: RankKind
  onBack: () => void
  /** What a tie moved, and a save that failed: the shell's passing notice. */
  onNotice: (message: string, tone?: 'error') => void
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const gap = theme.rem(1)
  const title = TITLES[kind]
  const handoff = useTitleHandoff(title)
  const [setup, setSetup] = useState<ScheduleSetup>()
  const [leagueName, setLeagueName] = useState('')
  const [error, setError] = useState('')
  const [ranks, setRanks] = useState<Ranks>(new Map())
  const [focus, setFocus] = useState<RankFocus>()
  // The numbers the server has, and those shown, which run ahead of it while
  // a save is on its way.
  const stored = useRef<Ranks>(ranks)
  const shown = useRef<Ranks>(ranks)
  // Counts the failures: a change made before one, over numbers that have
  // gone back, is not saved after it.
  const failures = useRef(0)
  /** The season whose divisions are shown; undefined for every division. */
  const season = useRef<string | null | undefined>(undefined)
  const page = useRef<React.ComponentRef<typeof ScrollView>>(null)
  const scrollToKeyboard = useMemo(() => scrollPageToKeyboard(page), [])
  useEffect(() => {
    let active = true
    const own = leagueId === runLeagueId
    fieldRanksSettled(client)
      .then(async () => {
        season.current = own
          ? (runSeasonId ?? schedulerRun(client, leagueId).seasonId)
          : await runSeasonOf(client, runLeagueId, leagueId, runSeasonId)
        return own || season.current !== undefined
      })
      .then(async inRun => {
        if (!inRun) return null
        return await Promise.all([
          client.scheduleSetup(leagueId, { seasonId: season.current }),
          // Without it the page still works, unnamed.
          client.group({ kind: 'league', id: leagueId }).catch(() => null)
        ])
      })
      .then(
        answer => {
          if (!active) return
          if (answer == null) {
            setError('This league is no longer in the schedule.')
            return
          }
          const [found, league] = answer
          stored.current = shown.current = ranksOf(found.divisions, kind)
          setRanks(shown.current)
          setLeagueName(league?.group.name ?? '')
          setSetup(found)
        },
        () => {
          if (active)
            setError(
              'The field priorities could not load. Go back, then try again.'
            )
        }
      )
    return () => {
      active = false
    }
  }, [client, leagueId, runLeagueId, runSeasonId, kind])
  const show = (next: Ranks): void => {
    shown.current = next
    setRanks(next)
  }
  const save = async (
    divisions: SetupDivision[],
    fieldId: string,
    changed: ReadonlyMap<string, number>
  ): Promise<void> => {
    const before = stored.current
    const after = withRanks(before, fieldId, changed)
    const results = await Promise.allSettled(
      divisions.map(async division => {
        await saveDivisionRanks(client, kind, division, after.get(division.id)!)
      })
    )
    if (results.every(({ status }) => status === 'fulfilled')) {
      stored.current = after
      if (leagueId !== runLeagueId) markLeagueChanged(client, leagueId)
      return
    }
    failures.current++
    // Those that were saved go back with the rest.
    const back = await Promise.allSettled(
      divisions
        .filter((_, index) => results[index].status === 'fulfilled')
        .map(async division => {
          await saveDivisionRanks(
            client,
            kind,
            division,
            before.get(division.id)!
          )
        })
    )
    if (back.some(({ status }) => status === 'rejected')) {
      // Some of them stayed: what the server has is shown.
      const found = await client
        .scheduleSetup(leagueId, { seasonId: season.current })
        .catch(() => undefined)
      if (found != null) stored.current = ranksOf(found.divisions, kind)
    }
    show(stored.current)
    onNotice(
      'The priorities could not be saved. They are back as they were.',
      'error'
    )
  }
  const place = (
    fieldId: string,
    changed: ReadonlyMap<string, number>,
    notice: string | undefined
  ): void => {
    const divisions = setup!.divisions.filter(({ id }) => changed.has(id))
    show(withRanks(shown.current, fieldId, changed))
    if (notice != null) onNotice(notice)
    const asked = failures.current
    queueRankWrite(client, async () => {
      if (failures.current === asked) await save(divisions, fieldId, changed)
    }).catch(() => undefined)
  }
  const handleFocus = useCallback((next: RankFocus) => {
    setFocus(current =>
      current?.line === next.line && current.id === next.id ? undefined : next
    )
  }, [])
  const divisions = setup?.divisions
  const fields = useMemo(
    () =>
      setup == null ? [] : rankedFields(setup.divisions, setup.fields, kind),
    [setup, kind]
  )
  const heading =
    focus == null
      ? 'Divisions and fields'
      : focus.line === 'field'
        ? `${rankColumnTitles(fields).get(focus.id)}: divisions, highest first`
        : `${divisions?.find(({ id }) => id === focus.id)?.name}: fields, highest first`
  return (
    <Screen wide scrollRef={page} onScroll={handoff.handleScroll}>
      <MoveScope style={styles.page} arrangement={heading}>
        <View ref={handoff.ref}>
          <Text accessibilityRole="header" style={styles.title}>
            {title}
          </Text>
          {/* Its line is kept while it loads, so nothing below it moves. */}
          <Text style={styles.meta}>{leagueName}</Text>
        </View>
        <Reveal shown={error !== ''} gapBefore={gap}>
          <View style={styles.failed}>
            <Text accessibilityRole="alert" style={styles.error}>
              {error}
            </Text>
            <Button label="Back" kind="secondary" onPress={onBack} />
          </View>
        </Reveal>
        <Reveal still appear shown={setup == null && error === ''}>
          <ActivityIndicator accessibilityLabel="Loading the field priorities" />
        </Reveal>
        {divisions != null && (
          <Reveal still appear style={styles.page}>
            <CrossFade id={heading}>
              <View style={styles.heading}>
                <StepHeader
                  title={heading}
                  titleLines={2}
                  actions={
                    focus == null
                      ? undefined
                      : [
                          {
                            label: 'Done',
                            accessibilityLabel: 'Show the whole table',
                            onPress: () => {
                              setFocus(undefined)
                            }
                          }
                        ]
                  }
                />
              </View>
            </CrossFade>
            <Text style={styles.note}>
              Tap on the cell for a division or field to edit its priority
              ranking. The higher the number, the higher priority a division has
              to get scheduled for a field. Tap on a field header or a division
              to see its fields or divisions in ranked order
            </Text>
            {fields.length === 0 ? (
              <Moved>
                <Text style={styles.meta}>
                  {divisions.length === 0
                    ? 'This league has no divisions yet.'
                    : kind === 'games'
                      ? 'No division has a field for its games yet. Choose them in each division’s schedule constraints.'
                      : 'No division has a practice field yet. Choose them in each division’s practices.'}
                </Text>
              </Moved>
            ) : (
              <PriorityRankTable
                kind={kind}
                divisions={divisions}
                fields={fields}
                ranks={ranks}
                focus={focus}
                onFocus={handleFocus}
                onRank={place}
                scrollToKeyboard={scrollToKeyboard}
              />
            )}
          </Reveal>
        )}
      </MoveScope>
    </Screen>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  page: { gap: theme.rem(1), paddingBottom: theme.rem(1) },
  title: {
    fontFamily: theme.primaryTextFont,
    fontSize: theme.rem(1.75),
    color: theme.primaryTextColor
  },
  meta: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.9375),
    color: theme.secondaryTextColor
  },
  note: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.9375),
    color: theme.primaryTextColor
  },
  // As tall with Done beside the title as without it.
  heading: { minHeight: 48, justifyContent: 'center' as const },
  failed: { gap: theme.rem(1) },
  error: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.9375),
    color: theme.dangerColor
  }
}))

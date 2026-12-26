import React, { useEffect, useState } from 'react'
import { ActivityIndicator, Text, View } from 'react-native'

import type { TeamStationClient } from '../../common/api'
import { readEverySeason, type SeasonSummary } from '../../common/seasons'
import { formatDateRange } from '../../common/seasonTimeFrames'
import { Button, ListCard, ListRow, Screen } from '../components'
import { CardThemeScope } from '../components/ActionRow'
import { InPlaceFade } from '../components/InPlaceFade'
import { Moved, MoveScope } from '../components/Moved'
import { MovedReveal } from '../components/MovedReveal'
import { NameLine } from '../components/NameLine'
import { RadioMark } from '../components/RadioMark'
import { Reveal } from '../components/Reveal'
import { useTitleHandoff } from '../components/useTitleHandoff'
import {
  chooseRunSeason,
  openSchedulerRun,
  readRunLeagues,
  useSchedulerRun
} from '../scheduling/schedulerRun'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'

const TITLE = 'Select season'

/** "2 divisions", as a season's row counts them. */
export function divisionCount(count: number): string {
  return `${count} division${count === 1 ? '' : 's'}`
}

/**
 * The seasons of a league added to a run, newest first. A tap on one has the
 * run schedule it, and goes back.
 */
export function SeasonPickScreen({
  client,
  leagueId,
  seasonLeagueId,
  runSeasonId,
  onDone
}: {
  client: TeamStationClient
  /** The league whose Auto-Scheduler this is. */
  leagueId: string
  /** The added league whose seasons are listed. */
  seasonLeagueId: string
  runSeasonId?: string
  onDone: () => void
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const gap = theme.rem(1)
  const handoff = useTitleHandoff(TITLE)
  const run = useSchedulerRun(client, leagueId)
  const league = run.leagues.find(item => item.leagueId === seasonLeagueId)
  const [seasons, setSeasons] = useState<SeasonSummary[]>()
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    Promise.all([
      readEverySeason(client, seasonLeagueId),
      openSchedulerRun(client, leagueId, runSeasonId)
    ]).then(
      ([found, { leagues }]) => {
        if (!active) return
        if (
          found.length > 0 &&
          leagues.some(item => item.leagueId === seasonLeagueId)
        ) {
          // Opened by its address, the league is not named yet.
          readRunLeagues(client, leagueId)
          setSeasons(found)
        } else setError('This league is no longer in the schedule.')
      },
      () => {
        if (active)
          setError('The seasons could not load. Go back, then try again.')
      }
    )
    return () => {
      active = false
    }
  }, [client, leagueId, seasonLeagueId, runSeasonId])
  return (
    <Screen onScroll={handoff.handleScroll}>
      <MoveScope style={styles.page} arrangement={league?.name ?? ''}>
        <View ref={handoff.ref} collapsable={false}>
          <Text accessibilityRole="header" style={styles.title}>
            {TITLE}
          </Text>
          <NameLine name={league?.name ?? ''} style={styles.meta} />
        </View>
        <Moved>
          <Text style={styles.meta}>
            The Auto-Scheduler works inside one season. Only this season’s
            divisions are grouped and scheduled.
          </Text>
        </Moved>
        <Reveal shown={error !== ''} gapBefore={gap} style={styles.page}>
          <Text accessibilityRole="alert" style={styles.error}>
            {error}
          </Text>
          <Button label="Back" kind="secondary" onPress={onDone} />
        </Reveal>
        <MovedReveal
          still
          appear
          shown={seasons == null && error === ''}
          gapBefore={gap}
        >
          <ActivityIndicator accessibilityLabel="Loading the seasons" />
        </MovedReveal>
        <MovedReveal
          shown={seasons != null}
          size={String(seasons?.length)}
          gapBefore={gap}
          testID="run-seasons"
        >
          <CardThemeScope>
            <ListCard>
              {seasons?.map(season => {
                const on = league?.seasonId === season.id
                return (
                  <ListRow
                    key={season.id}
                    accessibilityRole="radio"
                    selected={on}
                    title={season.name}
                    subtitle={`${formatDateRange(season.startsOn, season.endsOn)} · ${divisionCount(season.divisions.length)}`}
                    subtitleNumberOfLines={3}
                    emblemIcon="event"
                    end={
                      <InPlaceFade id={on ? 'on' : 'off'}>
                        <RadioMark on={on} testID="season-mark" />
                      </InPlaceFade>
                    }
                    onPress={() => {
                      chooseRunSeason(
                        client,
                        leagueId,
                        seasonLeagueId,
                        season.id
                      )
                      onDone()
                    }}
                  />
                )
              })}
            </ListCard>
          </CardThemeScope>
        </MovedReveal>
      </MoveScope>
    </Screen>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  page: { gap: theme.rem(1) },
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
  error: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.9375),
    color: theme.dangerColor
  }
}))

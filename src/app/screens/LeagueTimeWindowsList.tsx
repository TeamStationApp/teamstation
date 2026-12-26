import React, { useEffect, useRef, useState } from 'react'
import { Text } from 'react-native'
import Animated from 'react-native-reanimated'

import type { TeamStationClient } from '../../common/api'
import { calendarDateText } from '../../common/groupCreation'
import {
  type LeagueTimes,
  leagueTimesSummary
} from '../../common/leagueTimesSummary'
import { Button, ListCard, ListRow, StepHeader } from '../components'
import { CardThemeScope } from '../components/ActionRow'
import { BluePillButton } from '../components/BluePillButton'
import { ChoiceSheet } from '../components/ChoiceSheet'
import { useMoved } from '../components/Moved'
import { FADE_IN, useMovedTransition } from '../components/presenceMotion'
import { Reveal, useLeaving } from '../components/Reveal'
import { useSceneReveals } from '../components/sceneShown'
import { useLatestRequest } from '../hooks/useLatestRequest'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { handLeagueTimes } from './leagueTimesHandoff'

/** What the Add reads, whatever league it is for. */
const ADD_TIME_WINDOWS = 'Add time windows'

type LeagueRow = LeagueTimes['leagues'][number]

const NO_ROWS: LeagueRow[] = []

const rowKey = (league: LeagueRow): string => league.leagueId

/**
 * The field screen's last section: every league's times for the field, one
 * row each, its owners first and marked, each opening that league's own
 * screen for the field. A viewer with a league that has set no times for it
 * gets one Add under them, which opens the league's screen too. Signed out it
 * is not drawn, and reads nothing. It fades in as it first comes; after that
 * what comes in it grows and fades in, and what goes shrinks and fades out,
 * while its header stays as it is.
 */
export const LeagueTimeWindowsList = React.memo(function LeagueTimeWindowsList({
  client,
  venueId,
  fieldId,
  signedIn = true,
  onOpenLeague: openLeague
}: {
  client: TeamStationClient
  venueId: string
  fieldId: string
  signedIn?: boolean
  /** Opens a league's own screen for the field. */
  onOpenLeague: (leagueId: string) => void
}): React.ReactElement | null {
  const theme = useTheme()
  const styles = getStyles(theme)
  const gap = theme.rem(0.75)
  // The list's own place, as what is above it on the field's page changes.
  const placed = useMoved()
  const [times, setTimes] = useState<LeagueTimes>()
  const [failed, setFailed] = useState(false)
  const [revision, setRevision] = useState(0)
  const [choosing, setChoosing] = useState(false)
  // A league's screen pushed over the field changes the times it lists.
  const reveals = useSceneReveals()
  const begin = useLatestRequest()
  useEffect(() => {
    if (!signedIn) return
    const current = begin()
    // A failure stays on show while Retry, or a return from a league's
    // screen, reads again: the answer replaces it.
    client.leagueTimes(venueId, fieldId).then(
      answer => {
        if (!current()) return
        setTimes(answer)
        setFailed(false)
      },
      () => {
        if (current()) setFailed(true)
      }
    )
  }, [begin, client, venueId, fieldId, signedIn, revision, reveals])
  // The rows as last read: a failure hides them, and keeps them.
  const rows = useLeaving(times?.leagues ?? NO_ROWS, rowKey)
  const arrangement = `${failed} ${rows.entries
    .filter(entry => entry.shown)
    .map(entry => entry.key)
    .join(' ')}`
  const moved = useMovedTransition(arrangement)
  // Rows that come with the card (the first answer, or Retry's) come as part
  // of it; only rows that join a card already drawn grow in on their own.
  const listed = !failed && (times?.leagues.length ?? 0) > 0
  const cardWas = useRef(listed)
  useEffect(() => {
    cardWas.current = listed
  })
  if (!signedIn || (times == null && !failed)) return null
  const shown = failed ? undefined : times
  // The league's screen draws what the list read as it comes.
  const onOpenLeague = (leagueId: string): void => {
    if (times != null) handLeagueTimes(venueId, fieldId, times)
    openLeague(leagueId)
  }
  const leagues = shown?.leagues ?? NO_ROWS
  const viewerLeagues = shown?.viewerLeagues ?? []
  const [only] = viewerLeagues
  const add =
    only == null
      ? undefined
      : {
          label: ADD_TIME_WINDOWS,
          accessibilityLabel:
            viewerLeagues.length === 1
              ? `${ADD_TIME_WINDOWS} for ${only.name}`
              : ADD_TIME_WINDOWS,
          onPress: () => {
            if (viewerLeagues.length === 1) onOpenLeague(only.leagueId)
            else setChoosing(true)
          }
        }
  const today = calendarDateText(new Date())!
  return (
    <Animated.View entering={FADE_IN} layout={placed} style={styles.section}>
      <StepHeader title="League time windows" />
      <Reveal shown={failed} gapBefore={gap} style={styles.section}>
        <Text accessibilityRole="alert" style={styles.error}>
          League time windows could not load.
        </Text>
        <Button
          label="Retry league time windows"
          kind="text"
          onPress={() => {
            setRevision(value => value + 1)
          }}
        />
      </Reveal>
      <Reveal shown={leagues.length > 0} gapBefore={gap}>
        <CardThemeScope>
          <ListCard>
            {rows.entries.map(({ key, item: league, shown: kept, fresh }) => {
              const summary = leagueTimesSummary(league.windows, today)
              return (
                <Reveal
                  key={key}
                  shown={kept}
                  appear={fresh && cardWas.current}
                  layout={moved}
                  onGone={() => {
                    rows.gone(key)
                  }}
                >
                  <ListRow
                    group={{
                      kind: 'league',
                      id: league.leagueId,
                      name: league.name,
                      uri: league.imageUrl
                    }}
                    title={league.name}
                    subtitle={summary}
                    // Its days a week stay in view beside a long date
                    // range, beside the Owner badge on the narrowest phone
                    // too.
                    subtitleNumberOfLines={3}
                    badgeLabel={league.owner ? 'Owner' : undefined}
                    badgeTone="win"
                    // The badge is drawn, not read: its word goes in the
                    // name.
                    accessibilityLabel={
                      league.owner
                        ? `${league.name}, Owner, ${summary}`
                        : `${league.name}, ${summary}`
                    }
                    onPress={() => {
                      onOpenLeague(league.leagueId)
                    }}
                  />
                </Reveal>
              )
            })}
          </ListCard>
        </CardThemeScope>
      </Reveal>
      <Reveal shown={add != null} gapBefore={gap} layout={moved}>
        {add != null && <BluePillButton {...add} />}
      </Reveal>
      <Reveal
        shown={shown != null && leagues.length === 0 && add == null}
        gapBefore={gap}
      >
        <Text style={styles.sentence}>
          No league has set times for this field.
        </Text>
      </Reveal>
      {viewerLeagues.length > 1 && (
        // Kept while hidden, so it leaves along the path it came by.
        <ChoiceSheet
          visible={choosing}
          title={`${ADD_TIME_WINDOWS} for`}
          choices={viewerLeagues.map(league => ({
            label: league.name,
            onPress: () => {
              onOpenLeague(league.leagueId)
            }
          }))}
          onClose={() => {
            setChoosing(false)
          }}
        />
      )}
    </Animated.View>
  )
})

const getStyles = cacheStyles((theme: Theme) => ({
  section: { gap: theme.rem(0.75) },
  sentence: {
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

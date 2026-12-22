import React, { useEffect, useState } from 'react'
import { ActivityIndicator, Text, View } from 'react-native'

import type { TeamStationClient } from '../../common/api'
import { Button, Screen } from '../components'
import { InPlaceFade } from '../components/InPlaceFade'
import { schedulerRun } from '../scheduling/schedulerRun'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'

/**
 * What stands under the Auto-Scheduler's title, and in place of every screen
 * of it, for a league with no season: it schedules one of the league's seasons.
 */
export function NeedsSeason({
  onBack
}: {
  onBack: () => void
}): React.ReactElement {
  const styles = getStyles(useTheme())
  return (
    <View style={styles.page}>
      <Text accessibilityRole="alert" style={styles.line}>
        This league needs a season first. Create one on the league’s page, then
        open the Auto-Scheduler from it.
      </Text>
      <Button label="Back" kind="secondary" onPress={onBack} />
    </View>
  )
}

/**
 * A screen of a league's Auto-Scheduler, once the league is known to have a
 * season. Opened from the Auto-Scheduler itself, it stands at once: only one
 * opened by its address asks. When nobody can say, the screen opens and says
 * what it cannot read.
 */
export function SeasonGate({
  client,
  leagueId,
  onBack,
  children
}: {
  client: TeamStationClient
  /** The league whose Auto-Scheduler it is. */
  leagueId: string
  onBack: () => void
  children: React.ReactElement
}): React.ReactElement {
  const styles = getStyles(useTheme())
  const [open, setOpen] = useState<boolean | undefined>(() =>
    // The Auto-Scheduler reads a run only for a league with a season.
    schedulerRun(client, leagueId).loaded ? true : undefined
  )
  const [asks] = useState(open == null)
  useEffect(() => {
    if (open != null) return
    let active = true
    client.seasons(leagueId, { limit: 1 }).then(
      ({ seasons }) => {
        if (active) setOpen(seasons.length > 0)
      },
      () => {
        if (active) setOpen(true)
      }
    )
    return () => {
      active = false
    }
  }, [client, leagueId, open])
  if (!asks) return children
  // What it finds takes the spinner's place as that fades out.
  return (
    <InPlaceFade
      id={open == null ? 'asking' : open ? 'screen' : 'needsSeason'}
      fill
      style={styles.fill}
    >
      {open === true ? (
        children
      ) : (
        <Screen>
          <View style={styles.page}>
            {open == null ? (
              <ActivityIndicator accessibilityLabel="Loading the Auto-Scheduler" />
            ) : (
              <>
                <Text accessibilityRole="header" style={styles.title}>
                  Auto-Scheduler
                </Text>
                <NeedsSeason onBack={onBack} />
              </>
            )}
          </View>
        </Screen>
      )}
    </InPlaceFade>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  fill: { flex: 1 },
  page: { gap: theme.rem(1) },
  title: {
    fontFamily: theme.primaryTextFont,
    fontSize: theme.rem(1.75),
    color: theme.primaryTextColor
  },
  line: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.9375),
    color: theme.secondaryTextColor
  }
}))

/**
 * UI MOCKUP ONLY: a run league's row, in two parts split by a vertical bar.
 * Left of the bar (emblem, name, city) opens the league; right of it,
 * Remove takes the league out of the schedule. The person's own league has
 * no Remove: it is the league the schedule is for.
 */
import React from 'react'
import { Pressable, Text, View } from 'react-native'
import Animated, { Easing, LinearTransition } from 'react-native-reanimated'

import { ChoiceSheet } from '../../components/ChoiceSheet'
import { GroupEmblem } from '../../components/GroupEmblem'
import { FADE_IN, FADE_OUT } from '../../components/presenceMotion'
import { cacheStyles, type Theme, useTheme } from '../../theme/ThemeContext'
import type { MockLeague } from './mockStore'

/** How a list's rows move when one comes or goes. */
export const ROW_MOVE = LinearTransition.duration(220).easing(
  Easing.out(Easing.cubic)
)

export function LeagueRow({
  league,
  onOpen,
  onRemove
}: {
  league: MockLeague
  onOpen: () => void
  onRemove?: () => void
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  return (
    <Animated.View
      entering={FADE_IN}
      exiting={FADE_OUT}
      layout={ROW_MOVE}
      style={styles.row}
    >
      <Pressable
        accessibilityRole="link"
        accessibilityLabel={`Open ${league.name}`}
        style={({ pressed }) => [styles.open, pressed && styles.pressed]}
        onPress={onOpen}
      >
        <GroupEmblem
          kind="league"
          id={league.id}
          name={league.name}
          uri={league.imageUrl}
          size={2.5}
        />
        <View style={styles.text}>
          <Text numberOfLines={1} style={styles.title}>
            {league.name}
          </Text>
          <Text numberOfLines={1} style={styles.subtitle}>
            {league.own ? 'Your league' : league.city}
          </Text>
        </View>
      </Pressable>
      {onRemove != null && (
        <>
          <View style={styles.bar} />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Remove ${league.name}`}
            style={({ pressed }) => [styles.remove, pressed && styles.pressed]}
            onPress={onRemove}
          >
            <Text style={styles.removeText}>Remove</Text>
          </Pressable>
        </>
      )}
    </Animated.View>
  )
}

/** What opening an invented league shows: it has no page. */
export function InventedLeagueSheet({
  league,
  onClose
}: {
  league: MockLeague
  onClose: () => void
}): React.ReactElement {
  return (
    <ChoiceSheet
      title={league.name}
      choices={[
        {
          label: 'OK',
          detail:
            'Mockup: this league is invented, so it has no page. A real league opens its own page here.',
          onPress: () => undefined
        }
      ]}
      onClose={onClose}
    />
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  row: {
    flexDirection: 'row' as const,
    alignItems: 'stretch' as const,
    backgroundColor: theme.cardBackgroundColor
  },
  open: {
    flex: 1,
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: theme.rem(theme.spaceMdRem),
    padding: theme.rem(theme.cardContentInsetRem)
  },
  text: { flex: 1, minWidth: 0, gap: theme.rem(0.125) },
  title: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(1),
    color: theme.primaryTextColor
  },
  subtitle: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.875),
    color: theme.secondaryTextColor
  },
  bar: {
    width: 1,
    marginVertical: theme.rem(0.75),
    backgroundColor: theme.inputBorderColor
  },
  remove: {
    justifyContent: 'center' as const,
    paddingHorizontal: theme.rem(1.25)
  },
  removeText: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(1),
    color: theme.cardDangerColor
  },
  pressed: { backgroundColor: theme.highlightRowActiveBackground }
}))

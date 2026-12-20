import React, { useEffect, useRef } from 'react'
import { Pressable, Text, View } from 'react-native'
import Animated from 'react-native-reanimated'

import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { Card } from './Card'
import { EditBadge } from './EditBadge'
import { GroupEmblem } from './GroupEmblem'
import { PersonEmblem, type PersonEmblemProps } from './PersonEmblem'
import { FADE_IN, FADE_OUT } from './presenceMotion'
import type { GroupTileSource } from './teamTile'

export function HeroCard({
  name,
  secondary,
  uri,
  onEdit,
  disabled = false,
  end,
  ...identity
}: {
  name: string
  secondary?: string | null
  uri?: string | null
  onEdit?: () => void
  /** At the card's far edge, such as the gear that opens its settings. */
  end?: React.ReactNode
  disabled?: boolean
} & (
  | {
      /**
       * A person, drawn as their tile (`PersonEmblem`): a circle with the
       * initials of `name` on the colour their account id gives them.
       */
      person: Pick<PersonEmblemProps, 'userId'>
      group?: undefined
    }
  | {
      person?: undefined
      /**
       * A team, league or division, drawn as its tile (`GroupEmblem`); `uri` is
       * still its own picture, so a division without one is offered `Add
       * picture` while its league's is drawn.
       */
      group: Omit<GroupTileSource, 'name' | 'uri'>
    }
)): React.ReactElement {
  const styles = getStyles(useTheme())
  const { person, group } = identity
  // The line drawn first stands; a changed one (new dates, say) takes its
  // place through a fade.
  const drawn = useRef(false)
  useEffect(() => {
    drawn.current = true
  }, [])
  // A renamed group's tile draws new initials: the tile and the name take
  // their new words through the same fade, never swapping in one frame.
  const emblem =
    person != null ? (
      <PersonEmblem key={uri} {...person} name={name} uri={uri} size={3.5} />
    ) : (
      <Animated.View
        key={`${name}\n${uri ?? ''}`}
        entering={drawn.current ? FADE_IN : undefined}
        exiting={FADE_OUT}
      >
        <GroupEmblem {...group} name={name} uri={uri} size={3.5} />
      </Animated.View>
    )
  const label = `${uri == null || uri === '' ? 'Add' : 'Change'} ${person != null ? 'photo' : 'picture'}`
  return (
    <Card style={styles.card}>
      {onEdit == null ? (
        emblem
      ) : (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={label}
          accessibilityState={{ disabled }}
          disabled={disabled}
          onPress={onEdit}
          style={styles.emblem}
        >
          {emblem}
          <EditBadge style={styles.pencil} />
        </Pressable>
      )}
      <View style={styles.identity}>
        <Animated.View
          key={name}
          entering={drawn.current ? FADE_IN : undefined}
          exiting={FADE_OUT}
        >
          <Text style={styles.name}>{name}</Text>
        </Animated.View>
        {secondary != null && (
          <Animated.View
            key={secondary}
            entering={drawn.current ? FADE_IN : undefined}
            exiting={FADE_OUT}
          >
            <Text style={styles.secondary}>{secondary}</Text>
          </Animated.View>
        )}
      </View>
      {end}
    </Card>
  )
}
const getStyles = cacheStyles((theme: Theme) => ({
  card: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: theme.rem(1)
  },
  emblem: { position: 'relative' as const },
  pencil: { right: -theme.rem(0.125), bottom: -theme.rem(0.125) },
  identity: { flex: 1, gap: theme.rem(0.25) },
  name: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(1.375),
    color: theme.primaryTextColor
  },
  secondary: { fontSize: theme.rem(0.9375), color: theme.secondaryTextColor }
}))

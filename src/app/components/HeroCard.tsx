import React from 'react'
import { Pressable, Text, View } from 'react-native'

import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { Card } from './Card'
import { EditBadge } from './EditBadge'
import { GroupEmblem } from './GroupEmblem'
import { HeroSlug } from './HeroSlug'
import { personInitialsOf } from './initials'
import { InPlaceFade } from './InPlaceFade'
import { PersonEmblem, type PersonEmblemProps } from './PersonEmblem'
import { Reveal } from './Reveal'
import type { GroupTileSource } from './teamTile'

/**
 * The card at the top of a settings screen: a person's or a group's picture,
 * name and second line. What is drawn first stands; a changed name, line or
 * picture (a rename, new dates) takes its place through a fade.
 */

export function HeroCard({
  name,
  secondary,
  uri,
  onEdit,
  disabled = false,
  end,
  slug,
  slugRoom,
  ...identity
}: {
  name: string
  secondary?: string | null
  uri?: string | null
  onEdit?: () => void
  /** At the card's far edge, such as the gear that opens its settings. */
  end?: React.ReactNode
  /**
   * A team's or a person's slug, on a line of its own below the rest. A
   * league and a division have none.
   */
  slug?: string
  /** Keeps that line's room until the read that brings the slug (`HeroSlug`). */
  slugRoom?: boolean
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
  const theme = useTheme()
  const styles = getStyles(theme)
  const { person, group } = identity
  // A renamed group's tile draws new initials, and so does a person's.
  const emblem = (
    <InPlaceFade
      id={
        person == null
          ? `${name}\n${uri ?? ''}`
          : uri == null || uri === ''
            ? personInitialsOf(name)
            : uri
      }
      hold
    >
      {person != null ? (
        <PersonEmblem {...person} name={name} uri={uri} size={3.5} />
      ) : (
        <GroupEmblem {...group} name={name} uri={uri} size={3.5} />
      )}
    </InPlaceFade>
  )
  const label = `${uri == null || uri === '' ? 'Add' : 'Change'} ${person != null ? 'photo' : 'picture'}`
  return (
    <Card style={styles.card}>
      <View style={styles.top}>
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
        {/* A longer name that wraps, and a second line that comes or goes, are
            real changes of height: eased. */}
        <Reveal resizes boxStyle={styles.identityBox}>
          <InPlaceFade id={name} hold>
            <Text style={styles.name}>{name}</Text>
          </InPlaceFade>
          <InPlaceFade
            id={secondary ?? ''}
            hold
            style={secondary != null && styles.secondLine}
          >
            {secondary != null && (
              <Text style={styles.secondary}>{secondary}</Text>
            )}
          </InPlaceFade>
        </Reveal>
        {end}
      </View>
      <HeroSlug
        of={person != null ? 'person' : 'team'}
        name={name}
        slug={slug}
        room={slugRoom}
        gap={theme.rem(theme.spaceMdRem)}
      />
    </Card>
  )
}

/** The space between the name and the second line. */
const LINE_GAP_REM = 0.25

const getStyles = cacheStyles((theme: Theme) => ({
  card: { gap: theme.rem(theme.spaceMdRem) },
  top: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: theme.rem(1)
  },
  emblem: { position: 'relative' as const },
  pencil: { right: -theme.rem(0.125), bottom: -theme.rem(0.125) },
  identityBox: { flex: 1 },
  secondLine: { marginTop: theme.rem(LINE_GAP_REM) },
  name: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(1.375),
    color: theme.primaryTextColor
  },
  secondary: { fontSize: theme.rem(0.9375), color: theme.secondaryTextColor }
}))

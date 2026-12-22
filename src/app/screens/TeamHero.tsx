import React, { useContext } from 'react'
import { Text, View } from 'react-native'
import Animated from 'react-native-reanimated'

import type {
  StandingsRow,
  TeamStationClient,
  TeamSummary
} from '../../common/api'
import { Badge, TeamEmblem } from '../components'
import { ContentEase } from '../components/contentEase'
import { CrossFade } from '../components/CrossFade'
import { FollowButton } from '../components/FollowButton'
import { KindPill } from '../components/KindPill'
import { useReorderedTransition } from '../components/presenceMotion'
import { Reveal } from '../components/Reveal'
import { useMotionPreference } from '../components/useMotionPreference'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'

/**
 * What a team's card holds: its mark, its name and record, its place, and the
 * Team pill beside the gear or over Follow.
 *
 * The record and the place come with the standings, after the card is drawn,
 * and a place can send the name under the row. Every part with two places to
 * stand has a `CrossFade` in each, empty where the part is not, so it fades
 * from one to the other as the card's height eases; the pill and Follow are
 * the same views throughout and slide. With Reduce Motion on the page has the
 * card faded out as `arrangement` changes, and each part stands at once.
 */
export function TeamHero(props: {
  client: TeamStationClient
  team: TeamSummary
  standing: StandingsRow | undefined
  /** Where this team sits in its division, 1 for first. */
  place: number | undefined
  nameBelowControls: boolean
  /** What names how its parts stand: a change of it moves them. */
  arrangement: string
  /** Somebody who neither runs the team nor is on it: Follow. */
  follows: boolean
  /** Whoever runs the team has the gear, and its place before the pill. */
  managed: boolean
  gear?: React.ReactNode
  onWidth: (width: number) => void
}): React.ReactElement {
  const { client, team, standing, place, nameBelowControls, arrangement } =
    props
  const { follows, managed, gear, onWidth } = props
  const theme = useTheme()
  const styles = getStyles(theme)
  const reduced = useMotionPreference(true)
  const ease = useContext(ContentEase)
  const slides = useReorderedTransition(arrangement, reduced)
  // With Reduce Motion on, a new one for each arrangement, which stands.
  const anew = reduced ? arrangement : 'moving'
  // An empty place gives back the gap its parent leaves for it, past the side
  // its part is pinned to, so a part that goes fades out where it stood.
  const rowGap = nameBelowControls
    ? styles.identityTopCompact.gap
    : styles.identityTop.gap

  const words = (at: 'beside' | 'below'): React.ReactElement => {
    const here = nameBelowControls === (at === 'below')
    return (
      <CrossFade
        key={`${at} ${anew}`}
        id={here ? `words ${standing != null}` : 'none'}
        style={
          at === 'beside'
            ? styles.identitySpace
            : !here && { marginBottom: -styles.identity.gap }
        }
      >
        {here && (
          <View style={styles.identityText} testID="team-hero-words">
            <Text style={styles.teamName}>{team.name}</Text>
            {standing != null && (
              <Text style={styles.teamMeta}>
                {standing.w}–{standing.l}
                {standing.t > 0 ? `–${standing.t}` : ''} · {standing.played}{' '}
                played
              </Text>
            )}
          </View>
        )}
      </CrossFade>
    )
  }
  const badge = (
    <CrossFade
      key={`place ${anew}`}
      id={place == null ? 'none' : placeLabel(place)}
      anchor="end"
      style={
        place == null &&
        (managed
          ? { marginLeft: -rowGap }
          : { marginBottom: -styles.identityEnd.gap })
      }
    >
      {place != null && <Badge label={placeLabel(place)} tone="honour" />}
    </CrossFade>
  )

  return (
    <Reveal resizes onEase={ease} style={styles.identity}>
      <View
        style={[
          styles.identityTop,
          nameBelowControls && styles.identityTopCompact
        ]}
        onLayout={event => {
          onWidth(event.nativeEvent.layout.width)
        }}
      >
        <TeamEmblem
          teamId={team.id}
          uri={team.logoUrl}
          name={team.name}
          size={3.5}
        />
        {words('beside')}
        {managed && badge}
        <View
          testID="team-card-end"
          style={[
            styles.identityEnd,
            place == null && !managed && styles.identityEndLevel,
            managed && styles.identityEndRow
          ]}
        >
          <Animated.View layout={slides}>
            <KindPill label="Team" />
          </Animated.View>
          {!managed && badge}
          {follows && (
            <FollowButton
              client={client}
              group={{ kind: 'team', id: team.id }}
              name={team.name}
              layout={slides}
            />
          )}
          {managed && (
            <View testID="team-card-gear" style={styles.gear}>
              {gear}
            </View>
          )}
        </View>
      </View>
      {words('below')}
    </Reveal>
  )
}

/** `1st Place`, `2nd Place`, `11th Place`. */
function placeLabel(place: number): string {
  const rest = place % 100
  const suffix =
    rest >= 11 && rest <= 13
      ? 'th'
      : place % 10 === 1
        ? 'st'
        : place % 10 === 2
          ? 'nd'
          : place % 10 === 3
            ? 'rd'
            : 'th'
  return `${place}${suffix} Place`
}

const getStyles = cacheStyles((theme: Theme) => ({
  identity: {
    gap: theme.rem(theme.spaceMdRem)
  },
  identityTop: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: theme.rem(theme.spaceMdRem)
  },
  identityTopCompact: { gap: theme.rem(theme.spaceSmRem) },
  identitySpace: { flex: 1 },
  // As tall as the row, the place pinned to its top and the gear or Follow
  // to its bottom.
  identityEnd: {
    alignSelf: 'stretch',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    gap: theme.rem(theme.spaceXsRem)
  },
  identityEndLevel: {
    alignSelf: 'center'
  },
  // The kind pill to the left of the gear.
  identityEndRow: {
    flexDirection: 'row',
    alignItems: 'center'
  },
  // The bottom corner, with or without a place above it.
  gear: {
    alignSelf: 'flex-start'
  },
  // In a column of its own: its height is its words'.
  identityText: {
    flexGrow: 1,
    gap: theme.rem(0.125)
  },
  teamName: {
    fontFamily: theme.boldTextFont,
    fontSize: theme.rem(1.5),
    fontWeight: '700',
    letterSpacing: theme.rem(-0.02),
    color: theme.primaryTextColor
  },
  teamMeta: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.875),
    color: theme.secondaryTextColor
  }
}))

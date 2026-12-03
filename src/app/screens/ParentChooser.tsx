import React from 'react'
import { Pressable, Switch, Text, View } from 'react-native'

import type { PublicGroup } from '../../common/publicGroups'
import { seasonPeriodLabel } from '../../common/seasonTimeFrames'
import { GroupEmblem, SectionHeader } from '../components'
import { RadioMark } from '../components/RadioMark'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'

export interface ParentChoice {
  leagueId?: string
  divisionIds: string[]
}

/**
 * Whether a division can join the divisions and league already chosen. A team's
 * parent divisions must all sit in one league, and in the chosen league when
 * there is one; a division with no league can only be a team's only one.
 */
export function divisionAllowed(
  division: PublicGroup,
  choice: ParentChoice,
  divisions: PublicGroup[]
): boolean {
  if (choice.leagueId != null) return division.leagueId === choice.leagueId
  const chosen = divisions.filter(
    other => choice.divisionIds.includes(other.id) && other.id !== division.id
  )
  if (chosen.length === 0) return true
  return (
    division.leagueId != null &&
    chosen.every(other => other.leagueId === division.leagueId)
  )
}

/**
 * The last step of creating a team (or a division) for somebody who already
 * administers a league or a division: which of those take it in. One league,
 * by radio; any number of divisions, by switch. Choosing nothing is fine.
 */
export function ParentChooser(props: {
  kind: 'team' | 'division'
  leagues: PublicGroup[]
  divisions: PublicGroup[]
  choice: ParentChoice
  onChange: (choice: ParentChoice) => void
}): React.ReactElement {
  const { kind, leagues, divisions, choice, onChange } = props
  const theme = useTheme()
  const styles = getStyles(theme)
  const chooseLeague = (id: string): void => {
    const leagueId = choice.leagueId === id ? undefined : id
    onChange({
      leagueId,
      // Divisions outside the newly chosen league cannot stay chosen.
      divisionIds:
        leagueId == null
          ? choice.divisionIds
          : choice.divisionIds.filter(
              divisionId =>
                divisions.find(division => division.id === divisionId)
                  ?.leagueId === leagueId
            )
    })
  }
  const toggleDivision = (id: string, on: boolean): void => {
    onChange({
      ...choice,
      divisionIds: on
        ? [...choice.divisionIds, id]
        : choice.divisionIds.filter(divisionId => divisionId !== id)
    })
  }
  return (
    <View style={styles.page}>
      <Text style={styles.hint}>
        {kind === 'team'
          ? 'Optional. A league or division you choose manages this team with you. A team’s divisions all belong to one league.'
          : 'Optional. A league you choose manages this division with you.'}
      </Text>
      {leagues.length > 0 && (
        <View style={styles.section}>
          <SectionHeader title="Leagues" />
          {leagues.map(league => {
            const on = choice.leagueId === league.id
            return (
              <Pressable
                key={league.id}
                accessibilityRole="radio"
                accessibilityState={{ checked: on }}
                accessibilityLabel={league.name}
                onPress={() => {
                  chooseLeague(league.id)
                }}
                style={({ pressed }) => [styles.row, pressed && styles.pressed]}
              >
                <GroupEmblem
                  kind="league"
                  id={league.id}
                  name={league.name}
                  uri={league.imageUrl}
                />
                <Text style={styles.name}>{league.name}</Text>
                <RadioMark on={on} />
              </Pressable>
            )
          })}
        </View>
      )}
      {kind === 'team' && divisions.length > 0 && (
        <View style={styles.section}>
          <SectionHeader title="Divisions" />
          {divisions.map(division => {
            const on = choice.divisionIds.includes(division.id)
            const allowed = on || divisionAllowed(division, choice, divisions)
            return (
              <Pressable
                key={division.id}
                accessibilityRole="switch"
                accessibilityState={{ checked: on, disabled: !allowed }}
                accessibilityLabel={division.name}
                disabled={!allowed}
                onPress={() => {
                  toggleDivision(division.id, !on)
                }}
                style={({ pressed }) => [
                  styles.row,
                  !allowed && styles.unavailable,
                  pressed && styles.pressed
                ]}
              >
                <GroupEmblem
                  kind="division"
                  id={division.id}
                  leagueId={division.leagueId}
                  name={division.name}
                  uri={division.imageUrl}
                  leagueUri={division.leaguePictureUrl}
                />
                <View style={styles.text}>
                  <Text style={styles.name}>{division.name}</Text>
                  <Text style={styles.hint}>
                    {allowed
                      ? seasonPeriodLabel(division.startsOn, division.endsOn)
                      : 'In a different league from your other choices'}
                  </Text>
                </View>
                {/* The whole row is the switch; this one only shows it. */}
                <View
                  style={styles.passive}
                  accessibilityElementsHidden
                  importantForAccessibility="no-hide-descendants"
                >
                  <Switch
                    value={on}
                    disabled={!allowed}
                    trackColor={{
                      true: theme.activeColor,
                      false: theme.defaultBorderColor
                    }}
                  />
                </View>
              </Pressable>
            )
          })}
        </View>
      )}
    </View>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  page: { gap: theme.rem(1) },
  section: { gap: theme.rem(theme.spaceSmRem) },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.rem(theme.spaceMdRem),
    padding: theme.rem(theme.cardContentInsetRem),
    borderRadius: theme.rem(theme.radiusRem),
    borderWidth: 1,
    borderColor: theme.defaultBorderColor,
    backgroundColor: theme.cardBackgroundColor
  },
  unavailable: { opacity: 0.5 },
  passive: { pointerEvents: 'none' },
  text: { flex: 1, gap: theme.rem(0.125) },
  name: {
    flex: 1,
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(1),
    fontWeight: '600',
    color: theme.primaryTextColor
  },
  hint: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.875),
    lineHeight: theme.rem(1.35),
    color: theme.secondaryTextColor
  },
  pressed: { opacity: 0.6 }
}))

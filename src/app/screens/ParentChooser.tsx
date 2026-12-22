import React, { useCallback, useEffect, useRef } from 'react'
import { Platform, Pressable, Switch, Text, View } from 'react-native'
import Animated, {
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'

import type { PublicGroup } from '../../common/publicGroups'
import { seasonPeriodLabel } from '../../common/seasonTimeFrames'
import { GroupEmblem, SectionHeader } from '../components'
import { InPlaceFade } from '../components/InPlaceFade'
import { EASE_OUT, useMovedTransition } from '../components/presenceMotion'
import { RadioMark } from '../components/RadioMark'
import { Reveal } from '../components/Reveal'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'

export interface ParentChoice {
  leagueId?: string
  divisionIds: string[]
}

/**
 * Each division, whether it is chosen, and whether it is or can be. A team's
 * parent divisions must all sit in one league, and in the chosen league when
 * there is one; a division with no league can only be a team's only one.
 */
export function divisionStates(
  divisions: PublicGroup[],
  choice: ParentChoice
): Array<{ division: PublicGroup; on: boolean; allowed: boolean }> {
  const chosen = new Set(choice.divisionIds)
  // The leagues of the divisions chosen, null for one that has none.
  const leagues = new Set(
    divisions.filter(({ id }) => chosen.has(id)).map(({ leagueId }) => leagueId)
  )
  return divisions.map(division => {
    const on = chosen.has(division.id)
    return { division, on, allowed: on || joins(division, choice, leagues) }
  })
}

/** Whether a division can join a choice whose other divisions sit in `leagues`. */
function joins(
  division: PublicGroup,
  choice: ParentChoice,
  leagues: ReadonlySet<string | null>
): boolean {
  if (choice.leagueId != null) return division.leagueId === choice.leagueId
  if (leagues.size === 0) return true
  return (
    division.leagueId != null &&
    leagues.size === 1 &&
    leagues.has(division.leagueId)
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
  const styles = getStyles(useTheme())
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
  // The same function between renders: a choice draws again only the rows it
  // changes, however many there are.
  const latest = useRef(toggleDivision)
  latest.current = toggleDivision
  const handleToggle = useCallback((id: string, on: boolean) => {
    latest.current(id, on)
  }, [])
  const rows = divisionStates(divisions, choice)
  // A row changes height only with the line that says it is ruled out.
  const moved = useMovedTransition(rows.map(row => row.allowed).join())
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
          {rows.map(({ division, on, allowed }) => (
            <DivisionRow
              key={division.id}
              division={division}
              on={on}
              allowed={allowed}
              eases={rows.length <= EASED_ROWS}
              // Past that no row is measured or moved either.
              moved={rows.length <= EASED_ROWS ? moved : undefined}
              onToggle={handleToggle}
            />
          ))}
        </View>
      )}
    </View>
  )
}

/** A division that can be ruled out by the other choices, which dims it. */
const DivisionRow = React.memo(function DivisionRow({
  division,
  on,
  allowed,
  eases,
  moved,
  onToggle
}: {
  division: PublicGroup
  on: boolean
  allowed: boolean
  /** Its line cross-fades and eases the row's height as it changes. */
  eases: boolean
  /** How it takes its new place as a row above changes height. */
  moved: ReturnType<typeof useMovedTransition>
  onToggle: (id: string, on: boolean) => void
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  // Its first draw stands.
  const strength = useSharedValue(allowed ? 1 : RULED_OUT)
  useEffect(() => {
    strength.value = withTiming(allowed ? 1 : RULED_OUT, DIM)
  }, [allowed, strength])
  const dimming = useAnimatedStyle(() => ({ opacity: strength.value }))
  // The web draws that move squashed on a view whose own size changed, as
  // this row's does with its line.
  const last = useRef(allowed)
  const resized = last.current !== allowed
  useEffect(() => {
    last.current = allowed
  }, [allowed])
  const line = (
    <Text style={styles.hint}>
      {allowed
        ? seasonPeriodLabel(division.startsOn, division.endsOn)
        : 'In a different league from your other choices'}
    </Text>
  )
  return (
    <Animated.View
      layout={Platform.OS === 'web' && resized ? undefined : moved}
    >
      <Animated.View style={dimming}>
        <Pressable
          accessibilityRole="switch"
          accessibilityState={{ checked: on, disabled: !allowed }}
          accessibilityLabel={division.name}
          disabled={!allowed}
          onPress={() => {
            onToggle(division.id, !on)
          }}
          style={({ pressed }) => [styles.row, pressed && styles.pressed]}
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
            {eases ? (
              <Reveal resizes>
                <InPlaceFade id={allowed ? 'allowed' : 'ruled out'}>
                  {line}
                </InPlaceFade>
              </Reveal>
            ) : (
              line
            )}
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
      </Animated.View>
    </Animated.View>
  )
})

/**
 * The most divisions whose lines ease. All of them are drawn at once, and one
 * choice can change every line: past this each takes its new words at once,
 * with no motion to mount or measure, and the row still dims.
 */
const EASED_ROWS = 30

/** How strongly a ruled-out division is drawn, and how it gets there. */
const RULED_OUT = 0.5
const DIM = {
  duration: 160,
  easing: EASE_OUT,
  reduceMotion: ReduceMotion.Never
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

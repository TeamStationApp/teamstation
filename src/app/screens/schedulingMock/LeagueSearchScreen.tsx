/**
 * UI MOCKUP ONLY: step 1's league search, laid out as the draft's and the
 * assessments' Add players page: the search on top, results dropping in under
 * it as you type, Arrow Up and Down to move through them and Enter (or a tap)
 * to add one. The leagues in the schedule sit under the search, each with
 * Remove past a bar. Only leagues the person is an admin of are found.
 */
import React, { useEffect, useState } from 'react'
import { Platform, Pressable, Text, View } from 'react-native'
import Animated from 'react-native-reanimated'

import { ListCard, Screen, StepHeader } from '../../components'
import { CardThemeScope } from '../../components/ActionRow'
import { GroupEmblem } from '../../components/GroupEmblem'
import { FADE_IN, FADE_OUT } from '../../components/presenceMotion'
import { SearchField } from '../../components/SearchField'
import { cacheStyles, type Theme, useTheme } from '../../theme/ThemeContext'
import { InventedLeagueSheet, LeagueRow, ROW_MOVE } from './LeagueRow'
import {
  addLeague,
  type MockLeague,
  removeLeague,
  runLeagues,
  useMock
} from './mockStore'

/** Puts the cursor in the search field (the web's; a phone leaves it). */
function focusSearch(delay = 0): void {
  if (Platform.OS !== 'web') return
  setTimeout(() => {
    const field =
      document.querySelector<HTMLInputElement>('input[data-testid="mock-league-search"]') ??
      document.querySelector<HTMLInputElement>('[data-testid="mock-league-search"] input') ??
      document.querySelector<HTMLInputElement>('input[placeholder="Search leagues you’re an admin of"]')
    field?.focus()
  }, delay)
}

export function LeagueSearchScreen({
  onOpenLeague
}: {
  onOpenLeague: (leagueId: string) => void
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const mock = useMock()
  const [query, setQuery] = useState('')
  const [pick, setPick] = useState(0)
  const [invented, setInvented] = useState<MockLeague>()
  const words = query.trim().toLowerCase()
  const inRun = runLeagues(mock)
  const found =
    words === ''
      ? []
      : mock.leagues.filter(
          league =>
            !league.own &&
            !mock.addedLeagueIds.includes(league.id) &&
            `${league.name} ${league.city}`.toLowerCase().includes(words)
        )
  const add = (league: MockLeague): void => {
    addLeague(league.id)
    setQuery('')
    // The cursor stays in the search, ready for the next league.
    focusSearch()
  }
  const open = (league: MockLeague): void => {
    if (league.own) onOpenLeague(league.id)
    else setInvented(league)
  }
  useEffect(() => {
    setPick(0)
  }, [words])
  // On the web the arrows move the pick while the cursor stays in the
  // field, and Enter adds it.
  useEffect(() => {
    if (Platform.OS !== 'web' || found.length === 0) return
    const keys = (event: KeyboardEvent): void => {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        // Taken before the field sees it, which would otherwise keep it.
        event.preventDefault()
        event.stopPropagation()
        setPick(at =>
          Math.max(
            0,
            Math.min(found.length - 1, at + (event.key === 'ArrowDown' ? 1 : -1))
          )
        )
      } else if (event.key === 'Enter' && found[pick] != null) {
        // Before the field: its Enter would submit and drop the cursor.
        event.preventDefault()
        event.stopPropagation()
        add(found[pick])
      }
    }
    window.addEventListener('keydown', keys, true)
    return () => {
      window.removeEventListener('keydown', keys, true)
    }
  }, [found, pick])
  // The field takes the cursor as the page opens, as the draft's search does.
  useEffect(() => {
    focusSearch(300)
  }, [])
  return (
    <Screen wide>
      <View style={styles.page}>
        <Text accessibilityRole="header" style={styles.title}>
          Pick other leagues
        </Text>
        <Text style={styles.meta}>
          Leagues you’re an admin of. Their divisions can be grouped with yours
          and scheduled together.
        </Text>
        <SearchField
          testID="mock-league-search"
          placeholder="Search leagues you’re an admin of"
          value={query}
          autoCapitalize="words"
          onChangeText={setQuery}
        />
        {words !== '' && (
          <Animated.View entering={FADE_IN} exiting={FADE_OUT} layout={ROW_MOVE}>
            {found.length === 0 ? (
              <Text style={styles.meta}>
                {mock.leagues.some(
                  league =>
                    (league.own || mock.addedLeagueIds.includes(league.id)) &&
                    `${league.name} ${league.city}`.toLowerCase().includes(words)
                )
                  ? 'Already in this schedule.'
                  : 'No league you’re an admin of matches.'}
              </Text>
            ) : (
              <CardThemeScope>
                <ListCard>
                  {found.map((league, index) => (
                    <Animated.View
                      key={league.id}
                      entering={FADE_IN}
                      exiting={FADE_OUT}
                      layout={ROW_MOVE}
                    >
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={`Add ${league.name}`}
                        accessibilityState={{ selected: index === pick }}
                        onHoverIn={() => {
                          setPick(index)
                        }}
                        onPress={() => {
                          add(league)
                        }}
                        style={({ pressed }) => [
                          styles.result,
                          (index === pick || pressed) && styles.picked
                        ]}
                      >
                        <GroupEmblem
                          kind="league"
                          id={league.id}
                          name={league.name}
                          uri={league.imageUrl}
                          size={2.5}
                        />
                        <View style={styles.text}>
                          <Text style={styles.name}>{league.name}</Text>
                          <Text style={styles.city}>{league.city}</Text>
                        </View>
                        <Text style={styles.addHint}>
                          {index === pick && Platform.OS === 'web' ? 'Enter to add' : 'Add'}
                        </Text>
                      </Pressable>
                    </Animated.View>
                  ))}
                </ListCard>
              </CardThemeScope>
            )}
          </Animated.View>
        )}
        <Animated.View layout={ROW_MOVE} style={styles.section}>
          <StepHeader title="In this schedule" note={String(inRun.length)} />
          <CardThemeScope>
            <ListCard>
              {inRun.map(league => (
                <LeagueRow
                  key={league.id}
                  league={league}
                  onOpen={() => {
                    open(league)
                  }}
                  onRemove={
                    league.own
                      ? undefined
                      : () => {
                          removeLeague(league.id)
                        }
                  }
                />
              ))}
            </ListCard>
          </CardThemeScope>
        </Animated.View>
      </View>
      {invented != null && (
        <InventedLeagueSheet
          league={invented}
          onClose={() => {
            setInvented(undefined)
          }}
        />
      )}
    </Screen>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  page: { gap: theme.rem(1), paddingBottom: theme.rem(4) },
  section: { gap: theme.rem(0.75) },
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
  result: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: theme.rem(theme.spaceMdRem),
    padding: theme.rem(theme.cardContentInsetRem)
  },
  picked: { backgroundColor: theme.highlightRowActiveBackground },
  text: { flex: 1, minWidth: 0, gap: theme.rem(0.125) },
  name: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(1),
    color: theme.primaryTextColor
  },
  city: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.875),
    color: theme.secondaryTextColor
  },
  addHint: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(0.875),
    color: theme.linkTextColor
  }
}))

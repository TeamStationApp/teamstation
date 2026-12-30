import React, { useEffect, useState } from 'react'
import { Pressable, Switch, View } from 'react-native'
import Animated, {
  type SharedValue,
  useAnimatedStyle,
  useSharedValue
} from 'react-native-reanimated'

import type { DraftMetric, DraftPlayerRatings } from '../../common/draftRatings'
import { compareIds, compareText } from '../../common/nameOrder'
import { Button, ListCard, ListRow } from '../components'
import { ChoicePage } from '../components/ChoiceScene'
import { Expanding } from '../components/Expanding'
import { MotionListCard } from '../components/MotionListCard'
import { DialogStack, PickerDialog } from '../components/PickerDialog'
import { useStateMotion } from '../components/stateMotion'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { UmpireHeading } from '../umpires/shared'

export interface DraftSortField {
  id: string
  descending: boolean
}

export const ageField = 'age'
export function sortField(id: string): DraftSortField {
  return { id, descending: id !== 'name' }
}

export function sortedPlayers(
  players: DraftPlayerRatings[],
  sort: DraftSortField[],
  alphabeticalFallback: boolean
): DraftPlayerRatings[] {
  function value(
    player: DraftPlayerRatings,
    field: string
  ): string | number | null {
    if (field === ageField) return player.leagueAge ?? null
    if (field === 'name') return player.name === '' ? null : player.name
    return player.combined[field]?.value ?? null
  }
  return players.sort((a, b) => {
    for (const { id, descending } of sort) {
      const left = value(a, id)
      const right = value(b, id)
      if (left === right) continue
      if (left == null) return 1
      if (right == null) return -1
      const compared =
        typeof left === 'number'
          ? left - Number(right)
          : compareText(left, String(right))
      if (compared !== 0) return descending ? -compared : compared
    }
    if (alphabeticalFallback && sort.length === 1 && sort[0].id === ageField) {
      const byName = compareText(a.name, b.name)
      if (byName !== 0) return byName
    }
    return compareIds(a.userId, b.userId)
  })
}

/** One of a setting's words, shown while the setting holds it. */
function FadingWord({
  word,
  index,
  at,
  color
}: {
  word: string
  index: number
  at: SharedValue<number>
  color: string
}): React.ReactElement {
  const styles = getStyles(useTheme())
  const shown = useAnimatedStyle(() => ({
    opacity: Math.max(0, 1 - Math.abs(at.value - index))
  }))
  return (
    <Animated.Text style={[styles.word, styles.over, { color }, shown]}>
      {word}
    </Animated.Text>
  )
}

/**
 * A two-word setting's value, its words cross-fading as it changes
 * (`ui-state-animation`), as wide as the longer word. The row it sits in
 * says the value to a screen reader.
 */
function FadingValue({
  words,
  current,
  color
}: {
  words: string[]
  current: number
  color: string
}): React.ReactElement {
  const styles = getStyles(useTheme())
  const motion = useStateMotion()
  const at = useSharedValue(current)
  useEffect(() => {
    at.value = motion.timing(current)
  }, [current, at, motion])
  const longest = words.reduce((a, b) => (b.length > a.length ? b : a))
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      aria-hidden
    >
      <Animated.Text style={[styles.word, styles.sizer]}>
        {longest}
      </Animated.Text>
      {words.map((word, index) => (
        <FadingWord
          key={word}
          word={word}
          index={index}
          at={at}
          color={color}
        />
      ))}
    </View>
  )
}

export function DraftSort({
  metrics,
  sort,
  onSort,
  showAge,
  onToggleAge,
  trailing
}: {
  metrics: DraftMetric[]
  sort: DraftSortField[]
  onSort: (fields: DraftSortField[]) => void
  showAge: boolean
  onToggleAge: () => void
  /**
   * Drawn beside the Sort button, on its row, or on a line of its own under
   * it where the row is too narrow for both. Its own `marginLeft: 'auto'`
   * keeps it at the right on either.
   */
  trailing?: React.ReactNode
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const [open, setOpen] = useState(false)
  const [picking, setPicking] = useState<number | null>(null)
  const fields = [
    { id: ageField, label: 'League age' },
    { id: 'name', label: 'Player' },
    ...metrics.map(m => ({ id: m.id, label: m.name }))
  ]
  const positions = ['Primary', 'Secondary', 'Tertiary']
  /** What the sort at `at` may be: any field no other sort has taken. */
  const choices = (
    at: number
  ): Array<{
    id: string
    label: string
    selected: boolean
    onPress: () => void
  }> => [
    ...(at === 0
      ? []
      : [
          {
            id: 'none',
            label: 'Choose None',
            selected: sort[at] == null,
            onPress: () => {
              onSort(sort.filter((_, i) => i !== at))
            }
          }
        ]),
    ...fields
      .filter(f => !sort.some((s, i) => i !== at && s.id === f.id))
      .map(f => ({
        id: f.id,
        label: 'Choose ' + f.label,
        selected: sort[at]?.id === f.id,
        onPress: () => {
          const next = [...sort]
          next[at] = sort[at]?.id === f.id ? sort[at] : sortField(f.id)
          onSort(next)
        }
      }))
  ]
  return (
    <>
      {/* What comes beside Sort may take a second line: the row's height
          eases to it, in and out as a pick's rows do, for the pill comes
          with the first pick. Sort itself never moves in the row, so it has no
          layout transition: on a phone that would also ease the moves the
          page makes around the row, and leave Sort behind them. */}
      <Expanding open resize="gentle" testID="draft-sort-row">
        <View style={styles.row}>
          <Button
            testID="draft-sort-options"
            compact
            kind="secondary"
            label="Sort"
            accessibilityLabel="Sort and columns"
            onPress={() => {
              setOpen(true)
            }}
          />
          {trailing}
        </View>
      </Expanding>
      {/* A sort is chosen on a full-screen page over the settings, in their
          own modal: iOS drops a modal presented while another is up or
          going, and leaves the screen under it dead. */}
      <PickerDialog
        visible={open}
        onClose={() => {
          if (picking == null) setOpen(false)
          else setPicking(null)
        }}
        cover={
          picking == null ? undefined : (
            <ChoicePage
              // Another sort's list starts at its top.
              key={picking}
              testID="draft-sort-choices"
              title={positions[picking] + ' sort'}
              choices={choices(picking)}
              onClose={() => {
                setPicking(null)
              }}
            />
          )
        }
      >
        <DialogStack>
          <UmpireHeading>Sort and columns</UmpireHeading>
          <ListCard>
            <ListRow
              title="League age column"
              end={
                <Switch
                  testID="draft-age-column"
                  accessibilityLabel="League age column"
                  value={showAge}
                  onValueChange={onToggleAge}
                />
              }
            />
          </ListCard>
          <MotionListCard>
            {positions.slice(0, sort.length + 1).flatMap((position, index) => {
              const key = sort[index]
              const rows = [
                <ListRow
                  key={position + ' sort'}
                  testID={'draft-sort-field-' + (index + 1)}
                  title={position + ' sort'}
                  detail={fields.find(f => f.id === key?.id)?.label ?? 'None'}
                  onPress={() => {
                    setPicking(index)
                  }}
                />
              ]
              if (key == null) return rows
              const direction = key.descending ? 'Descending' : 'Ascending'
              return [
                ...rows,
                // A setting with two values, which a tap turns over: no
                // chevron, since it opens nothing.
                <Pressable
                  key={position + ' direction'}
                  testID={'draft-sort-direction-' + (index + 1)}
                  accessibilityRole="button"
                  accessibilityLabel={position + ' direction, ' + direction}
                  accessibilityHint="Turns the direction over"
                  onPress={() => {
                    onSort(
                      sort.map((s, i) =>
                        i === index ? { ...s, descending: !s.descending } : s
                      )
                    )
                  }}
                  style={({ pressed }) => pressed && styles.pressed}
                >
                  <ListRow
                    title={position + ' direction'}
                    end={
                      <FadingValue
                        words={['Ascending', 'Descending']}
                        current={key.descending ? 1 : 0}
                        color={theme.linkTextColor}
                      />
                    }
                  />
                </Pressable>
              ]
            })}
          </MotionListCard>
          <Button
            testID="draft-sort-done"
            label="Done"
            onPress={() => {
              setOpen(false)
            }}
          />
        </DialogStack>
      </PickerDialog>
    </>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  row: {
    flexDirection: 'row' as const,
    flexWrap: 'wrap' as const,
    alignItems: 'center' as const,
    gap: theme.rem(0.5)
  },
  pressed: { backgroundColor: theme.highlightRowActiveBackground },
  word: { fontSize: theme.rem(1), fontFamily: theme.regularTextFont },
  // In flow but unseen: it keeps the value as wide as its longer word.
  sizer: { opacity: 0 },
  over: { position: 'absolute' as const, top: 0, right: 0 }
}))

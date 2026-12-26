import React from 'react'
import { Image, Pressable, ScrollView, Text, View } from 'react-native'
import Animated, {
  interpolateColor,
  useAnimatedStyle
} from 'react-native-reanimated'

import type { AvailablePicture } from '../../common/pictureCatalog'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { ButtonIcon } from './ButtonIcon'
import { clearOf, useEasedToggle } from './easedToggle'

export interface PhotoGridProps {
  entries: AvailablePicture[]
  selectedId?: string
  onSelect: (id: string) => void
  onUpload: () => void
  /** Eases the chosen picture's border and check (`ui-state-animation`). */
  eased?: boolean
}

export function PhotoGrid({
  entries,
  selectedId,
  onSelect,
  onUpload,
  eased = false
}: PhotoGridProps): React.ReactElement {
  const styles = getStyles(useTheme())
  return (
    <ScrollView style={styles.scroll} testID="sports-picture-grid">
      <View style={styles.grid}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Add Photo"
          onPress={onUpload}
          style={styles.cell}
        >
          <View style={styles.upload}>
            <ButtonIcon name="add">
              <Text style={styles.plus}>+</Text>
            </ButtonIcon>
            <Text style={styles.label}>Add Photo</Text>
          </View>
        </Pressable>
        {entries
          .filter(entry => entry.kind === 'photo')
          .map(entry => (
            <Pressable
              key={entry.id}
              accessibilityRole="button"
              accessibilityLabel={entry.label}
              accessibilityState={{ selected: selectedId === entry.id }}
              onPress={() => {
                onSelect(entry.id)
              }}
              style={styles.cell}
            >
              {eased ? (
                <EasedPicture
                  entry={entry}
                  selected={selectedId === entry.id}
                />
              ) : (
                <View
                  style={[
                    styles.picture,
                    selectedId === entry.id && styles.selected
                  ]}
                >
                  <Image
                    source={{ uri: entry.url }}
                    accessibilityLabel={entry.label}
                    style={styles.image}
                    resizeMode="contain"
                  />
                  {selectedId === entry.id && (
                    <ButtonIcon name="check">
                      <Text style={styles.check}>✓</Text>
                    </ButtonIcon>
                  )}
                </View>
              )}
            </Pressable>
          ))}
      </View>
    </ScrollView>
  )
}

/** A picture whose border and check come and go together, from one value. */
function EasedPicture({
  entry,
  selected
}: {
  entry: AvailablePicture
  selected: boolean
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const chosen = useEasedToggle(selected)
  const colors = [clearOf(theme.primaryButtonColor), theme.primaryButtonColor]
  const border = useAnimatedStyle(
    () => ({ borderColor: interpolateColor(chosen.value, [0, 1], colors) }),
    colors
  )
  const mark = useAnimatedStyle(() => ({ opacity: chosen.value }))
  return (
    <Animated.View style={[styles.picture, border]}>
      <Image
        source={{ uri: entry.url }}
        accessibilityLabel={entry.label}
        style={styles.image}
        resizeMode="contain"
      />
      <Animated.View
        aria-hidden
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={[styles.mark, mark]}
      >
        <ButtonIcon name="check">
          <Text style={styles.check}>✓</Text>
        </ButtonIcon>
      </Animated.View>
    </Animated.View>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  scroll: { maxHeight: 390, width: '100%' as const },
  grid: { flexDirection: 'row' as const, flexWrap: 'wrap' as const },
  cell: { width: '33.333333%' as const, aspectRatio: 1, padding: 5 },
  picture: {
    flex: 1,
    borderRadius: 12,
    borderWidth: 2,
    borderColor: 'transparent',
    backgroundColor: theme.cardBackgroundColor,
    padding: 8
  },
  selected: { borderColor: theme.primaryButtonColor },
  upload: {
    flex: 1,
    borderRadius: 12,
    borderWidth: 2,
    borderColor: theme.defaultBorderColor,
    justifyContent: 'center' as const,
    alignItems: 'center' as const
  },
  plus: { color: theme.primaryTextColor, fontSize: 35 },
  label: { color: theme.primaryTextColor, fontSize: 14 },
  image: { width: '100%' as const, height: '100%' as const },
  mark: {
    position: 'absolute' as const,
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    pointerEvents: 'none' as const
  },
  check: {
    position: 'absolute' as const,
    top: 3,
    right: 5,
    color: theme.primaryTextColor,
    fontSize: 18
  }
}))

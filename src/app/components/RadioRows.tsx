import React from 'react'
import { Pressable, Text, View } from 'react-native'

import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { CardThemeScope } from './ActionRow'
import { ListCard } from './ListCard'
import { getListRowStyles } from './ListRow'
import { RadioMark } from './RadioMark'
import { spacePress } from './spacePress'

export interface RadioChoice<K extends string> {
  key: K
  label: string
  /** The row's whole accessible name, in place of its label. */
  accessibilityLabel?: string
}

export interface RadioRowsProps<K extends string> {
  /** What is chosen, read as the group's name. */
  label: string
  choices: ReadonlyArray<RadioChoice<K>>
  /** The chosen row's key; none is checked without one. */
  value: K | undefined
  onChoose: (key: K) => void
}

/**
 * One choice among a few, as rows in a card with a radio mark at the right
 * of each: for choices too many or too long for one line of pills.
 */
export function RadioRows<K extends string>({
  label,
  choices,
  value,
  onChoose
}: RadioRowsProps<K>): React.ReactElement {
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={label}>
      <CardThemeScope>
        <ListCard>
          {choices.map(choice => (
            <RadioRow
              key={choice.key}
              label={choice.label}
              accessibilityLabel={choice.accessibilityLabel}
              on={choice.key === value}
              onPress={() => {
                onChoose(choice.key)
              }}
            />
          ))}
        </ListCard>
      </CardThemeScope>
    </View>
  )
}

/** One row, on the card's own theme. */
function RadioRow({
  label,
  accessibilityLabel = label,
  on,
  onPress
}: {
  label: string
  accessibilityLabel?: string
  on: boolean
  onPress: () => void
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const rowStyles = getListRowStyles(theme)
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ checked: on }}
      // react-native-web does not render `aria-checked` from the state above.
      aria-checked={on}
      onPress={onPress}
      {...spacePress(onPress)}
      style={({ pressed }) => [styles.row, pressed && rowStyles.pressed]}
    >
      <Text style={[rowStyles.title, styles.label]}>{label}</Text>
      <RadioMark on={on} />
    </Pressable>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  row: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: theme.rem(theme.spaceMdRem),
    minHeight: theme.rem(3),
    paddingHorizontal: theme.rem(theme.cardContentInsetRem),
    paddingVertical: theme.rem(theme.spaceSmRem)
  },
  label: { flex: 1, minWidth: 0 }
}))

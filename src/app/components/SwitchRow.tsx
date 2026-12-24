import React, { memo } from 'react'
import { Pressable, Switch } from 'react-native'

import { useTheme } from '../theme/ThemeContext'
import { ListRow, type ListRowProps } from './ListRow'

/**
 * A `ListRow` chosen with the app's switch where its badge would be, on when
 * chosen. Pressing the row or the switch flips it. Memoized on plain props
 * and one `onToggle` shared by every row, so a flip draws that row alone.
 */
export const SwitchRow = memo(function SwitchRow({
  id,
  value,
  onToggle,
  switchLabel,
  disabled,
  ...row
}: Pick<ListRowProps, 'title' | 'subtitle' | 'detail'> & {
  id: string
  value: boolean
  onToggle: (id: string, on: boolean) => void
  /** The switch's own label, for a screen reader on the web. */
  switchLabel: string
  disabled: boolean
}): React.ReactElement {
  const theme = useTheme()
  const onValueChange = (on: boolean): void => {
    onToggle(id, on)
  }
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={
        row.subtitle == null ? row.title : row.title + ', ' + row.subtitle
      }
      aria-selected={value}
      accessibilityState={{ disabled, selected: value }}
      disabled={disabled}
      onPress={() => {
        onValueChange(!value)
      }}
      style={({ pressed }) =>
        pressed && { backgroundColor: theme.highlightRowActiveBackground }
      }
    >
      <ListRow
        {...row}
        end={
          // Takes the switch's own click: on the web it would also reach
          // the row and flip the switch straight back.
          <Pressable accessible={false} focusable={false}>
            <Switch
              accessibilityLabel={switchLabel}
              value={value}
              disabled={disabled}
              onValueChange={onValueChange}
            />
          </Pressable>
        }
      />
    </Pressable>
  )
})

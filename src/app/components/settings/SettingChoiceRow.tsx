import React, { useMemo, useState } from 'react'
import { Text } from 'react-native'

import { useTheme } from '../../theme/ThemeContext'
import { ChoiceSheet } from '../ChoiceSheet'
import { InPlaceFade } from '../InPlaceFade'
import { getListRowStyles, ListRow } from '../ListRow'
import { Reveal } from '../Reveal'
import { GatedView } from './GatedView'

/**
 * A setting whose choices are too long for one line: its name over the
 * choice it holds, with a chevron that opens the choices as rows. A new
 * choice crosses with the old one where it stands, easing the row's height
 * when one of them wraps; the row itself stays, so that the sheet has it to
 * give the focus back to.
 */
export function SettingChoiceRow<Id extends string | number>({
  label,
  options,
  selected,
  onSelect,
  disabled = false,
  accessibilityLabel
}: {
  label: string
  options: ReadonlyArray<{ id: Id; label: string }>
  selected: Id
  onSelect: (id: Id) => void
  disabled?: boolean
  /**
   * The row's name, where its label alone would repeat another row's; it is
   * read with the choice it holds, as the row's own name is.
   */
  accessibilityLabel?: string
}): React.ReactElement {
  const styles = getListRowStyles(useTheme())
  const [open, setOpen] = useState(false)
  const chosen = options.find(option => option.id === selected)?.label
  // The same element while it reads the same, so there is nothing new to draw
  // as its host draws again.
  const row = useMemo(
    () => (
      <ListRow
        title={label}
        titleNumberOfLines={0}
        // It is known by this as its name changes with the choice: the motion
        // check then follows the row, and judges the words that cross in it.
        testID="setting-choice"
        accessibilityLabel={[accessibilityLabel ?? label, chosen]
          .filter(part => part != null)
          .join(', ')}
        detailContent={
          chosen != null && (
            <InPlaceFade id={chosen}>
              <Text style={styles.subtitle}>{chosen}</Text>
            </InPlaceFade>
          )
        }
        disabled={disabled}
        onPress={() => {
          setOpen(true)
        }}
      />
    ),
    [label, chosen, disabled, styles, accessibilityLabel]
  )
  return (
    <GatedView gated={disabled}>
      <Reveal resizes>{row}</Reveal>
      {/* Kept while hidden, so it leaves along the path it came by. */}
      <ChoiceSheet
        visible={open}
        title={label}
        choices={options.map(option => ({
          label: option.label,
          selected: option.id === selected,
          onPress: () => {
            if (option.id !== selected) onSelect(option.id)
          }
        }))}
        onClose={() => {
          setOpen(false)
        }}
      />
    </GatedView>
  )
}

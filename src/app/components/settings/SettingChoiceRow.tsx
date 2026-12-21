import React, { useState } from 'react'

import { ChoiceSheet } from '../ChoiceSheet'
import { CrossFade } from '../CrossFade'
import { ListRow } from '../ListRow'
import { Reveal } from '../Reveal'
import { GatedView } from './GatedView'

/**
 * A setting whose choices are too long for one line: its name over the
 * choice it holds, with a chevron that opens the choices as rows. A new
 * choice crosses with the old one where it stands, easing the row's height
 * when one of them wraps.
 */
export function SettingChoiceRow<Id extends string | number>({
  label,
  options,
  selected,
  onSelect,
  disabled = false
}: {
  label: string
  options: ReadonlyArray<{ id: Id; label: string }>
  selected: Id
  onSelect: (id: Id) => void
  disabled?: boolean
}): React.ReactElement {
  const [open, setOpen] = useState(false)
  const chosen = options.find(option => option.id === selected)
  return (
    <GatedView gated={disabled}>
      <Reveal resizes>
        <CrossFade id={chosen?.label ?? ''}>
          <ListRow
            title={label}
            titleNumberOfLines={0}
            subtitle={chosen?.label}
            subtitleNumberOfLines={0}
            disabled={disabled}
            onPress={() => {
              setOpen(true)
            }}
          />
        </CrossFade>
      </Reveal>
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

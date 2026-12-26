import React from 'react'

import { SectionHeader, type SectionHeaderProps } from './SectionHeader'

export interface StepHeaderProps extends Pick<
  SectionHeaderProps,
  'title' | 'note' | 'noteActions' | 'actions' | 'titleLines'
> {
  /** Its number on the screen, from `stepNumbers`; a section with none is unnumbered. */
  step?: number
}

/**
 * The header of a section on a screen that is worked through in steps:
 * `Step 2: Blackout dates`, or the title alone for a section that is not one
 * of them. Both are drawn as written, so a screen's numbered and unnumbered
 * headers read as one kind. A title or a count that changes, as a step takes
 * its number, crosses to the new one where it stands.
 */
export function StepHeader({
  step,
  title,
  ...section
}: StepHeaderProps): React.ReactElement {
  return (
    <SectionHeader
      {...section}
      title={step == null ? title : `Step ${step}: ${title}`}
      uppercase={false}
      crosses
    />
  )
}

/**
 * The number of each step a screen shows, from 1 in the order given. A step
 * left out has none, and the ones after it close up.
 */
export function stepNumbers<Key extends string>(
  present: readonly Key[]
): Partial<Record<Key, number>> {
  const numbers: Partial<Record<Key, number>> = {}
  present.forEach((key, index) => {
    numbers[key] = index + 1
  })
  return numbers
}

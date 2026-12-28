import { Button, type ButtonProps } from '../app/components/Button'
import { EasedButton } from '../app/components/EasedButton'
import { propsOf } from './fiberProps'

/** What each `Button` and `EasedButton` now drawn was given, in page order. */
export const buttons = (): ButtonProps[] =>
  propsOf<ButtonProps>(Button, EasedButton)

/**
 * The labels of the filled pills now drawn, in page order: a form has one
 * (docs/ui-rules.md, "One filled button per form").
 */
export const filledButtons = (): string[] =>
  buttons()
    .filter(
      ({ kind = 'primary', color }) =>
        kind === 'primary' || kind === 'dark' || color != null
    )
    .map(({ label }) => label)

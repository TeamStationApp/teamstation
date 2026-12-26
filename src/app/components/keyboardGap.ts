import type { Theme } from '../theme/ThemeContext'

/** The space a field scrolled into view keeps above the keyboard's top edge. */
export const KEYBOARD_GAP = 16

/** A field's height, in rem. */
export const FIELD_HEIGHT_REM = 3

/**
 * How far a notice's foot stands above the keyboard: clear of a field
 * scrolled to `KEYBOARD_GAP` above it, with the same space again between them.
 */
export const noticeKeyboardGap = (theme: Theme): number =>
  KEYBOARD_GAP + theme.rem(FIELD_HEIGHT_REM) + KEYBOARD_GAP

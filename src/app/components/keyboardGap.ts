import type { Theme } from '../theme/ThemeContext'

/**
 * The space kept above the keyboard's top edge by a field scrolled into view
 * on an iPhone, and by a message shown with its field on either phone.
 */
export const KEYBOARD_GAP = 16

/** A field's height, in rem. */
export const FIELD_HEIGHT_REM = 3

/**
 * The space an Android page keeps under its focused field, in rem
 * (`usePageKeyboard`). It holds the message line a field shows below itself.
 */
export const FIELD_ROOM_REM = 3

/**
 * How far a notice's foot stands above the keyboard: clear of a field
 * scrolled into view above it, with `KEYBOARD_GAP` between them. An Android
 * page scrolls its field higher than an iPhone's.
 */
export const noticeKeyboardGap = (theme: Theme, platform: string): number =>
  (platform === 'android' ? theme.rem(FIELD_ROOM_REM) : KEYBOARD_GAP) +
  theme.rem(FIELD_HEIGHT_REM) +
  KEYBOARD_GAP

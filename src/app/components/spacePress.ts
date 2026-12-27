import { type NativeSyntheticEvent, Platform } from 'react-native'

/**
 * Lets Space press a row that is not a button, as it does a checkbox, radio
 * or switch input: react-native-web presses only a button on Space. A held
 * key's repeats are taken too, so the page does not scroll, and press
 * nothing. Spread onto the row's `Pressable`; empty in the apps.
 */
export function spacePress(
  onPress: () => void,
  disabled = false
): { onKeyDown?: (event: NativeSyntheticEvent<unknown>) => void } {
  if (Platform.OS !== 'web') return {}
  return {
    onKeyDown: event => {
      const { key, repeat } = event.nativeEvent as {
        key?: string
        repeat?: boolean
      }
      if (key !== ' ') return
      event.preventDefault()
      if (!disabled && repeat !== true) onPress()
    }
  }
}

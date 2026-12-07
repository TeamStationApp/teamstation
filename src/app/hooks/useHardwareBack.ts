import { useEffect } from 'react'
import { BackHandler, Platform } from 'react-native'

/**
 * Android's hardware Back answered by `handler` while `active`: true when it
 * took the press, false to hand it on. Hardware Back exists only on Android,
 * and react-native-web's `BackHandler` logs an error when it is subscribed,
 * so nothing listens elsewhere. A new `handler` listens in place of the old
 * one (newest first, as `BackHandler` asks them), so pass a stable one.
 */
export function useHardwareBack(active: boolean, handler: () => boolean): void {
  useEffect(() => {
    if (Platform.OS !== 'android' || !active) return
    const back = BackHandler.addEventListener('hardwareBackPress', handler)
    return () => {
      back.remove()
    }
  }, [active, handler])
}

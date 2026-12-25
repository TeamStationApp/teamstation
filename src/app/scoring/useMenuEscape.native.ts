import { useCallback, useRef } from 'react'

import { useHardwareBack } from '../hooks/useHardwareBack'

/**
 * While a menu is open, Android's Back closes it and does nothing else. It
 * listens from when the menu opens, after the address bar's own listener, so
 * it is asked first. An iPhone has no system Back, and a phone has no
 * trigger to give the focus back to.
 */
export function useMenuEscape(
  open: boolean,
  close: () => void,
  _trigger: string
): void {
  const closing = useRef(close)
  closing.current = close
  const back = useCallback(() => {
    closing.current()
    return true
  }, [])
  useHardwareBack(open, back)
}

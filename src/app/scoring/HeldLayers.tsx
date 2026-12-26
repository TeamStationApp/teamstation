import React, {
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore
} from 'react'
import { type StyleProp, View, type ViewStyle } from 'react-native'

import { FadeLayers } from '../components/FadeLayers'
import { SwappedOut, useSwappedOut } from '../components/Swapped'
import { createInnerSheets, InsideHeldSheet } from './useHeldSheet'

/**
 * `FadeLayers` whose contents open held sheets of their own: one that gives
 * way with a sheet open sends that sheet away first, and stays, taking no
 * taps, until it has gone. Then it fades into the content given by then.
 */
export function HeldLayers({
  layerKey,
  style,
  children
}: {
  layerKey: string
  style?: StyleProp<ViewStyle>
  children: React.ReactNode
}): React.ReactElement {
  const on = useRef({ key: layerKey, children })
  const inside = useRef(useMemo(createInnerSheets, []))
  const sheets = inside.current
  const covered = useSyncExternalStore(sheets.subscribe, sheets.any)
  const stays = on.current.key !== layerKey && covered
  if (!stays) {
    // Each content has its own: those of one on its way out stay told to go.
    if (on.current.key !== layerKey) inside.current = createInnerSheets()
    on.current = { key: layerKey, children }
  }
  useLayoutEffect(() => {
    if (stays) sheets.tell(true)
  }, [stays, sheets])
  return (
    <FadeLayers layerKey={on.current.key} style={style}>
      <View
        style={[{ flex: 1, minHeight: 0 }, stays && { pointerEvents: 'none' }]}
      >
        <StillOut stays={stays}>
          <InsideHeldSheet inside={inside.current}>
            {on.current.children}
          </InsideHeldSheet>
        </StillOut>
      </View>
    </FadeLayers>
  )
}

/** Content that waits to go has given way already, as one that fades has. */
function StillOut({
  stays,
  children
}: {
  stays: boolean
  children: React.ReactNode
}): React.ReactElement {
  const out = useSwappedOut()
  return (
    <SwappedOut.Provider value={out || stays}>{children}</SwappedOut.Provider>
  )
}

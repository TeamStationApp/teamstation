import React, { useRef } from 'react'
import { View } from 'react-native'

import { InPlaceFade } from '../components/InPlaceFade'
import { Reveal } from '../components/Reveal'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import {
  type CameraPanelDrawn,
  type CameraPanelKnown,
  type CameraPanelView,
  cameraPanelView
} from './cameraPanelView'

/** What the camera panel draws, from what it knows now and last drew. */
export function useCameraPanelView(known: CameraPanelKnown): CameraPanelDrawn {
  const last = useRef<CameraPanelDrawn>({ view: 'nothing' })
  last.current = cameraPanelView(last.current, known)
  return last.current
}

export interface CameraPanelBodyProps {
  view: CameraPanelView
  /** What that view draws, in a column; not drawn for `nothing`. */
  children: React.ReactNode
}

/**
 * The camera panel's body, on the web and on a phone. "No videos" and the
 * cameras fade into each other as the height eases between them; either grows
 * in from nothing, and shrinks out drawn as it last was.
 */
export function CameraPanelBody({
  view,
  children
}: CameraPanelBodyProps): React.ReactElement {
  const styles = getStyles(useTheme())
  return (
    <Reveal shown={view !== 'nothing'} resizes swaps>
      <InPlaceFade id={view}>
        <View style={styles.column}>{children}</View>
      </InPlaceFade>
    </Reveal>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  column: { gap: theme.rem(theme.spaceMdRem) }
}))

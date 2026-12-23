import type React from 'react'
import { View } from 'react-native'

import type { LiftMotion } from './composerLiftModel'

/** The browser places the composer itself: nothing here moves it. */
export { plainLift as useComposerLift } from './composerLiftModel'

export type LiftedViewProps = React.ComponentProps<typeof View> & {
  lift?: LiftMotion
}
export const LiftedView = View as React.ComponentType<LiftedViewProps>

export function FadedHistory(props: {
  fade: LiftMotion | undefined
  children: React.ReactElement
}): React.ReactElement {
  return props.children
}

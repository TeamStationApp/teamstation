import React from 'react'

import { SectionHeader, type SectionHeaderProps } from './SectionHeader'
import { StateCrossFade } from './StateCrossFade'

/**
 * `SectionHeader` whose count or words change while it is on show: the old
 * heading fades into the new one on its one line. One that holds a pill keeps
 * it mounted, and fades out, then in.
 */
export function EasedHeader(props: SectionHeaderProps): React.ReactElement {
  const { title, note, actions, noteActions, onAction } = props
  return (
    <StateCrossFade
      id={`${title}\n${note ?? ''}`}
      sequential={actions != null || noteActions != null || onAction != null}
    >
      <SectionHeader {...props} />
    </StateCrossFade>
  )
}

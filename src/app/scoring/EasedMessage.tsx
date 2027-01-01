import React, { useRef } from 'react'

import { Reveal, type ToLose } from '../components/Reveal'
import { Swapped } from '../components/Swapped'
import { ScoringError } from './ScoringSheet'

/**
 * A message that comes and goes over controls already on show: it grows in,
 * moving what is below it, and shrinks out as it last was. Words that change
 * while it stays fade from the old to the new. It carries its column's gap:
 * after it when it can be the column's first child, before it otherwise.
 */
export function EasedMessage({
  message,
  gapBefore,
  gapAfter,
  toLose,
  eases = false,
  testID,
  draw = words => <ScoringError message={words} />
}: {
  /** The words; without them there is no message. */
  message: string | undefined
  gapBefore?: number
  gapAfter?: number
  /** As `Reveal`'s. */
  toLose?: React.Ref<ToLose>
  /** As `Reveal`'s: it grows and shrinks with Reduce Motion on too. */
  eases?: boolean
  testID?: string
  /** Draws it, with what belongs to it (a Retry); the sheet's red by default. */
  draw?: (words: string) => React.ReactNode
}): React.ReactElement {
  const last = useRef(message)
  if (message != null) last.current = message
  const words = last.current ?? ''
  return (
    <Reveal
      shown={message != null}
      gapBefore={gapBefore}
      gapAfter={gapAfter}
      toLose={toLose}
      eases={eases}
      testID={testID}
    >
      <Swapped swapKey={words}>{draw(words)}</Swapped>
    </Reveal>
  )
}

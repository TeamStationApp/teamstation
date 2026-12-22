import React, { cloneElement } from 'react'
import { View } from 'react-native'

import { Reveal, useLeaving } from '../../components/Reveal'
import { Swapped, useSwappedOut } from '../../components/Swapped'
import { LeavingContext, useIsLeaving } from './planMotion'

/** The Plan tab's gap between what stands under its sheet. */
export const PLAN_TAB_GAP = 12
const LINE_GAP = 6

/** One line under the sheet. */
export interface PlanMessage {
  /** What it is about: with new words it stays, and fades into them. */
  key: string
  words: string
  testID?: string
  view: React.ReactElement<{ testID?: string }>
}

/**
 * Lines under the sheet that come and go: each grows in and shrinks out,
 * moving the rest, and so does the list with the first and the last.
 */
export function PlanMessages({
  messages,
  testID
}: {
  /** A list whose identity changes only with what is in it. */
  messages: readonly PlanMessage[]
  testID: string
}): React.ReactElement {
  return (
    <Reveal shown={messages.length > 0} gapBefore={PLAN_TAB_GAP}>
      <Lines messages={messages} testID={testID} />
    </Reveal>
  )
}

/** Words on their way out give up their name to what replaces them. */
function Words({
  message: { testID, view }
}: {
  message: PlanMessage
}): React.ReactElement {
  const leaving = useIsLeaving()
  const swappedOut = useSwappedOut()
  return cloneElement(view, {
    testID: leaving || swappedOut ? undefined : testID
  })
}

const keyOf = (message: PlanMessage): string => message.key

function Lines({
  messages,
  testID
}: {
  messages: readonly PlanMessage[]
  testID: string
}): React.ReactElement {
  const { entries, gone } = useLeaving(messages, keyOf)
  return (
    <View testID={testID} style={{ gap: LINE_GAP }}>
      {entries.map(({ key, item, shown, fresh }) => (
        <LeavingContext.Provider key={key} value={!shown}>
          <Reveal
            shown={shown}
            appear={fresh}
            gapAfter={LINE_GAP}
            onGone={() => {
              gone(key)
            }}
          >
            <Swapped swapKey={item.words}>
              <Words message={item} />
            </Swapped>
          </Reveal>
        </LeavingContext.Provider>
      ))}
    </View>
  )
}

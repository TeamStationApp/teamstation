import React from 'react'
import { Text } from 'react-native'

import { lstrings } from '../locales/strings'
import { ScoringSheet } from './ScoringSheet'
import { useScoringSheetTheme } from './scoringSheetTheme'

/**
 * A tab's help, in a sheet that slides up from the bottom only as tall as
 * its text. Done, a pull down or a tap on the backdrop closes it.
 */
export function HelpSheet({
  visible,
  text,
  onClose
}: {
  /** False while it slides out, for a caller that keeps it drawn. */
  visible?: boolean
  text: string
  onClose: () => void
}): React.ReactElement {
  const theme = useScoringSheetTheme()
  return (
    <ScoringSheet
      visible={visible}
      title={lstrings.roster_help}
      scroll={false}
      swipeToDismiss
      done
      onClose={onClose}
    >
      <Text
        testID="Help sheet text"
        style={{
          color: theme.primaryTextColor,
          fontFamily: theme.regularTextFont,
          fontSize: 16,
          lineHeight: 22
        }}
      >
        {text}
      </Text>
    </ScoringSheet>
  )
}

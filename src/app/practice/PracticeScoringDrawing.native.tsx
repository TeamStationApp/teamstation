import React from 'react'
import { Path, Svg } from 'react-native-svg'

import { PRACTICE_SCORING_PATH } from './practiceScoringPaths'

/** The drawing on Home's Practice Scoring row. */
export function PracticeScoringDrawing({
  size,
  color
}: {
  size: number
  color: string
}): React.ReactElement {
  return (
    <Svg width={size} height={size} viewBox="0 0 32 32">
      <Path
        d={PRACTICE_SCORING_PATH}
        fill="none"
        stroke={color}
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  )
}

import React from 'react'
import { Text, View } from 'react-native'

import { useLastDefined } from '../components/stateMotion'
import { useTheme } from '../theme/ThemeContext'
import { FIELD_SCALE, FieldMotion } from './FieldMotion'
import type { RunnerDragView } from './runnerDrag'
/** Where a dragged runner is dropped to call him Safe or Out. */
export function RunnerDragTargets({
  view: dragged
}: {
  view: RunnerDragView | null
}): React.ReactElement | null {
  const theme = useTheme()
  const view = useLastDefined(dragged)
  if (view == null) return null
  return (
    <View pointerEvents="none" style={{ position: 'absolute', inset: 0 }}>
      {(['safe', 'out'] as const).map(key => (
        <FieldMotion
          key={key}
          open={dragged != null}
          from={FIELD_SCALE}
          accessibilityState={{
            disabled: key === 'safe' && view.safeDisabled != null
          }}
          accessibilityHint={key === 'safe' ? view.safeDisabled : undefined}
          accessibilityLabel={`${key === 'safe' ? 'Safe' : 'Out'} drag target`}
          style={{
            position: 'absolute',
            left: view[key].x,
            top: view[key].y,
            width: view[key].width,
            height: view[key].height,
            borderRadius: theme.rem(theme.radiusRem),
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor:
              key === 'safe'
                ? view.hovered === key
                  ? theme.scoringSafeColor
                  : theme.scoringSafeIdleColor
                : view.hovered === key
                  ? theme.scoringOutColor
                  : theme.scoringOutIdleColor
          }}
        >
          <Text
            selectable={false}
            style={{
              fontFamily: theme.semiBoldTextFont,
              fontSize: 21,
              fontWeight: '700',
              color: theme.scoringDecisionText
            }}
          >
            {key === 'safe' ? 'Safe' : 'Out'}
          </Text>
        </FieldMotion>
      ))}
    </View>
  )
}

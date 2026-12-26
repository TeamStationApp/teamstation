import React from 'react'
import { Text, View } from 'react-native'

import { useKept } from '../components/Expanding'
import { useTheme } from '../theme/ThemeContext'
import { FIELD_SCALE, FieldMotion } from './FieldMotion'
import type { RunnerDragView } from './runnerDrag'

/** One of the two targets, at the base the drag offers. */
interface Target {
  key: 'safe' | 'out'
  view: RunnerDragView
}

/**
 * Where a dragged runner is dropped to call him Safe or Out. Each base has a
 * pair of its own: as the drag reaches the next one, the pair there fades in
 * while the last one fades out. The drag reads its own view, never these, so
 * a drop on a pair counts from the moment it is offered.
 */
export function RunnerDragTargets({
  view
}: {
  view: RunnerDragView | null
}): React.ReactElement {
  const theme = useTheme()
  const targets: Target[] =
    view == null
      ? []
      : [
          { key: 'safe', view },
          { key: 'out', view }
        ]
  const kept = useKept(targets, target => `${target.key}-${target.view.to}`)
  // The offered pair first, ahead of one that is leaving.
  const drawn = [
    ...kept.filter(one => one.open),
    ...kept.filter(one => !one.open)
  ]
  return (
    <View pointerEvents="none" style={{ position: 'absolute', inset: 0 }}>
      {drawn.map(({ key: id, item: { key, view }, open }) => (
        <FieldMotion
          key={id}
          open={open}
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

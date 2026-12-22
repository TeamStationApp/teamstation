import React, { memo, useEffect, useRef } from 'react'
import {
  type GestureResponderEvent,
  Pressable,
  Text,
  View,
  type ViewStyle
} from 'react-native'
import Animated, {
  type AnimatedStyle,
  interpolateColor,
  useAnimatedStyle
} from 'react-native-reanimated'

import type { PlanCell as PlanCellValue } from '../../../common/gamePlan'
import { useEased } from '../../components/useEased'
import { useScoringSheetTheme } from '../scoringSheetTheme'
import { PLAN_CELL_FONT } from './planLayout'
import { CrossFade, useIsLeaving } from './planMotion'

const AnimatedPressable = Animated.createAnimatedComponent(Pressable)

/** How long a refused entry outlines its cell in red. */
export const PLAN_REFUSAL_MS = 600

/** See-through black, which a colour fades from and to. */
const CLEAR = 'rgba(0, 0, 0, 0)'

/** A cell's box: one column, one row, its value in the middle. */
const BOX = {
  flex: 1,
  borderWidth: 2,
  borderRadius: 4,
  alignItems: 'center',
  justifyContent: 'center'
} as const satisfies ViewStyle

/** The value's layer, which fills the box whichever value is leaving. */
const LAYER = {
  flexDirection: 'row',
  alignItems: 'center',
  justifyContent: 'center'
} as const satisfies ViewStyle

/**
 * A cell's look, the same on both platforms: its outline and fill ease on
 * as it is highlighted, and its outline red as it refuses an entry. A
 * position another player holds in the same inning is red.
 */
function useCellStyle(
  selected: boolean,
  refused: boolean,
  duplicated: boolean
): {
  box: AnimatedStyle<ViewStyle>
  text: {
    color: string
    fontFamily: string
    fontSize: number
    fontWeight: '700'
    textAlign: 'center'
  }
} {
  const {
    scoringSurface: { accent, danger, input, text }
  } = useScoringSheetTheme()
  const lit = useEased(selected)
  const wrong = useEased(refused)
  const box = useAnimatedStyle(() => ({
    borderColor: interpolateColor(
      wrong.value,
      [0, 1],
      [interpolateColor(lit.value, [0, 1], [CLEAR, accent]), danger]
    ),
    backgroundColor: interpolateColor(lit.value, [0, 1], [CLEAR, input])
  }))
  return {
    box,
    text: {
      ...PLAN_CELL_FONT,
      color: duplicated ? danger : text,
      fontWeight: '700',
      textAlign: 'center'
    }
  }
}

/** Where a cell stands on the sheet. */
export interface PlanCellPlace {
  row: number
  inning: number
}

/**
 * What a press on a cell does, the same object from one drawing of the sheet
 * to the next, so that a key or a pick draws only the cells it changes.
 */
export interface PlanCellActions {
  press: (at: PlanCellPlace) => void
  hold: (at: PlanCellPlace, event: GestureResponderEvent) => void
  release: () => void
}

/**
 * A plan cell on the web: its value, or the letter being typed into it, in
 * a box the sheet outlines while it is highlighted, and in red for a moment
 * when it refuses what was typed or pasted. It is no text field: a click
 * highlights it and opens the field picker, and the sheet, which takes the
 * focus, reads the keys, so no text is ever selected or edited in it. The
 * bench is blank. There is no hover style.
 */
export const WebPlanCell = memo(function WebPlanCell({
  row,
  inning,
  value,
  label,
  highlighted,
  editing,
  refused,
  duplicated = false,
  testID,
  actions
}: PlanCellPlace & {
  value: PlanCellValue
  label: string
  highlighted: boolean
  /** Whether another player holds its position in the same inning. */
  duplicated?: boolean
  /** What is being typed into it, which replaces its value once whole. */
  editing?: string
  refused: boolean
  testID?: string
  /** None for a cell on its way out. */
  actions?: PlanCellActions
}): React.ReactElement {
  const typed = useRef(false)
  useEffect(() => {
    typed.current = editing != null
  }, [editing])
  const leaving = useIsLeaving()
  const style = useCellStyle(highlighted, refused, duplicated)
  const shown = editing ?? value
  return (
    <AnimatedPressable
      testID={leaving ? undefined : testID}
      accessibilityRole="button"
      accessibilityLabel={shown === '' ? label : `${label}, ${shown}`}
      accessibilityState={{ selected: highlighted }}
      aria-selected={highlighted}
      // A click leaves the focus to the sheet, which reads the keys; the
      // cell is no tab stop.
      tabIndex={-1}
      onPress={() => {
        actions?.press({ row, inning })
      }}
      style={[
        BOX,
        // The sheet's focus shows as this outline; the browser's ring would
        // spill into its neighbours.
        { outlineWidth: 0 },
        style.box
      ]}
    >
      <CrossFade
        swapKey={`${shown}|${duplicated}`}
        // A letter shows as it is typed, the one that ends the edit too.
        atOnce={editing != null || typed.current}
        blank={shown === ''}
        style={LAYER}
      >
        <Text selectable={false} style={style.text}>
          {shown}
        </Text>
        {editing != null && (
          <View
            testID={testID == null ? undefined : `${testID} caret`}
            style={{
              width: 1.5,
              height: PLAN_CELL_FONT.fontSize,
              marginLeft: 1,
              backgroundColor: style.text.color
            }}
          />
        )}
      </CrossFade>
    </AnimatedPressable>
  )
})

/**
 * A plan cell on a phone: its value, nothing on the bench, and a tap that
 * opens the field picker for it. A hold opens the picker too and starts a drag onto it, which the
 * tab's root follows once the finger moves.
 */
export const NativePlanCell = memo(function NativePlanCell({
  row,
  inning,
  value,
  label,
  selected,
  duplicated = false,
  testID,
  actions
}: PlanCellPlace & {
  value: PlanCellValue
  label: string
  selected: boolean
  /** Whether another player holds its position in the same inning. */
  duplicated?: boolean
  testID?: string
  /** None for a cell on its way out. */
  actions?: PlanCellActions
}): React.ReactElement {
  const leaving = useIsLeaving()
  const style = useCellStyle(selected, false, duplicated)
  return (
    <AnimatedPressable
      testID={leaving ? undefined : testID}
      accessibilityRole="button"
      // The value is named with the cell, so it is read, and found, with it.
      accessibilityLabel={value === '' ? label : `${label}, ${value}`}
      accessibilityState={{ selected }}
      delayLongPress={300}
      onPress={() => {
        actions?.press({ row, inning })
      }}
      onLongPress={event => {
        actions?.hold({ row, inning }, event)
      }}
      onPressOut={actions?.release}
      style={[BOX, style.box]}
    >
      <CrossFade
        swapKey={`${value}|${duplicated}`}
        blank={value === ''}
        style={{ ...LAYER, pointerEvents: 'none' }}
      >
        <Text selectable={false} style={style.text}>
          {value}
        </Text>
      </CrossFade>
    </AnimatedPressable>
  )
})

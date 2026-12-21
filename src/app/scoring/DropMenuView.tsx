import React, { useEffect, useRef, useState } from 'react'
import {
  Pressable,
  ScrollView,
  useWindowDimensions,
  View,
  type ViewStyle
} from 'react-native'
import { GestureDetector, usePanGesture } from 'react-native-gesture-handler'
import Animated, {
  Easing,
  Keyframe,
  ReduceMotion
} from 'react-native-reanimated'

import { Modal } from '../components/Modal'
import { FADE_IN } from '../components/presenceMotion'
import { useMotionPreference } from '../components/useMotionPreference'
import { useInsets } from '../platform/safeArea'
import { DRAG_OPEN_PX, type DropMenu, type DropRect } from './dropMenu'
import { MODAL_ORIENTATIONS } from './modalOrientations'
import { SCORING_MENU, ScoringMenuButton } from './ScoringMenuAppearance'

export interface DropRow {
  key: string
  label: string
  disabled?: boolean
  /** A second, smaller line under the label. */
  subtext?: string
  /** The bases the row's play tags, drawn as a diamond on its right. */
  bases?: readonly number[]
}

/** A row's submenu: its rows, its accessibility label and an optional header. */
export interface DropSubmenu {
  rows: DropRow[]
  label: string
  header?: React.ReactNode
}

type ViewRef = React.ComponentRef<typeof View>

const GAP = 8
const HEADER_HEIGHT = 26
const panel: ViewStyle = {
  position: 'absolute',
  backgroundColor: SCORING_MENU.background,
  borderColor: SCORING_MENU.border,
  borderWidth: 1,
  borderRadius: 12,
  overflow: 'hidden',
  shadowColor: '#000000',
  shadowOpacity: 0.4,
  shadowRadius: 12,
  shadowOffset: { width: 0, height: 12 },
  elevation: 8
}

/** How long a panel takes to come. */
const MENU_IN_MS = 160
/** `EASE_OUT`'s curve: the app's ease to a stop. */
const EASE = Easing.bezier(0.2, 0.9, 0.3, 1)
/**
 * A panel grows from the button or row that opened it as it fades in.
 * Reduce Motion is read by the menu, which only fades it in then
 * (`FADE_IN`), so Reanimated's own reading of it must not skip this.
 */
const GROW = new Keyframe({
  0: { opacity: 0, transform: [{ scale: 0.92 }] },
  100: { opacity: 1, transform: [{ scale: 1 }], easing: EASE }
})
  .duration(MENU_IN_MS)
  .reduceMotion(ReduceMotion.Never)
/**
 * How long the menu's hidden modal stays mounted where nothing reports the
 * end of its dismissal (Android's, which is gone at once).
 */
const GONE_MS = 200

async function measure(view: ViewRef | null | undefined): Promise<DropRect> {
  return await new Promise(resolve => {
    if (view == null) return
    view.measureInWindow((x, y, width, height) => {
      resolve({ x, y, width, height })
    })
  })
}

/**
 * The phone's version of the web's drop menu: the trigger, and above it,
 * anchored to it, the panel of rows and its submenu beside the row that opens
 * it, one submenu open at a time. A tap on the trigger opens it for tapping. A press dragged up opens it
 * under the finger: the gesture is Gesture Handler's, on the trigger, so it
 * keeps the finger while the panel appears, and `useDropMenu` tests each
 * move against where the rows measured themselves on the screen.
 *
 * `side` is where the panel hangs from the trigger: More's opens to the
 * right from its left edge with the submenu to its right; Ball in Play's to
 * the left from its right edge, with the submenu to its left.
 */
export function DropMenuView({
  menu,
  label,
  disabled,
  side,
  width,
  rows,
  submenus,
  panelLabel,
  dismissLabel,
  triggerStyle,
  children
}: {
  menu: DropMenu
  label: string
  disabled: boolean
  side: 'left' | 'right'
  /** The panel's width: a share of the window's less `less`, and its most. */
  width: { share: number; less: number; most: number }
  rows: DropRow[]
  /** The submenu each row that opens one opens, by the row's key. */
  submenus: Record<string, DropSubmenu>
  panelLabel: string
  dismissLabel: string
  triggerStyle: ViewStyle
  children: React.ReactNode
}): React.ReactElement {
  const window = useWindowDimensions()
  const insets = useInsets()
  const reduced = useMotionPreference(true)
  // The menu's modal is hidden the moment the menu closes, panels and all, as
  // a sheet is (`ScoringSheetPresence`): a native modal still on show, however
  // empty, takes every touch on the screen and holds back the sheet a pick
  // opens. It stays mounted until its dismissal has finished, so `Modal`
  // hears when it has gone.
  const [drawn, setDrawn] = useState(menu.open)
  if (menu.open && !drawn) setDrawn(true)
  useEffect(() => {
    if (menu.open || !drawn) return
    const gone = setTimeout(() => {
      setDrawn(false)
    }, GONE_MS)
    return () => {
      clearTimeout(gone)
    }
  }, [menu.open, drawn])
  const handleDismiss = (): void => {
    if (!menu.open) setDrawn(false)
  }
  const entering = reduced ? FADE_IN : GROW
  const trigger = useRef<ViewRef>(null)
  const [anchor, setAnchor] = useState<DropRect>()
  const dragged = useRef(false)
  const views = useRef(new Map<string, ViewRef>())
  const locate = (): void => {
    measure(trigger.current)
      .then(setAnchor)
      .catch(() => undefined)
  }
  const handleClose = (): void => {
    menu.close()
  }
  const measureRows = (): void => {
    for (const [key, view] of views.current)
      measure(view)
        .then(rect => {
          menu.setRow(key, rect)
        })
        .catch(() => undefined)
  }
  const pan = usePanGesture({
    activeOffsetY: -DRAG_OPEN_PX,
    runOnJS: true,
    enabled: !disabled,
    onBegin: event => {
      dragged.current = false
      locate()
      menu.begin(event.absoluteX, event.absoluteY)
    },
    onActivate: event => {
      dragged.current = true
      menu.move(event.absoluteX, event.absoluteY)
    },
    onUpdate: event => {
      menu.move(event.absoluteX, event.absoluteY)
    },
    onFinalize: event => {
      if (event.canceled) menu.cancel()
      else menu.end(event.absoluteX, event.absoluteY)
    }
  })

  const panelWidth = Math.min(
    width.most,
    window.width * width.share - width.less
  )
  const top = Math.max(GAP, insets.top)
  const bottom =
    anchor == null ? SCORING_MENU.bottom : window.height - anchor.y + GAP
  const edge =
    side === 'left'
      ? Math.max(GAP, insets.left, anchor?.x ?? GAP)
      : Math.max(
          GAP,
          insets.right,
          anchor == null ? GAP : window.width - anchor.x - anchor.width
        )
  const open =
    menu.child != null && menu.child in submenus
      ? submenus[menu.child]
      : undefined
  const childHeight =
    open == null
      ? 0
      : open.rows.length * (SCORING_MENU.rowHeight + 1) +
        (open.header == null ? 0 : HEADER_HEIGHT)
  const childTop = Math.max(
    top,
    Math.min(
      (menu.child == null ? undefined : menu.rowRect(menu.child)?.y) ?? top,
      window.height - bottom - childHeight
    )
  )
  const row = (item: DropRow): React.ReactElement => (
    <MeasuredRow
      key={item.key}
      id={item.key}
      views={views.current}
      onMeasured={rect => {
        menu.setRow(item.key, rect)
      }}
      onGone={() => {
        menu.setRow(item.key, undefined)
      }}
    >
      <ScoringMenuButton
        label={item.label}
        subtext={item.subtext}
        bases={item.bases}
        disabled={item.disabled}
        submenuRight={item.key in submenus && side === 'left'}
        submenuLeft={item.key in submenus && side === 'right'}
        highlighted={menu.hover === item.key}
        onPress={() => {
          menu.select(item.key)
        }}
      />
    </MeasuredRow>
  )
  return (
    <>
      <GestureDetector gesture={pan}>
        <Pressable
          ref={trigger}
          accessibilityRole="button"
          accessibilityLabel={label}
          accessibilityState={{ expanded: menu.open, disabled }}
          disabled={disabled}
          style={[
            triggerStyle,
            menu.open && { borderColor: SCORING_MENU.accent }
          ]}
          onPress={() => {
            if (disabled || dragged.current) return
            locate()
            menu.toggle()
          }}
        >
          {children}
        </Pressable>
      </GestureDetector>
      {drawn && (
        <Modal
          visible={menu.open}
          transparent
          animationType="none"
          statusBarTranslucent
          navigationBarTranslucent
          supportedOrientations={MODAL_ORIENTATIONS}
          onRequestClose={handleClose}
          onDismiss={handleDismiss}
        >
          {menu.open && (
            <Pressable
              accessibilityLabel={dismissLabel}
              style={{ position: 'absolute', inset: 0 }}
              onPress={handleClose}
            />
          )}
          {menu.open && (
            <MeasuredPanel
              label={panelLabel}
              entering={entering}
              origin={side === 'left' ? 'left bottom' : 'right bottom'}
              onMeasured={rect => {
                menu.setPanel('parent', rect)
                measureRows()
              }}
              style={[
                panel,
                side === 'left' ? { left: edge } : { right: edge },
                {
                  bottom,
                  width: panelWidth,
                  maxHeight: window.height - bottom - top
                }
              ]}
            >
              <ScrollView bounces={false} onScrollEndDrag={measureRows}>
                {(menu.mode === 'drag' && side === 'right'
                  ? [...rows].reverse()
                  : rows
                ).map(row)}
              </ScrollView>
            </MeasuredPanel>
          )}
          {menu.open && open != null && (
            <MeasuredPanel
              key={menu.child}
              label={open.label}
              entering={entering}
              origin={side === 'left' ? 'left top' : 'right top'}
              onMeasured={rect => {
                menu.setPanel('child', rect)
                measureRows()
              }}
              onGone={() => {
                menu.setPanel('child', undefined)
              }}
              style={[
                panel,
                side === 'left'
                  ? {
                      left: Math.min(
                        edge + panelWidth + GAP,
                        window.width - panelWidth - GAP
                      )
                    }
                  : {
                      right: Math.min(
                        edge + panelWidth + GAP,
                        window.width - panelWidth - GAP
                      )
                    },
                { top: childTop, width: panelWidth }
              ]}
            >
              {open.header}
              {open.rows.map(row)}
            </MeasuredPanel>
          )}
        </Modal>
      )}
    </>
  )
}

/**
 * A panel of the menu, which measures itself where it is drawn: as it is laid
 * out, and once more when it has finished growing in, for a drag tests the
 * finger against where its rows stand at rest.
 */
function MeasuredPanel({
  label,
  style,
  entering,
  origin,
  onMeasured,
  onGone,
  children
}: {
  label: string
  style: React.ComponentProps<typeof View>['style']
  /** How it comes; it goes with the menu's modal, at once. */
  entering: React.ComponentProps<typeof Animated.View>['entering']
  /** Where it grows from: the corner nearest what opened it. */
  origin: string
  onMeasured: (rect: DropRect) => void
  onGone?: () => void
  children: React.ReactNode
}): React.ReactElement {
  const view = useRef<ViewRef>(null)
  const gone = useRef(onGone)
  gone.current = onGone
  const measured = useRef(onMeasured)
  measured.current = onMeasured
  useEffect(() => {
    const grown = setTimeout(() => {
      measure(view.current)
        .then(rect => {
          measured.current(rect)
        })
        .catch(() => undefined)
    }, MENU_IN_MS + 40)
    return () => {
      clearTimeout(grown)
      gone.current?.()
    }
  }, [])
  return (
    <Animated.View
      ref={view}
      accessibilityLabel={label}
      accessibilityRole="menu"
      entering={entering}
      style={[style, { transformOrigin: origin }]}
      onLayout={() => {
        measure(view.current)
          .then(onMeasured)
          .catch(() => undefined)
      }}
    >
      {children}
    </Animated.View>
  )
}

function MeasuredRow({
  id,
  views,
  onMeasured,
  onGone,
  children
}: {
  id: string
  views: Map<string, ViewRef>
  onMeasured: (rect: DropRect) => void
  onGone: () => void
  children: React.ReactNode
}): React.ReactElement {
  const view = useRef<ViewRef>(null)
  const gone = useRef(onGone)
  gone.current = onGone
  useEffect(() => {
    if (view.current != null) views.set(id, view.current)
    return () => {
      views.delete(id)
      gone.current()
    }
  }, [id, views])
  return (
    <View
      ref={view}
      collapsable={false}
      onLayout={() => {
        measure(view.current)
          .then(onMeasured)
          .catch(() => undefined)
      }}
    >
      {children}
    </View>
  )
}

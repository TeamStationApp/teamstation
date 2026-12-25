import React, { useEffect, useRef, useState } from 'react'
import {
  Pressable,
  ScrollView,
  useWindowDimensions,
  View,
  type ViewStyle
} from 'react-native'
import { GestureDetector, usePanGesture } from 'react-native-gesture-handler'

import { useKept } from '../components/Expanding'
import { Modal } from '../components/Modal'
import { EXIT_MS, usePresence } from '../components/stateMotion'
import { useInsets } from '../platform/safeArea'
import { DRAG_OPEN_PX, type DropMenu, type DropRect } from './dropMenu'
import { FieldMotion, FROM_NOTHING } from './FieldMotion'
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
const BORDER = 1
const panel: ViewStyle = {
  flexShrink: 1,
  backgroundColor: SCORING_MENU.background,
  borderColor: SCORING_MENU.border,
  borderWidth: BORDER,
  borderRadius: 12,
  overflow: 'hidden',
  shadowColor: '#000000',
  shadowOpacity: 0.4,
  shadowRadius: 12,
  shadowOffset: { width: 0, height: 12 },
  elevation: 8
}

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
 * move against where the rows will rest. The frame that places a panel is
 * measured on the screen and never scales; the panel grows inside it, out of
 * the trigger or the submenu's row, and a row's place is its layout in that
 * frame, less the scroll. The modal stays up while the panels go back.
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
  const trigger = useRef<ViewRef>(null)
  const [anchor, setAnchor] = useState<DropRect>()
  const dragged = useRef(false)
  /** Where each panel's frame is on the screen, and each row laid out in it. */
  const frames = useRef<Partial<Record<PanelName, DropRect>>>({})
  const rowsAt = useRef(
    new Map<string, { panel: PanelName; y: number; height: number }>()
  )
  const scrolled = useRef(0)
  const drawn = usePresence(menu.open, EXIT_MS)
  const locate = (): void => {
    measure(trigger.current)
      .then(setAnchor)
      .catch(() => undefined)
  }
  const handleClose = (): void => {
    menu.close()
  }
  const placeRows = (): void => {
    for (const [key, row] of rowsAt.current) {
      const frame = frames.current[row.panel]
      if (frame == null) {
        menu.setRow(key, undefined)
        continue
      }
      const top = frame.y + BORDER + row.y
      menu.setRow(key, {
        x: frame.x,
        y: row.panel === 'parent' ? top - scrolled.current : top,
        width: frame.width,
        height: row.height
      })
    }
  }
  const handlePanel = (name: PanelName, rect: DropRect | undefined): void => {
    frames.current[name] = rect
    menu.setPanel(name, rect)
    placeRows()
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
  const row = (item: DropRow, name: PanelName): React.ReactElement => (
    <PlacedRow
      key={item.key}
      onPlaced={(y, height) => {
        rowsAt.current.set(item.key, { panel: name, y, height })
        placeRows()
      }}
      onGone={() => {
        rowsAt.current.delete(item.key)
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
    </PlacedRow>
  )
  const submenusDrawn = useKept(
    menu.open && open != null && menu.child != null ? [menu.child] : [],
    key => key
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
          visible
          transparent
          animationType="none"
          statusBarTranslucent
          navigationBarTranslucent
          supportedOrientations={MODAL_ORIENTATIONS}
          onRequestClose={handleClose}
        >
          <Pressable
            accessibilityLabel={dismissLabel}
            disabled={!menu.open}
            style={{ position: 'absolute', inset: 0 }}
            onPress={handleClose}
          />
          <MeasuredPanel
            open={menu.open}
            label={panelLabel}
            origin={side === 'left' ? '0% 100%' : '100% 100%'}
            onMeasured={rect => {
              handlePanel('parent', rect)
            }}
            style={[
              side === 'left' ? { left: edge } : { right: edge },
              {
                bottom,
                width: panelWidth,
                maxHeight: window.height - bottom - top
              }
            ]}
          >
            <ScrollView
              bounces={false}
              scrollEventThrottle={16}
              onScroll={event => {
                scrolled.current = event.nativeEvent.contentOffset.y
                placeRows()
              }}
            >
              {(menu.mode === 'drag' && side === 'right'
                ? [...rows].reverse()
                : rows
              ).map(item => row(item, 'parent'))}
            </ScrollView>
          </MeasuredPanel>
          {submenusDrawn.map(({ key, open: up }) => (
            <MeasuredPanel
              key={key}
              open={up}
              label={submenus[key]?.label ?? ''}
              origin={side === 'left' ? '0% 0%' : '100% 0%'}
              onMeasured={rect => {
                handlePanel('child', rect)
              }}
              style={[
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
              {submenus[key]?.header}
              {submenus[key]?.rows.map(item => row(item, 'child'))}
            </MeasuredPanel>
          ))}
        </Modal>
      )}
    </>
  )
}

type PanelName = 'parent' | 'child'

/**
 * A panel's frame, at rest from its first frame, and the panel that grows
 * inside it. Leaving, it takes no press and none of its rows is found.
 */
function MeasuredPanel({
  open,
  label,
  origin,
  style,
  onMeasured,
  children
}: {
  open: boolean
  label: string
  origin: string
  style: React.ComponentProps<typeof View>['style']
  onMeasured: (rect: DropRect | undefined) => void
  children: React.ReactNode
}): React.ReactElement | null {
  const present = usePresence(open, EXIT_MS)
  const view = useRef<ViewRef>(null)
  const placed = useRef(style)
  if (open) placed.current = style
  const measured = useRef(onMeasured)
  measured.current = onMeasured
  const latest = useRef(open)
  latest.current = open
  const locate = (): void => {
    measure(view.current)
      .then(rect => {
        if (latest.current) measured.current(rect)
      })
      .catch(() => undefined)
  }
  const locateNow = useRef(locate)
  locateNow.current = locate
  useEffect(() => {
    if (!open) return
    // Opened again while it left, it has no new layout to tell of.
    locateNow.current()
    return () => {
      measured.current(undefined)
    }
  }, [open])
  if (!present) return null
  return (
    <View
      ref={view}
      // A view that draws nothing itself is otherwise dropped from the phone's
      // tree, and the menu's name with it.
      collapsable={false}
      accessibilityLabel={label}
      accessibilityRole="menu"
      aria-hidden={open ? undefined : true}
      accessibilityElementsHidden={!open}
      importantForAccessibility={open ? 'auto' : 'no-hide-descendants'}
      pointerEvents={open ? 'auto' : 'none'}
      style={[{ position: 'absolute' }, placed.current]}
      onLayout={locate}
    >
      <FieldMotion
        open={open}
        from={FROM_NOTHING}
        origin={origin}
        pointerEvents="auto"
        style={panel}
      >
        {children}
      </FieldMotion>
    </View>
  )
}

/** A row, which reports its place in its panel's layout. */
function PlacedRow({
  onPlaced,
  onGone,
  children
}: {
  onPlaced: (y: number, height: number) => void
  onGone: () => void
  children: React.ReactNode
}): React.ReactElement {
  const gone = useRef(onGone)
  gone.current = onGone
  useEffect(
    () => () => {
      gone.current()
    },
    []
  )
  return (
    <View
      collapsable={false}
      onLayout={event => {
        const { y, height } = event.nativeEvent.layout
        onPlaced(y, height)
      }}
    >
      {children}
    </View>
  )
}

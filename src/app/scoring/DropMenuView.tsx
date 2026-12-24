import React, { useCallback, useLayoutEffect, useRef, useState } from 'react'
import {
  type LayoutRectangle,
  PanResponder,
  type PanResponderInstance,
  Platform,
  Pressable,
  useWindowDimensions,
  View,
  type ViewStyle
} from 'react-native'
import { GestureDetector, usePanGesture } from 'react-native-gesture-handler'
import Animated, {
  type FrameInfo,
  scrollTo,
  useAnimatedRef,
  useAnimatedScrollHandler,
  useFrameCallback,
  useSharedValue
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

import { type GrowOrigin, GrowPresence } from '../components/GrowPresence'
import { Modal } from '../components/Modal'
import { useInsets } from '../platform/safeArea'
import {
  DRAG_OPEN_PX,
  type DropList,
  type DropMenu,
  type DropRect
} from './dropMenu'
import type { Point } from './menuAim'
import {
  type EdgeList,
  edgeScrolled,
  edgeSpeed,
  overflows,
  rowUnder
} from './menuEdgeScroll'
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
/**
 * How much taller than its rows' reckoned height a submenu may be, at the
 * usual text size, before it is moved up: it still ends above the button.
 */
const SPILL = 6
const HEADER_HEIGHT = 26
/** How far a finger on a row may drift and still be a tap, in points. */
const TAP_SLOP = 10
const PANEL_BORDER = 1
const panelLook: ViewStyle = {
  backgroundColor: SCORING_MENU.background,
  borderColor: SCORING_MENU.border,
  borderWidth: PANEL_BORDER,
  borderRadius: 12,
  overflow: 'hidden',
  shadowColor: '#000000',
  shadowOpacity: 0.4,
  shadowRadius: 12,
  shadowOffset: { width: 0, height: 12 },
  elevation: 8
}

/**
 * Takes a press from its row once the finger has moved too far to be a tap,
 * so letting go there chooses nothing. A list that scrolls does as much by
 * itself, but one already at its end starts no scroll on iOS, and the row
 * would keep the press.
 */
function rowSwipe(): PanResponderInstance {
  return PanResponder.create({
    onMoveShouldSetPanResponderCapture: (_event, { dx, dy }) =>
      Math.hypot(dx, dy) > TAP_SLOP,
    // The list may still scroll under the same finger.
    onShouldBlockNativeResponder: () => false
  })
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
 * move against where the rows settle on the screen. The panel grows from the
 * trigger and a submenu from its row, and each shrinks back there
 * (`GrowPresence`); the modal stays up until they have.
 *
 * At a large text size a submenu's rows can be too tall for the place beside
 * its row: it then stands as much higher as it needs, and scrolls once there
 * is no room left. A finger held near either end of a panel that scrolls, the
 * menu's own or a submenu, scrolls it too.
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
  const locate = (): void => {
    measure(trigger.current)
      .then(setAnchor)
      .catch(() => undefined)
  }
  const handleClose = (): void => {
    menu.close()
  }
  // The modal outlasts the open menu until its panels have left. On iOS it is
  // then hidden, and unmounted once UIKit has dismissed it: until that, no
  // sheet the choice opens may be presented (`claims`).
  const ios = Platform.OS === 'ios'
  const [stage, setStage] = useState<'gone' | 'up' | 'dismissing'>('gone')
  if (menu.open && stage !== 'up') setStage('up')
  const opened = useRef(menu.open)
  opened.current = menu.open
  // What it lists while it leaves: its rows as they last were open. A choice
  // can end the play its rows came from.
  const listed = useRef({ rows, submenus })
  if (menu.open) listed.current = { rows, submenus }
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
  const topOf = (submenu: DropSubmenu, y: number | undefined): number => {
    const height =
      submenu.rows.length * (SCORING_MENU.rowHeight + 1) +
      (submenu.header == null ? 0 : HEADER_HEIGHT)
    return Math.max(top, Math.min(y ?? top, window.height - bottom - height))
  }
  const row = (item: DropRow): React.ReactElement => (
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
  )
  const triggerHalf = (anchor?.width ?? 0) / 2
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
      {stage !== 'gone' && (
        <Modal
          visible={stage === 'up'}
          claims={ios}
          transparent
          animationType="none"
          statusBarTranslucent
          navigationBarTranslucent
          supportedOrientations={MODAL_ORIENTATIONS}
          onDismiss={() => {
            if (!opened.current) setStage('gone')
          }}
          onRequestClose={handleClose}
        >
          <Pressable
            accessibilityLabel={dismissLabel}
            style={{ position: 'absolute', inset: 0 }}
            onPress={handleClose}
          />
          <DropPanel
            menu={menu}
            panel="parent"
            shown={menu.open}
            label={panelLabel}
            rows={
              menu.mode === 'drag' && side === 'right'
                ? [...listed.current.rows].reverse()
                : listed.current.rows
            }
            row={row}
            origin={[
              side === 'left' ? triggerHalf : panelWidth - triggerHalf,
              '100%'
            ]}
            style={[
              side === 'left' ? { left: edge } : { right: edge },
              {
                bottom,
                width: panelWidth,
                maxHeight: window.height - bottom - top
              }
            ]}
            onGone={() => {
              setStage(ios ? 'dismissing' : 'gone')
            }}
          />
          {Object.entries(listed.current.submenus).map(([key, submenu]) => {
            // Where its row is now, for it to grow from and shrink back to.
            const y = menu.rowRect(key)?.y
            // Where it stands if its rows are as tall as they are reckoned.
            // It stays there: the finger may be on it while its row scrolls.
            const childTop = topOf(submenu, menu.tops[key] ?? y)
            const childBottom = bottom - SPILL
            const most = window.height - childBottom - top
            // It grows from its row, or from the end of its own space the row
            // has scrolled past. From further off it would fly in over the
            // status bar, and iOS would leave its list's top blurred.
            const from = Math.max(
              0,
              Math.min(most, (y ?? childTop) - top + SCORING_MENU.rowHeight / 2)
            )
            const inset = Math.min(
              edge + panelWidth + GAP,
              window.width - panelWidth - GAP
            )
            return (
              <DropPanel
                key={key}
                menu={menu}
                panel="child"
                shown={menu.open && menu.child === key}
                label={submenu.label}
                rows={submenu.rows}
                row={row}
                header={submenu.header}
                room={{ above: childTop - top, most }}
                origin={[side === 'left' ? 0 : '100%', from]}
                style={[
                  side === 'left' ? { left: inset } : { right: inset },
                  { top, bottom: childBottom, width: panelWidth }
                ]}
              />
            )
          })}
        </Modal>
      )}
    </>
  )
}

/**
 * One panel of rows. The hit test uses the places its rows settle at, from the
 * first frame it is measured: the panel's own frame, which does not scale,
 * and each row's layout in it. Once it is on its way out, none of its rows is
 * under a finger.
 *
 * With `room`, `style` is the whole space the panel may stand in, and the
 * panel is at most `most` tall, `above` down from the top of it. Rows taller
 * than reckoned take from the space above them, so the panel is laid out at
 * its real height in its first frame, and grows from a point that does not
 * depend on it.
 *
 * A finger a drag holds near an end of a panel that scrolls moves it from the
 * UI thread, by the time each frame took. The hit test hears of it only when
 * another row comes under the finger, and reads how far the list has scrolled
 * when a point is tested, so the row lit and the row chosen are the one drawn
 * there.
 *
 * A row is chosen by a tap alone: a finger that swipes from it, whether or not
 * the list has any way left to scroll, chooses nothing (`rowSwipe`).
 */
function DropPanel({
  menu,
  panel,
  shown,
  label,
  rows,
  row,
  header,
  room,
  origin,
  style,
  onGone
}: {
  menu: DropMenu
  panel: 'parent' | 'child'
  shown: boolean
  label: string
  rows: DropRow[]
  row: (item: DropRow) => React.ReactElement
  header?: React.ReactNode
  room?: { above: number; most: number }
  origin: GrowOrigin
  style: ViewStyle[]
  onGone?: () => void
}): React.ReactElement {
  const view = useRef<ViewRef>(null)
  const [swipe] = useState(rowSwipe)
  const frame = useRef<DropRect | undefined>(undefined)
  /** Where the panel is in the room it has, if that is not all of it. */
  const inRoom = useRef<LayoutRectangle | undefined>(undefined)
  const layouts = useRef(new Map<string, LayoutRectangle>())
  const scroller = useAnimatedRef<Animated.ScrollView>()
  /** How far it had scrolled when its rows were last placed. */
  const scrolled = useRef(0)
  /** How far it has scrolled: the UI thread's own count. */
  const offset = useSharedValue(0)
  /** The list a held finger can scroll, and where its rows start. */
  const area = useSharedValue<(EdgeList & { tops: number[] }) | null>(null)
  const finger = useSharedValue<Point | null>(null)
  /** The row last brought under the finger, or -1 once it has moved. */
  const under = useSharedValue(-1)
  const driving = useSharedValue(false)
  /** Whether a finger held near an end of it would scroll it. */
  const scrolls = useRef(false)
  const heldAt = useRef<Point | undefined>(undefined)
  const held = shown && menu.mode === 'drag'
  const latest = useRef({ menu, rows, shown, held })
  latest.current = { menu, rows, shown, held }
  const headerHeight = header == null ? 0 : HEADER_HEIGHT
  /** The panel's place on the screen, once both parts of it are known. */
  const placeNow = (): DropRect | undefined => {
    const at = frame.current
    if (at == null || room == null) return at
    const place = inRoom.current
    return place == null
      ? undefined
      : { ...place, x: at.x + place.x, y: at.y + place.y }
  }
  /** The part of the panel its rows show in: inside its border, under its header. */
  const listOf = (at: DropRect): DropRect => ({
    x: at.x + PANEL_BORDER,
    y: at.y + PANEL_BORDER + headerHeight,
    width: at.width - 2 * PANEL_BORDER,
    height: at.height - 2 * PANEL_BORDER - headerHeight
  })
  /** Hands the hit test its rows: laid out in the list's content, which scrolls. */
  const placeRows = (list: DropRect): void => {
    const { menu, rows } = latest.current
    for (const { key } of rows) {
      const rect = layouts.current.get(key)
      if (rect == null) continue
      menu.setRow(
        key,
        {
          x: list.x + rect.x,
          y: list.y + rect.y - scrolled.current,
          width: rect.width,
          height: rect.height
        },
        list
      )
    }
  }
  const hold = (point: Point | undefined): void => {
    if (!scrolls.current) return
    if (heldAt.current?.x === point?.x && heldAt.current?.y === point?.y) return
    heldAt.current = point
    finger.value = point ?? null
    under.value = -1
  }
  const settle = (): void => {
    const at = placeNow()
    // A drag's every move asks, and most lists fit.
    if ((latest.current.held && !scrolls.current) || at == null) return
    const now = offset.value
    if (now === scrolled.current) return
    scrolled.current = now
    placeRows(listOf(at))
  }
  const underDrag = useRef<DropList>({ settle, hold })
  underDrag.current.settle = settle
  underDrag.current.hold = hold
  const relight = useCallback((): void => {
    const { menu } = latest.current
    const point = menu.finger()
    // The finger is still, but another row is under it now.
    if (point != null) menu.move(point.x, point.y)
  }, [])
  const drive = useCallback(
    (frame: FrameInfo): void => {
      'worklet'
      const list = area.value
      const point = finger.value
      const speed =
        list == null || point == null ? 0 : edgeSpeed(list, point.x, point.y)
      driving.value = speed !== 0
      if (list == null || point == null || speed === 0) return
      const from = offset.value
      const elapsed = frame.timeSincePreviousFrame ?? 0
      const to = edgeScrolled(list, from, speed, elapsed)
      if (to === from) return
      offset.value = to
      scrollTo(scroller, 0, to, false)
      const row = rowUnder(list.tops, point.y - list.y + to)
      if (row === under.value) return
      under.value = row
      scheduleOnRN(relight)
    },
    [area, driving, finger, offset, relight, scroller, under]
  )
  const frames = useFrameCallback(drive, false)
  const publish = (): void => {
    const { menu, rows, shown, held } = latest.current
    const at = placeNow()
    if (!shown || at == null) return
    const list = listOf(at)
    placeRows(list)
    const placed = rows.flatMap(({ key }) => layouts.current.get(key) ?? [])
    const edges = {
      ...list,
      content: Math.max(0, ...placed.map(rect => rect.y + rect.height)),
      tops: placed.map(rect => rect.y)
    }
    scrolls.current = held && overflows(edges)
    area.value = scrolls.current ? edges : null
    frames.setActive(scrolls.current)
    // Last: it is told of a finger already on it.
    menu.setPanel(panel, at, underDrag.current)
  }
  const publishNow = useRef(publish)
  publishNow.current = publish
  useLayoutEffect(() => {
    if (!shown) return
    publishNow.current()
    const placed = layouts.current
    return () => {
      const { menu } = latest.current
      menu.setPanel(panel, undefined)
      for (const key of placed.keys()) menu.setRow(key, undefined)
      scrolls.current = false
      heldAt.current = undefined
      area.value = null
      finger.value = null
      driving.value = false
      frames.setActive(false)
    }
  }, [shown, panel, area, finger, driving, frames])
  const swiped = useCallback((to: number): void => {
    scrolled.current = to
    publishNow.current()
  }, [])
  // Its rows' places are wanted once a swipe has ended, not on its every
  // frame: until then they are read when they are used (`settle`).
  const onScroll = useAnimatedScrollHandler({
    onScroll: event => {
      // A held finger's own steps come back late: they are counted already.
      if (!driving.value) offset.value = event.contentOffset.y
    },
    onEndDrag: event => {
      if (!driving.value) scheduleOnRN(swiped, event.contentOffset.y)
    },
    onMomentumEnd: event => {
      if (!driving.value) scheduleOnRN(swiped, event.contentOffset.y)
    }
  })
  const listed = rows.map(item => (
    <View
      key={item.key}
      {...swipe.panHandlers}
      collapsable={false}
      onLayout={event => {
        layouts.current.set(item.key, event.nativeEvent.layout)
        publish()
      }}
    >
      {row(item)}
    </View>
  ))
  const list = (
    <>
      {header}
      <Animated.ScrollView
        ref={scroller}
        bounces={false}
        scrollEventThrottle={16}
        onScroll={onScroll}
      >
        {listed}
      </Animated.ScrollView>
    </>
  )
  const named = {
    accessibilityLabel: label,
    accessibilityRole: 'menu'
  } as const
  return (
    <GrowPresence
      shown={shown}
      origin={origin}
      onGone={() => {
        // Drawn again, it opens at its top.
        scrolled.current = 0
        offset.value = 0
        onGone?.()
      }}
      viewRef={view}
      {...(room == null ? named : {})}
      style={[{ position: 'absolute' }, ...style]}
      contentStyle={
        room == null ? panelLook : { flexGrow: 1, pointerEvents: 'box-none' }
      }
      onLayout={() => {
        measure(view.current)
          .then(rect => {
            frame.current = rect
            publish()
          })
          .catch(() => undefined)
      }}
    >
      {room == null ? (
        list
      ) : (
        <>
          <View
            style={{
              flexBasis: room.above,
              flexShrink: 1,
              pointerEvents: 'none'
            }}
          />
          <View
            {...named}
            collapsable={false}
            style={[panelLook, { flexShrink: 0, maxHeight: room.most }]}
            onLayout={event => {
              inRoom.current = event.nativeEvent.layout
              publish()
            }}
          >
            {list}
          </View>
        </>
      )}
    </GrowPresence>
  )
}

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import {
  type HostInstance,
  Platform,
  Pressable,
  type StyleProp,
  StyleSheet,
  Text,
  type TextStyle,
  View,
  type ViewStyle
} from 'react-native'
import Animated, {
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'

import type { TagTarget } from '../../common/eventTags'
import type { GameState } from '../../common/scoring/state'
import { ButtonIcon } from '../components/ButtonIcon'
import { DisabledFade } from '../components/DisabledFade'
import { FadeLayers } from '../components/FadeLayers'
import { GlassView } from '../components/GlassView'
import { PillButton } from '../components/PillTabs'
import { EASE_OUT } from '../components/presenceMotion'
import { EXIT_MS, useLastDefined, usePresence } from '../components/stateMotion'
import { useSwappedOut } from '../components/Swapped'
import { useMotionPreference } from '../components/useMotionPreference'
import { lstrings, sprintf } from '../locales/strings'
import { controlDim } from '../scoring/controlDim'
import { FIELD_SCALE, FieldMotion } from '../scoring/FieldMotion'
import {
  InstructionToast,
  type ScoreboardBounds,
  type SetupToast
} from '../scoring/InstructionToast'
import type { RemoteScoringUpdatesProps } from '../scoring/RemoteScoringUpdates'
import { pitchLabels } from '../scoring/ruleLabels'
import {
  CONTROL_COLORS,
  CONTROL_DECK_HEIGHT,
  CONTROL_GAP,
  CONTROL_HEIGHT,
  ControlBackdrop,
  ControlFace,
  controlFrame,
  ControlIcon,
  DICTATION_LOG_HEIGHT
} from '../scoring/ScoringControlAppearance'
import { DONE_WIDTH, scoringControlRow } from '../scoring/scoringControlStyle'
import {
  type HistoryBounds,
  HistoryPopup,
  type HistoryRow
} from '../scoring/ScoringHistory'
import { ScoringSidePanel } from '../scoring/ScoringSidePanel'
import { SwitchHitterHint } from '../scoring/SwitchHitterHint'
import { WordTicker } from '../scoring/UndoTicker'
import { useLeavingModal } from '../scoring/useHeldSheet'
import { useHoldSelection } from '../scoring/useHoldSelection'
import { useMenuEscape } from '../scoring/useMenuEscape'
import { useTheme } from '../theme/ThemeContext'
import { SCORING_BOTTOM_EXTENSION, SCORING_CAMERA } from './cameraModel'
import type { ScreenRect } from './catcherBounds'
import { FieldCanvas } from './FieldCanvas'
import { createRelay, type Relay, useRelay } from './fieldPropsRelay'
import {
  bandedSafe,
  compactToastBounds,
  type MenuButtonEdges,
  menuButtonEdges,
  toastTopBelow,
  topLift,
  WEB_MENU_BUTTON
} from './fieldSafeArea'
import type { BaseProjection, FieldCanvasProps } from './fieldTypes'
import type { ScoringFrame } from './scoringFrame'
import { useFieldInsets, useFieldSurface } from './useFieldSurface'
import { VolumeButton } from './VolumeButton'

export { SCORING_CAMERA, SCORING_BOTTOM_EXTENSION } from './cameraModel'

export const PITCH_CONTROLS = [
  { kind: 'ball', label: 'Ball' },
  { kind: 'called', label: 'Called Strike' },
  { kind: 'swing', label: 'Swing and Miss' },
  { kind: 'foul', label: 'Foul Ball' },
  { kind: 'play', label: 'Ball in Play' }
] as const
export interface BaseballScreenProps {
  boxState?: GameState
  frame?: ScoringFrame
  onRootSize?: (size: { width: number; height: number }) => void
  remoteUpdates?: Pick<
    RemoteScoringUpdatesProps,
    'game' | 'userId' | 'obscured'
  >
  suspended?: boolean
  setupToast?: SetupToast
  /**
   * The game's limit chips, drawn under the board while no instruction
   * toast lies over it.
   */
  ruleChips?: React.ReactNode
  field: FieldCanvasProps
  onMenu: () => void
  /**
   * Where ☰ ends up, measured: on a phone it sits at the safe inset rather
   * than the web's 8, and whatever opens beside it must clear it.
   */
  onMenuButton?: (edges: MenuButtonEdges) => void
  onUndo: () => void
  onPitch: (kind: (typeof PITCH_CONTROLS)[number]['kind']) => void
  historyRows?: HistoryRow[]
  /** Undo wording only when its action produced the newest tag target. */
  tagHistoryDetail?: { primary: string; secondary?: string }
  onHistoryOpen?: () => void
  onHistoryClose?: () => void
  onTagSelect?: (target: TagTarget) => void
  historyLabel?: string
  /** The last play in two lines, shown in place of the label and the hint. */
  historyDetail?: { primary: string; secondary?: string }
  canPitch: boolean
  enabledPitchKinds?: ReadonlyArray<(typeof PITCH_CONTROLS)[number]['kind']>
  remainingMs?: number
  instruction?: string
  instructionStatus?: string
  instructionDetail?: string
  finishLabel?: string
  canFinish?: boolean
  onFinish?: () => void
  onCameraGesture?: (active: boolean) => void
  summary: string
  accessibilitySummary?: string
  children?: React.ReactNode
  ballInPlayControl?: React.ReactNode
  moreControl?: React.ReactNode
  /**
   * Something in the controls must draw above the compact toast and the
   * switch-hitter hint: an open outcome menu or an open More menu.
   */
  controlsAbove?: boolean
  /**
   * The batter's walk-up note, in a row of its own directly above the row
   * More starts. Only a phone passes one.
   */
  walkUpControl?: React.ReactNode
  /** Sits directly above the column that holds Bunt and Swing. */
  dictationControl?: React.ReactNode
  /** The dictation control is off the screen for now; its place is kept. */
  dictationAway?: boolean
  /**
   * Sits in the top-left corner, ending left of the menu button; with the
   * speaker, between it and the menu button.
   */
  dictationLog?: React.ReactNode
  /**
   * The speaker at the top-left corner, opposite ☰: the game's sounds, on
   * or off. Walk-up songs are not its to stop.
   */
  sound?: { on: boolean; onToggle: () => void }
  onDismissHint?: () => void
}

/** Raise the field into the top inset and extend its canvas to the screen's foot. */
export function fieldHolderStyle(offset: number): ViewStyle {
  return offset === 0
    ? { flex: 1 }
    : {
        flex: 1,
        transform: [{ translateY: offset }],
        marginBottom: Math.min(0, offset)
      }
}

/** Translate canvas-local points into the root coordinates that the controls use. */
function rootField(field: FieldCanvasProps, offset: number): FieldCanvasProps {
  if (offset === 0) return field
  const toRoot = <T extends { y: number }>(point: T): T => ({
    ...point,
    y: point.y + offset
  })
  const { onBaseProjection, onRunnerDrag, onRunnerHold } = field
  return {
    ...field,
    ...(onBaseProjection == null
      ? {}
      : {
          onBaseProjection: projection => {
            onBaseProjection({
              ...projection,
              bases: projection.bases.map(toRoot),
              ...(projection.heads == null
                ? {}
                : { heads: projection.heads.map(toRoot) }),
              ...(projection.feet == null
                ? {}
                : { feet: projection.feet.map(toRoot) })
            })
          }
        }),
    ...(onRunnerDrag == null
      ? {}
      : {
          onRunnerDrag: view => {
            onRunnerDrag(
              view == null
                ? null
                : { ...view, safe: toRoot(view.safe), out: toRoot(view.out) }
            )
          }
        }),
    ...(onRunnerHold == null
      ? {}
      : {
          onRunnerHold: (id, anchor) => {
            onRunnerHold(id, toRoot(anchor))
          }
        })
  }
}

function rootBounds(
  canvas: ScoreboardBounds,
  offset: number
): ScoreboardBounds {
  return offset === 0 ? canvas : { ...canvas, y: canvas.y + offset }
}

/** Reproject the last canvas reports when a rotation changes the inset. */
function useFieldReports(
  field: FieldCanvasProps,
  offset: number
): {
  field: FieldCanvasProps
  bounds: ScoreboardBounds | undefined
} {
  const [bounds, setBounds] = useState<ScoreboardBounds>()
  const canvasBoard = useRef<ScoreboardBounds>(undefined)
  const canvasBases = useRef<BaseProjection>(undefined)
  const onScoreboardBounds = useCallback(
    (canvas: ScoreboardBounds) => {
      canvasBoard.current = canvas
      setBounds(rootBounds(canvas, offset))
    },
    [offset]
  )
  const translated = useMemo(() => rootField(field, offset), [field, offset])
  const report = translated.onBaseProjection
  const latest = useRef(report)
  latest.current = report
  useEffect(() => {
    if (canvasBoard.current != null)
      setBounds(rootBounds(canvasBoard.current, offset))
    if (canvasBases.current != null) latest.current?.(canvasBases.current)
  }, [offset])
  const reported = useMemo(
    (): FieldCanvasProps => ({
      ...translated,
      onScoreboardBounds,
      ...(report == null
        ? {}
        : {
            onBaseProjection: projection => {
              canvasBases.current = projection
              report(projection)
            }
          })
    }),
    [translated, report, onScoreboardBounds]
  )
  return {
    field: reported,
    bounds
  }
}

/** What the screen on top of a kept field draws it with. */
interface KeptFieldDraw {
  field: FieldCanvasProps
  /** The canvas's vertical offset in the screen. */
  offset: number
  fieldWidth?: number
  suspended: boolean
  /** Counts the screens that have taken the field, the first 1. */
  taken: number
}
const KeptFieldContext = createContext<Relay<KeptFieldDraw | undefined> | null>(
  null
)

/**
 * Keeps one field — its canvas, the scene and the scoreboard the scene draws
 * — under whichever `BaseballScreen` inside it is on screen now. A screen
 * that replaces another (the scoring panel of a game opened again, after a
 * swap of home and away) draws its players and scoreboard on the same field
 * in the next frame: on a phone a new GL canvas takes most of two seconds to
 * draw anything, and the field would be blank until it had. The field takes
 * the props of the screen drawn last and keeps them while none is drawn.
 */
export function FieldKeeper(props: {
  rootRef?: React.Ref<HostInstance>
  rootStyle?: ViewStyle
  children: React.ReactNode
}): React.ReactElement {
  const [relay] = useState(() =>
    createRelay<KeptFieldDraw | undefined>(undefined)
  )
  const theme = useTheme()
  return (
    <KeptFieldContext.Provider value={relay}>
      <View
        ref={props.rootRef}
        testID="scoring-viewport"
        style={[
          { backgroundColor: theme.backgroundColor },
          props.rootStyle ?? { flex: 1 }
        ]}
      >
        <KeptField relay={relay} />
        <View pointerEvents="box-none" style={StyleSheet.absoluteFill}>
          {props.children}
        </View>
      </View>
    </KeptFieldContext.Provider>
  )
}

function KeptField(props: {
  relay: Relay<KeptFieldDraw | undefined>
}): React.ReactElement {
  const draw = useRelay(props.relay)
  const latest = useRef(draw)
  latest.current = draw
  /**
   * What the scene last said of its bases, board and catcher. It says each
   * only when it moves, so a screen that takes the field is told it here.
   */
  const heard = useRef<{
    bases?: BaseProjection
    board?: ScoreboardBounds
    catcher?: ScreenRect
  }>({})
  const [reports] = useState(() => ({
    handleBaseProjection: (bases: BaseProjection) => {
      heard.current.bases = bases
      latest.current?.field.onBaseProjection?.(bases)
    },
    handleScoreboardBounds: (board: ScoreboardBounds) => {
      heard.current.board = board
      latest.current?.field.onScoreboardBounds?.(board)
    },
    handleCatcherBounds: (catcher: ScreenRect) => {
      heard.current.catcher = catcher
      latest.current?.field.onCatcherBounds?.(catcher)
    }
  }))
  const taken = draw?.taken
  useLayoutEffect(() => {
    const field = latest.current?.field
    if (taken == null || taken < 2 || field == null) return
    const { bases, board, catcher } = heard.current
    if (bases != null) field.onBaseProjection?.(bases)
    if (board != null) field.onScoreboardBounds?.(board)
    if (catcher != null) field.onCatcherBounds?.(catcher)
  }, [taken])
  const field = draw?.field
  return (
    <View
      testID="scoring-field-holder"
      style={[fieldHolderStyle(draw?.offset ?? 0), { width: draw?.fieldWidth }]}
    >
      {field != null && draw?.suspended === false && (
        <FieldCanvas
          {...field}
          {...SCORING_CAMERA}
          basicTouchShadows
          bottomExtension={SCORING_BOTTOM_EXTENSION}
          onBaseProjection={
            field.onBaseProjection == null
              ? undefined
              : reports.handleBaseProjection
          }
          onScoreboardBounds={reports.handleScoreboardBounds}
          onCatcherBounds={
            field.onCatcherBounds == null
              ? undefined
              : reports.handleCatcherBounds
          }
        />
      )}
    </View>
  )
}

/**
 * Hands the field this screen draws to the `FieldKeeper` around it whenever it
 * is another; none when there is no keeper, and the screen draws its own. A
 * render of the screen's own (its controls or its history come or go) hands on
 * the same field, and the scene is not drawn again.
 */
function useKeptField(
  field: FieldCanvasProps,
  offset: number,
  suspended: boolean,
  fieldWidth?: number
): boolean {
  const relay = useContext(KeptFieldContext)
  const taken = useRef(0)
  useLayoutEffect(() => {
    if (relay == null) return
    // This screen takes the field: the keeper tells it where the bases, the
    // board and the catcher are, as a field of its own tells it as it starts.
    if (taken.current === 0) taken.current = (relay.get()?.taken ?? 0) + 1
    relay.set({ field, offset, fieldWidth, suspended, taken: taken.current })
  }, [relay, field, offset, fieldWidth, suspended])
  return relay != null
}

/**
 * The controls' lift while a menu is open in them: above the compact toast
 * and the switch-hitter hint on the web, and never on a phone, where a
 * changed zIndex moves the native view under the finger and cancels a drag
 * from More or Ball in Play as it opens their menu.
 */
export function controlsAboveStyle(
  above: boolean,
  os: string
): { zIndex: number } | undefined {
  return above && os === 'web' ? { zIndex: 2 } : undefined
}

const FADE_OUT_MS = 120
/**
 * When words that leave are dropped: well past their fade, so that none is
 * cut short, and by a timer, so that none stays when no frame is drawn.
 */
const GONE_MS = 300

/**
 * How strongly a view is drawn: 1 while `shown`, else `rest`, easing between
 * them from wherever it is. Nothing travels, so it is the same with Reduce
 * Motion on. A view that `arrives` is first drawn at `rest`.
 */
function useStrength(
  shown: boolean,
  rest: number,
  arrives = false
): ReturnType<typeof useAnimatedStyle<{ opacity: number }>> {
  const strength = shown ? 1 : rest
  const opacity = useSharedValue(arrives ? rest : strength)
  useEffect(() => {
    opacity.value = withTiming(strength, {
      duration: shown ? 160 : FADE_OUT_MS,
      easing: EASE_OUT,
      reduceMotion: ReduceMotion.Never
    })
  }, [opacity, shown, strength])
  return useAnimatedStyle(() => ({ opacity: opacity.value }))
}

/** Drawn for no one but the eye: no reader, test or touch finds it. */
const UNREAD = {
  'aria-hidden': true,
  accessibilityElementsHidden: true,
  importantForAccessibility: 'no-hide-descendants'
} as const

/**
 * One set of words on a line of the Undo strip, the same element from when
 * they come until they are gone. Leaving, they stay where they are, laid over
 * the line and unnamed, and take no room.
 */
function FadingWords({
  text,
  arrives,
  leaving,
  enabled,
  reduced,
  onGone,
  style,
  testID
}: {
  text: string
  /** Whether they took the place of others, rather than being drawn first. */
  arrives: boolean
  leaving: boolean
  enabled: boolean
  /** Whether Reduce Motion is on, as the line hears it. */
  reduced: boolean
  onGone: (text: string) => void
  style: StyleProp<TextStyle>
  testID: string
}): React.ReactElement {
  const strength = useStrength(!leaving, 0, arrives)
  useEffect(() => {
    if (!leaving) return
    const timer = setTimeout(() => {
      onGone(text)
    }, GONE_MS)
    return () => {
      clearTimeout(timer)
    }
  }, [leaving, onGone, text])
  return (
    <Animated.View
      {...(leaving ? UNREAD : undefined)}
      style={[
        leaving || text === '' ? StyleSheet.absoluteFill : undefined,
        strength
      ]}
    >
      <WordTicker
        enabled={enabled && !leaving}
        reduced={reduced}
        testID={leaving ? undefined : testID}
        style={style}
        text={text}
      />
    </Animated.View>
  )
}

/**
 * One line of the Undo strip, whose words cross-fade when they change. Words
 * that come back while they still leave turn round where they are.
 */
function StripLine({
  text,
  enabled,
  style,
  testID
}: {
  text: string
  enabled: boolean
  style: StyleProp<TextStyle>
  testID: string
}): React.ReactElement {
  /** Every set of words on screen: the line's own, and those still leaving. */
  const [drawn, setDrawn] = useState([{ text, arrives: false }])
  // Heard once for the line, not by each set of words.
  const reduced = useMotionPreference()
  if (!drawn.some(words => words.text === text))
    setDrawn([...drawn, { text, arrives: true }])
  const handleGone = useCallback((gone: string) => {
    setDrawn(all => all.filter(words => words.text !== gone))
  }, [])
  return (
    <View style={{ minWidth: 0 }}>
      {drawn.map(words => (
        <FadingWords
          key={words.text}
          {...words}
          leaving={words.text !== text}
          enabled={enabled}
          reduced={reduced}
          onGone={handleGone}
          style={style}
          testID={testID}
        />
      ))}
      {text === '' && (
        // An empty line is 0 px tall in a browser: a space keeps its height.
        <Text {...UNREAD} selectable={false} numberOfLines={1} style={style}>
          {'\u00a0'}
        </Text>
      )}
    </View>
  )
}

/**
 * Around a scoring button: on the phones it eases the button between dim and
 * lit, filling its place in the row. In a browser the button dims by itself
 * (`controlDim`), and this draws nothing of its own.
 */
function PhoneFade({
  disabled,
  children
}: {
  disabled: boolean
  children: React.ReactNode
}): React.ReactElement {
  if (Platform.OS === 'web') return <>{children}</>
  return (
    <DisabledFade disabled={disabled} style={{ flex: 1 }}>
      {children}
    </DisabledFade>
  )
}

/** A control of the row over the buttons, in the middle of its box's height. */
function RowControl({
  children
}: {
  children: React.ReactNode
}): React.ReactElement {
  const leaving = useSwappedOut()
  return (
    <View
      // Leaving, it takes no taps again under a box that takes none.
      pointerEvents={leaving ? 'none' : 'box-none'}
      style={{ flex: 1, justifyContent: 'center' }}
    >
      {children}
    </View>
  )
}

/** The Done over the buttons, which eases between dark and lit. */
function DonePill({
  finishLabel = lstrings.scoring_finish_at_bat,
  canFinish = false,
  onFinish
}: Pick<
  BaseballScreenProps,
  'finishLabel' | 'canFinish' | 'onFinish'
>): React.ReactElement {
  const leaving = useSwappedOut()
  return (
    <DisabledFade disabled={!canFinish}>
      <PillButton
        testID="scoring-done-pill"
        fitLabel
        dims={false}
        label={lstrings.common_done}
        accessibilityLabel={sprintf(
          lstrings.scoring_bottom_action,
          finishLabel
        )}
        disabled={!canFinish}
        leaving={leaving}
        onPress={onFinish}
      />
    </DisabledFade>
  )
}

/** Immersive scoring surface, with one fixed responsive camera. */
export function BaseballScreen(props: BaseballScreenProps): React.ReactElement {
  const [historyBounds, setHistoryBounds] = useState<HistoryBounds | null>(null)
  /** Where the popup opened, kept while it goes back into the button. */
  const historyDrawn = useLastDefined(historyBounds)
  const {
    drawn: historyShown,
    visible: historyVisible,
    onDismiss: handleHistoryGone
  } = useLeavingModal(historyBounds != null, EXIT_MS)
  const undoButton = useRef<React.ComponentRef<typeof View>>(null)
  const undoStrength = useStrength(props.historyLabel != null, 0.5)
  const {
    onPressIn: handleUndoPressIn,
    onPressOut: handleUndoPressOut,
    onLongPress: handleUndoLongPress
  } = useHoldSelection()
  const { onHistoryClose } = props
  const closeHistory = useCallback(() => {
    setHistoryBounds(null)
    onHistoryClose?.()
  }, [onHistoryClose])
  useMenuEscape(
    historyBounds != null && props.suspended !== true,
    closeHistory,
    `Undo ${props.historyLabel ?? ''}`
  )
  useEffect(() => {
    if (props.historyLabel == null) closeHistory()
  }, [props.historyLabel, closeHistory])
  const theme = useTheme()
  // The limit chips go while the instruction toast lies over the board;
  // `ChipsRow` keeps them drawn as they fade out.
  const chipsUp =
    props.instruction == null &&
    props.remainingMs == null &&
    props.onFinish == null
  // The pitch buttons' names under the game's rules (a two-strike foul's).
  const pitchFaces =
    props.boxState == null ? undefined : pitchLabels(props.boxState)
  const insets = useFieldInsets()
  const lift = topLift(insets.top, Platform.OS)
  const offset = -lift
  const asked = props.field
  const camera = props.frame?.camera
  const { field: translatedCanvas, bounds } = useFieldReports(
    useMemo(() => ({ ...asked, frame: camera }), [asked, camera]),
    offset
  )
  const kept = useKeptField(
    translatedCanvas,
    offset,
    props.suspended === true,
    props.frame?.fieldWidth
  )
  const surface = useFieldSurface(
    kept ? 'contained' : props.frame != null ? 'scoring' : 'field'
  )
  const [viewportHeight, setViewportHeight] = useState(0)
  const [viewportWidth, setViewportWidth] = useState(0)
  const [header, setHeader] = useState<ScoreboardBounds>()
  // The header row and the menu sit in the same layer, the field column's
  // width beside a side column, so ☰'s right edge is measured from that.
  const menuButton =
    header == null || viewportWidth === 0
      ? WEB_MENU_BUTTON
      : menuButtonEdges(header, props.frame?.fieldWidth ?? viewportWidth)
  const { onMenuButton } = props
  const { bottom: menuBottom, right: menuRight } = menuButton
  useEffect(() => {
    onMenuButton?.({ bottom: menuBottom, right: menuRight })
  }, [menuBottom, menuRight, onMenuButton])
  const compact = viewportHeight > 0 && viewportHeight < 480 && header != null
  const toastBounds = compact
    ? compactToastBounds(header, props.sound != null)
    : bounds
  const button = { ...controlFrame, flex: 1 } as const
  // The microphone comes in, unless the screen opens with it, and keeps its
  // place in the row until it has gone.
  const opened = useRef(false)
  useEffect(() => {
    opened.current = true
  }, [])
  const microphone = usePresence(props.dictationControl != null, EXIT_MS)
  const { frame } = props
  const row = scoringControlRow(frame?.fieldWidth ?? viewportWidth, insets)
  const showDone =
    (props.instruction != null || props.remainingMs != null) &&
    (props.onFinish != null || props.remainingMs != null)
  return (
    <View
      // Over a kept field, the field shows through, and takes the touches
      // nothing drawn over it takes.
      testID="baseball-screen"
      pointerEvents={kept ? 'box-none' : 'auto'}
      style={[
        surface.root,
        { backgroundColor: kept ? 'transparent' : theme.backgroundColor }
      ]}
      onLayout={event => {
        const { width, height } = event.nativeEvent.layout
        props.onRootSize?.({ width, height })
        setViewportHeight(event.nativeEvent.layout.height)
        setViewportWidth(event.nativeEvent.layout.width)
      }}
    >
      {historyDrawn != null && historyShown && (
        <HistoryPopup
          open={historyBounds != null}
          visible={historyVisible}
          onDismiss={handleHistoryGone}
          viewport={{ width: viewportWidth, height: viewportHeight }}
          bounds={historyDrawn}
          rows={(props.historyRows ?? []).slice(-6)}
          onClose={closeHistory}
          onSelect={target => {
            closeHistory()
            props.onTagSelect?.(target)
          }}
        />
      )}
      {!kept && (
        <View
          testID="scoring-field-holder"
          style={[fieldHolderStyle(offset), { width: frame?.fieldWidth }]}
        >
          {props.suspended !== true && (
            <FieldCanvas
              {...translatedCanvas}
              {...SCORING_CAMERA}
              basicTouchShadows
              bottomExtension={SCORING_BOTTOM_EXTENSION}
            />
          )}
        </View>
      )}
      <View
        pointerEvents="box-none"
        style={[
          { position: 'absolute', inset: 0, justifyContent: 'space-between' },
          frame == null
            ? undefined
            : {
                width: frame.fieldWidth,
                right: undefined,
                // A web menu's dismissing backdrop covers the box score too.
                zIndex: Platform.OS === 'web' && frame.side ? 1 : undefined
              },
          bandedSafe(surface.safe, offset)
        ]}
      >
        <View
          pointerEvents="box-none"
          style={{ flexDirection: 'row', justifyContent: 'flex-end' }}
          onLayout={event => {
            setHeader(event.nativeEvent.layout)
          }}
        >
          <Text
            accessibilityLiveRegion="polite"
            accessibilityLabel={props.accessibilitySummary ?? props.summary}
            style={{
              position: 'absolute',
              width: 1,
              height: 1,
              overflow: 'hidden',
              opacity: 0
            }}
          >
            {props.summary}
          </Text>
          {props.sound != null && (
            <View style={{ marginRight: 8 }}>
              <VolumeButton
                on={props.sound.on}
                onToggle={() => {
                  props.sound?.onToggle()
                }}
              />
            </View>
          )}
          {(props.dictationLog != null || props.sound != null) && (
            <View
              pointerEvents="box-none"
              style={{ flex: 1, minWidth: 0, height: 48, marginRight: 8 }}
            >
              <View
                pointerEvents="box-none"
                style={{ position: 'absolute', top: 0, left: 0, right: 0 }}
              >
                <FieldMotion open={props.dictationLog != null}>
                  {props.dictationLog}
                </FieldMotion>
              </View>
            </View>
          )}
          <GlassView
            radius={24}
            interactive
            // Real glass over the field: iOS's own, Android's backdrop blur,
            // and the web's backdrop-filter.
            androidBlur
            style={{
              width: 48,
              height: 48,
              borderRadius: 24,
              overflow: 'hidden'
            }}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Open scoring menu"
              onPress={props.onMenu}
              style={{
                width: 48,
                height: 48,
                alignItems: 'center',
                justifyContent: 'center'
              }}
            >
              <ButtonIcon name="menu">
                <Text
                  selectable={false}
                  style={{ color: theme.primaryTextColor, fontSize: 26 }}
                >
                  ☰
                </Text>
              </ButtonIcon>
            </Pressable>
          </GlassView>
        </View>
        <InstructionToast
          setup={props.setupToast}
          instruction={props.instruction}
          status={props.instructionStatus}
          detail={props.instructionDetail}
          finishLabel={props.finishLabel}
          remainingMs={props.remainingMs}
          canFinish={props.canFinish}
          onFinish={props.onFinish}
          bounds={toastBounds}
          compact={compact}
          minTop={toastTopBelow(menuButton)}
          below={props.dictationLog == null ? 0 : DICTATION_LOG_HEIGHT + 8}
        />
        <SwitchHitterHint
          shown={props.onDismissHint != null}
          bounds={bounds}
          onDismiss={() => {
            props.onDismissHint?.()
          }}
        />
        {props.ruleChips != null && frame?.side !== true && (
          <View
            pointerEvents="none"
            style={{
              position: 'absolute',
              top: bounds == null ? 75 : bounds.y + bounds.height + 4,
              left: bounds?.x ?? 12,
              right: bounds == null ? 12 : undefined,
              width: bounds?.width
            }}
          >
            {/* The chips fade out where they stand as the toast comes over
                the board, and back in as it goes: the row never changes its
                size or place. */}
            <ChipsRow up={chipsUp}>{props.ruleChips}</ChipsRow>
          </View>
        )}
        {props.children}
        <View
          pointerEvents="box-none"
          testID="scoring-controls"
          style={[
            frame == null
              ? undefined
              : {
                  position: 'absolute',
                  top: frame.deckTop,
                  left: row.left,
                  right: row.right
                },
            // A compact toast and the switch-hitter hint draw above the
            // controls (zIndex 1). On the web a menu opened in them stays in
            // their stacking context, so while one is open the controls, menu
            // and all, go above both. Nothing else lifts them: the whole deck
            // (the dictation mic, Done) would cover the toast's Finish and
            // the tiebreaker's Cancel. Only the web: a phone's menus draw in
            // a modal above everything, and a zIndex changed there reorders
            // the native views, which takes the view under the finger out
            // and puts it back, cancelling the press that is opening the
            // menu by a drag.
            controlsAboveStyle(props.controlsAbove === true, Platform.OS)
          ]}
        >
          {/*
            Always there, so that what comes and goes in it has a place to
            fade in. Over the field, it takes no taps of its own.
          */}
          <View
            pointerEvents="box-none"
            testID="walk-up-row"
            style={{
              position: 'absolute',
              left: 0,
              right: 0,
              bottom: CONTROL_DECK_HEIGHT + CONTROL_GAP,
              flexDirection: 'row',
              alignItems: 'center',
              height: CONTROL_HEIGHT
            }}
          >
            <FadeLayers
              layerKey={props.walkUpControl == null ? null : 'song'}
              style={{ width: row.buttonWidth, height: CONTROL_HEIGHT }}
            >
              <RowControl>{props.walkUpControl}</RowControl>
            </FadeLayers>
            <View pointerEvents="none" style={{ flex: 1 }} />
            <FadeLayers
              testID="scoring-done-box"
              layerKey={showDone ? 'done' : null}
              style={{
                width: DONE_WIDTH,
                height: CONTROL_HEIGHT,
                marginRight: microphone ? 6 : 0
              }}
            >
              <RowControl>
                <DonePill
                  finishLabel={props.finishLabel}
                  canFinish={props.canFinish}
                  onFinish={props.onFinish}
                />
              </RowControl>
            </FadeLayers>
            {microphone && (
              <View pointerEvents="box-none" style={{ width: row.buttonWidth }}>
                <FieldMotion
                  open={
                    props.dictationControl != null &&
                    props.dictationAway !== true
                  }
                  from={FIELD_SCALE}
                  appear={opened.current}
                >
                  {props.dictationControl}
                </FieldMotion>
              </View>
            )}
          </View>
          <View
            testID="scoring-deck"
            style={{
              flexDirection: 'row',
              gap: 6,
              height: CONTROL_DECK_HEIGHT
            }}
          >
            <View style={{ flex: 4, flexBasis: 18, gap: 8, minWidth: 0 }}>
              <View
                style={{ flexDirection: 'row', gap: 6, height: CONTROL_HEIGHT }}
              >
                {props.moreControl}
                <Animated.View
                  style={[{ flex: 3, flexBasis: 12 }, undoStrength]}
                >
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={
                      props.historyLabel == null
                        ? 'Nothing to undo'
                        : `Undo ${props.historyLabel}`
                    }
                    ref={undoButton}
                    testID="scoring-undo"
                    disabled={props.historyLabel == null}
                    delayLongPress={500}
                    onPressIn={handleUndoPressIn}
                    onPressOut={handleUndoPressOut}
                    onLongPress={
                      props.onHistoryOpen == null
                        ? undefined
                        : () => {
                            handleUndoLongPress?.()
                            props.onHistoryOpen?.()
                            undoButton.current?.measureInWindow(
                              (x, y, width, height) => {
                                setHistoryBounds({ x, y, width, height })
                              }
                            )
                          }
                    }
                    onPress={() => {
                      props.onUndo()
                    }}
                    style={{
                      ...button,
                      flexDirection: 'row',
                      borderColor: CONTROL_COLORS.undo.border,
                      backgroundColor: CONTROL_COLORS.undo.bottom,
                      paddingHorizontal: 8
                    }}
                  >
                    <ControlBackdrop kind="undo" />
                    <View
                      pointerEvents="none"
                      style={{
                        alignItems: 'center',
                        paddingRight: 8,
                        borderRightWidth: 1,
                        borderRightColor: '#ffffff1a',
                        gap: 2
                      }}
                    >
                      <View
                        style={{
                          width: 20,
                          height: 20,
                          borderRadius: 4,
                          backgroundColor: '#273a30',
                          borderWidth: 1,
                          borderColor: '#176448',
                          alignItems: 'center',
                          justifyContent: 'center'
                        }}
                      >
                        <ButtonIcon>
                          <ControlIcon kind="undo" size={14} />
                        </ButtonIcon>
                      </View>
                      <Text
                        selectable={false}
                        style={{
                          color: '#fbbf24',
                          fontFamily: theme.regularTextFont,
                          fontSize: 8,
                          fontWeight: '900',
                          letterSpacing: 1
                        }}
                      >
                        {lstrings.scoring_control_undo}
                      </Text>
                    </View>
                    <View
                      pointerEvents="none"
                      style={{ flex: 1, minWidth: 0, paddingLeft: 8, gap: 3 }}
                    >
                      <StripLine
                        enabled={
                          historyBounds == null &&
                          props.suspended !== true &&
                          props.historyLabel != null
                        }
                        testID="scoring-control-label"
                        style={{
                          color: '#ffffff',
                          fontFamily: theme.regularTextFont,
                          fontSize: 12,
                          fontWeight: '900'
                        }}
                        text={
                          props.historyLabel == null
                            ? lstrings.scoring_no_plays
                            : (props.historyDetail?.primary ??
                              props.historyLabel)
                        }
                      />
                      <StripLine
                        enabled={
                          historyBounds == null &&
                          props.suspended !== true &&
                          props.historyLabel != null
                        }
                        testID="scoring-undo-description"
                        style={{
                          color: '#cbd5e1',
                          fontFamily: theme.regularTextFont,
                          fontSize: 9
                        }}
                        text={
                          props.historyLabel == null
                            ? lstrings.scoring_history_hint
                            : props.historyDetail == null
                              ? lstrings.scoring_undo_hint
                              : (props.historyDetail.secondary ?? '')
                        }
                      />
                    </View>
                  </Pressable>
                </Animated.View>
              </View>
              <View
                style={{ flexDirection: 'row', gap: 6, height: CONTROL_HEIGHT }}
              >
                {PITCH_CONTROLS.filter(control => control.kind !== 'play').map(
                  ({ kind, label }) => {
                    const disabled =
                      !props.canPitch ||
                      (props.enabledPitchKinds != null &&
                        !props.enabledPitchKinds.includes(kind))
                    return (
                      <PhoneFade key={kind} disabled={disabled}>
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={label}
                          disabled={disabled}
                          onPress={() => {
                            props.onPitch(kind)
                          }}
                          style={{
                            ...button,
                            backgroundColor: CONTROL_COLORS[kind].bottom,
                            borderColor: CONTROL_COLORS[kind].border,
                            ...controlDim(disabled)
                          }}
                        >
                          <ControlBackdrop kind={kind} />
                          <ControlFace kind={kind} />
                        </Pressable>
                      </PhoneFade>
                    )
                  }
                )}
              </View>
            </View>
            <View style={{ flex: 1, minWidth: 0 }}>
              {props.ballInPlayControl ?? (
                <PhoneFade disabled={!props.canPitch}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Swing in Play"
                    disabled={!props.canPitch}
                    onPress={() => {
                      props.onPitch('play')
                    }}
                    style={{ ...button, ...controlDim(!props.canPitch) }}
                  >
                    <ControlBackdrop kind="contact" />
                    <ControlFace kind="contact" contact="swing" />
                  </Pressable>
                </PhoneFade>
              )}
            </View>
          </View>
        </View>
      </View>
      {frame != null && (
        <View
          testID="scoring-notice-strip"
          pointerEvents="none"
          collapsable={false}
          style={{
            position: 'absolute',
            top: frame.stripTop,
            left: 0,
            width: frame.fieldWidth,
            height: frame.stripHeight
          }}
        />
      )}
      {frame != null && (
        <ScoringSidePanel
          frame={frame}
          insets={insets}
          row={row}
          updates={props.remoteUpdates}
          state={props.boxState}
          ruleChips={props.ruleChips}
        />
      )}
    </View>
  )
}

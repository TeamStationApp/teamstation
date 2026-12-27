import React, {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore
} from 'react'
import {
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Platform,
  ScrollView,
  Text,
  View
} from 'react-native'

import type { TeamStationClient } from '../../common/api'
import { HttpError } from '../../common/errors'
import { isRecord } from '../../common/groupCreation'
import type { PracticePreview } from '../../common/practicePreviews'
import type {
  BuildLimit,
  BuildSession,
  PreviewRequest,
  SchedulePreview
} from '../../common/schedulePreviews'
import {
  type EngineDecision,
  EngineFailureError
} from '../../common/scheduler/wire'
import { developBuild } from '../platform/developBuild'
import {
  type BuildLog,
  type BuildLogAction,
  FULL_LOG,
  FULL_LOG_BREAK,
  type GamesReached,
  leaguesText,
  limitText,
  lineText,
  logClock,
  logReducer,
  type PracticeReached,
  reachedAt,
  runs,
  startLog,
  ticking
} from '../scheduling/buildLog'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { Button } from './Button'
import { CardSwap } from './CardSwap'
import { InPlaceFade } from './InPlaceFade'
import { Modal } from './Modal'
import { Reveal } from './Reveal'
import { useMotionPreference } from './useMotionPreference'

/** Where a build stands, as the modal shows it. */
export type ScheduleBuildState =
  | {
      kind: 'building'
      /**
       * The admin chose to use the best schedule at a limit that had none
       * yet, so the solver's first schedule will be used, if it comes
       * within one more time limit.
       */
      awaitingFirst?: boolean
    }
  /**
   * The build's time limit passed: before the solver proved its best
   * schedule, or before every week's practices were placed.
   */
  | ({ kind: 'limit' } & (GamesReached | PracticeReached))
  | { kind: 'noSolver'; reason: string }
  | { kind: 'failed'; message: string }

/** Under the title once the admin uses a limit's best before there is one. */
export const AWAITING_FIRST =
  'Waiting for the solver’s first schedule, which will be used as soon as it is found. If none is found within another time limit, the build stops.'

/** How many lines of the log the modal shows at once. */
export const LOG_ROWS = 4

/** When a scroll to the log's foot should be there, and how often it may go on. */
const FOOT_MS = 400
const FOOT_TRIES = 5

/**
 * A build of the league's schedule, in a card in the middle of the screen:
 * its log in a box four lines high, as a terminal shows it (the first line
 * on the bottom row, each new one pushing the others up), the running step's
 * line last, its time ticking each second (`LogBox`); Cancel while it runs;
 * and, at the time limit, whether to go on. What the card says under its
 * title and the question's buttons grow into it and shrink out of it, and a
 * title, a step's line or a button that takes another's place fades into it.
 * With Reduce Motion on the card neither grows nor moves: as it was, it fades
 * out where it stood, and as it is now, it fades in at its own size. The whole
 * log, every step's start and end, is also in the modal for tests and timing
 * logs to read, hidden from screen readers: on the web always, and on a phone
 * only in a develop build, `driverLog`.
 */
export function ScheduleBuildModal({
  visible = true,
  onGone,
  ...props
}: BuildCardProps & {
  /** Hidden, it is on its way out, and `onGone` follows. */
  visible?: boolean
  /** Once it has finished going, where the platform says so. */
  onGone?: () => void
}): React.ReactElement {
  const styles = getStyles(useTheme())
  const { state, onCancel, onClose } = props
  // What the card holds besides its log.
  const holds = [titleOf(state), messageOf(state)].join('\n')
  return (
    <Modal
      transparent
      animationType="fade"
      visible={visible}
      // iOS drops a modal shown while this one is still going, such as the
      // question whether to replace the games a build found.
      claims={Platform.OS === 'ios'}
      onDismiss={onGone}
      onRequestClose={endedIn(state) ? onClose : onCancel}
    >
      <View style={styles.scrim}>
        <CardSwap holds={holds} fill style={styles.cards}>
          <View style={styles.middle}>
            <BuildCard {...props} />
          </View>
        </CardSwap>
      </View>
    </Modal>
  )
}

interface BuildCardProps {
  state: ScheduleBuildState
  log: BuildLog
  onCancel: () => void
  onContinue: () => void
  onUse: () => void
  onClose: () => void
  /**
   * Whether a phone carries the whole log for the end-to-end drivers: a
   * develop build, which the test phones run. The log is a test id, sent to
   * native whole on every line, so a stable build never carries it.
   */
  driverLog?: boolean
}

const endedIn = (state: ScheduleBuildState): boolean =>
  state.kind === 'noSolver' || state.kind === 'failed'

/** The card's title. */
const titleOf = (state: ScheduleBuildState): string =>
  state.kind === 'building'
    ? 'Building schedule'
    : state.kind === 'limit'
      ? 'Time limit reached'
      : state.kind === 'noSolver'
        ? 'This device can’t run the scheduler'
        : 'The schedule couldn’t be built'

/** What the card says under its title, if anything. */
const messageOf = (state: ScheduleBuildState): string | undefined =>
  state.kind === 'limit'
    ? limitText(state)
    : state.kind === 'noSolver'
      ? state.reason
      : state.kind === 'failed'
        ? state.message
        : state.awaitingFirst === true
          ? AWAITING_FIRST
          : undefined

/** The card itself, with its log. */
function BuildCard({
  state,
  log,
  onCancel,
  onContinue,
  onUse,
  onClose,
  driverLog = developBuild
}: BuildCardProps): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const reduced = useMotionPreference(true)
  // The whole log, built again only when a line is logged.
  const web = Platform.OS === 'web'
  const carried = web || driverLog
  const full = useMemo(
    () =>
      carried
        ? [FULL_LOG, ...log.transcript.map(lineText)].join(
            web ? '\n' : FULL_LOG_BREAK
          )
        : '',
    [log.transcript, web, carried]
  )
  const title = titleOf(state)
  const message = messageOf(state)
  const ended = endedIn(state)
  const gap = theme.rem(CARD_GAP_REM)
  return (
    <View
      style={styles.card}
      accessibilityViewIsModal
      testID="schedule-build-modal"
    >
      <Reveal resizes fadesOut={false}>
        <InPlaceFade id={title} hold>
          <Text accessibilityRole="header" style={styles.heading}>
            {title}
          </Text>
        </InPlaceFade>
      </Reveal>
      <Reveal shown={message != null} resizes fadesOut={false} gapBefore={gap}>
        {message != null && (
          <InPlaceFade id={message} hold>
            <Text style={styles.text}>{message}</Text>
          </InPlaceFade>
        )}
      </Reveal>
      <InPlaceFade id={reduced ? String(log.lines.length) : 'moving'}>
        <LogBox log={log} reduced={reduced} />
      </InPlaceFade>
      {/* The whole log, for the drivers, never for a screen reader. The web's
          drivers read the page's text content, so there it is a text the page
          never lays out: find in page, a selection, a copy and a screen reader
          all pass over it. A phone's read the accessibility tree, which leaves
          out what screen readers are told to skip, so there it is the test id
          of an empty view: one with no text or label, which VoiceOver and
          TalkBack pass over and never read the id of; only a develop build's,
          as a stable build has no drivers. */}
      {web ? (
        <Text
          testID="schedule-build-log-full"
          aria-hidden
          selectable={false}
          style={styles.fullLogText}
        >
          {full}
        </Text>
      ) : (
        carried && (
          <View testID={full} collapsable={false} style={styles.fullLog} />
        )
      )}
      <Reveal
        shown={state.kind === 'limit'}
        fadesOut={false}
        gapBefore={gap}
        style={styles.answers}
      >
        <Button label="Continue processing" onPress={onContinue} />
        <Button label="Use this schedule" kind="secondary" onPress={onUse} />
      </Reveal>
      <InPlaceFade id={ended ? 'close' : 'cancel'}>
        <Button
          label={ended ? 'Close' : 'Cancel'}
          kind="secondary"
          onPress={ended ? onClose : onCancel}
        />
      </InPlaceFade>
    </View>
  )
}

/**
 * The log's box, at its lines' foot. A step's own line comes in at the end, and
 * the box scrolls smoothly to it. One that comes in above the running step's
 * grows there while the box holds the running line still, so only the lines
 * above it rise. Scrolled up, the admin can read earlier lines until the next
 * one comes, wherever it goes: the box scrolls smoothly back to its foot, as it
 * does for a line that grows while it is there. With Reduce Motion on, each new
 * line has a box of its own, which starts at its foot and never scrolls
 * smoothly (`BuildCard` fades it in over the last). It draws the lines above
 * those in sight as one text, so that a line costs no more in a long log.
 */
function LogBox({
  log,
  reduced
}: {
  log: BuildLog
  reduced: boolean
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const { lines } = log
  const box = useRef<React.ComponentRef<typeof ScrollView>>(null)
  // Whether the box is at its foot, or on its way there; how many lines it
  // last scrolled to; and where the last scroll left it.
  const atFoot = useRef(true)
  const scrolledTo = useRef(0)
  const scrolledY = useRef(0)
  // Whether the box has been laid out, and stands at its lines' foot.
  const placed = useRef(false)
  // Whether it is on its way to its foot, by a smooth scroll of its own.
  const travelling = useRef(false)
  // Whether a line grows in above the running one, which stands still.
  const holding = useRef(false)
  // On the phones, whether the running line is the one held in its place.
  const [held, setHeld] = useState(true)
  const stand = (foot: boolean): void => {
    atFoot.current = foot
    setHeld(foot)
  }
  const onScroll = (event: NativeSyntheticEvent<NativeScrollEvent>): void => {
    const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent
    const up = contentOffset.y < scrolledY.current
    scrolledY.current = contentOffset.y
    const short =
      contentSize.height - contentOffset.y - layoutMeasurement.height
    if (short <= 1) travelling.current = false
    // Within half a line of the foot is at it. Only a scroll up leaves it:
    // the box's own smooth scroll to a new line passes through offsets short
    // of the foot on its way down, and is still at its foot.
    if (short <= theme.rem(LINE_REM) / 2) stand(true)
    else if (up) {
      travelling.current = false
      holding.current = false
      stand(false)
    }
  }
  // A browser drops a smooth scroll when what it scrolls changes under it, as
  // a line whose words are swapped does: one that stopped short goes on.
  const contentHeight = useRef(0)
  const finishing = useRef<ReturnType<typeof setTimeout>>(undefined)
  const toFoot = (tries: number, animated: boolean): void => {
    travelling.current = animated
    box.current?.scrollToEnd({ animated })
    clearTimeout(finishing.current)
    finishing.current = setTimeout(() => {
      const foot = contentHeight.current - theme.rem(LINE_REM * LOG_ROWS)
      if (tries > 0 && atFoot.current && scrolledY.current < foot - 1)
        toFoot(tries - 1, animated)
      else travelling.current = false
    }, FOOT_MS)
  }
  // Once the growing line has its height, the box is put at its foot: iOS
  // holds the running line but for steps of under half a pixel.
  const settle = useCallback(() => {
    clearTimeout(finishing.current)
    finishing.current = setTimeout(() => {
      if (!holding.current) return
      holding.current = false
      box.current?.scrollToEnd({ animated: false })
    }, FOOT_MS)
  }, [])
  useEffect(
    () => () => {
      clearTimeout(finishing.current)
    },
    []
  )
  // The lines as last drawn: how many, and which was last.
  const drawn = useRef<{ count: number; last?: number }>({ count: 0 })
  const last = lines.at(-1)
  // Whether this render brings a line in above the last, for it to grow there.
  // Scrolled up, or on the way to its foot, the box has a scroll to make: the
  // line is there whole at once, so that the scroll has one end to go to.
  const grows =
    !reduced &&
    placed.current &&
    atFoot.current &&
    !travelling.current &&
    lines.length > drawn.current.count &&
    last?.id === drawn.current.last
  // The lines that came in so, which stay as they were first drawn.
  const grown = useRef(new Set<number>()).current
  if (grows)
    for (const { id } of lines) if (id >= drawn.current.count) grown.add(id)
  const count = lines.length
  const lastId = last?.id
  const joined = reduced ? Math.max(0, count - LOG_ROWS - 1) : 0
  const rows = joined === 0 ? count : count - joined + 1
  useLayoutEffect(() => {
    if (count === drawn.current.count) return
    drawn.current = { count, last: lastId }
    holding.current = grows
    if (!grows) return
    scrolledTo.current = count
    settle()
  }, [count, lastId, grows, settle])
  // In a browser, the running line is held as each frame lays the box out,
  // before it is painted; and the box is at its foot in the first.
  useLayoutEffect(() => {
    if (Platform.OS !== 'web' || typeof ResizeObserver === 'undefined') return
    const node = box.current as unknown as HTMLElement
    const observer = new ResizeObserver(() => {
      if (holding.current || !placed.current) node.scrollTop = node.scrollHeight
    })
    observer.observe(node.firstElementChild!)
    return () => {
      observer.disconnect()
    }
  }, [])
  const onContentSizeChange = (_width: number, height: number): void => {
    contentHeight.current = height
    if (holding.current) {
      settle()
      return
    }
    if (count === scrolledTo.current && !atFoot.current) return
    scrolledTo.current = count
    stand(true)
    // A box first drawn with lines in it starts at their foot.
    toFoot(FOOT_TRIES, placed.current && !reduced)
    placed.current = true
  }
  return (
    <ScrollView
      ref={box}
      style={styles.log}
      testID="schedule-build-log"
      scrollEventThrottle={50}
      onScroll={onScroll}
      onContentSizeChange={onContentSizeChange}
      {...(Platform.OS !== 'web' && {
        // The running line, after the room and the lines above it; or else the
        // first in sight. Never without: iOS would then hold the next against
        // where this one last stood.
        maintainVisibleContentPosition: {
          minIndexForVisible: held && last != null && runs(last) ? rows : 0
        }
      })}
    >
      {/* A box of space above the lines: the first sits on the bottom row,
          and each new one scrolls the rest up. */}
      <View collapsable={false} style={styles.logRoom} />
      <LogLines log={log} joined={joined} grown={grown} style={styles.line} />
    </ScrollView>
  )
}

/**
 * The box's lines, the running one's time ticking each second: only these
 * re-render on the clock, not the modal around them.
 */
function LogLines({
  log,
  joined,
  grown,
  style
}: {
  log: BuildLog
  /** How many of the first lines are drawn as one text. */
  joined: number
  /** The lines that grow in as they are first drawn, by id. */
  grown: ReadonlySet<number>
  style: ReturnType<typeof getStyles>['line']
}): React.ReactElement {
  const [now, setNow] = useState(() => Date.now())
  const ticks = ticking(log)
  useEffect(() => {
    if (!ticks) return
    const timer = setTimeout(
      () => {
        setNow(Date.now())
      },
      1000 - (logClock(log, Date.now()) % 1000)
    )
    return () => {
      clearTimeout(timer)
    }
  }, [log, now, ticks])
  const { lines } = logReducer(log, { type: 'tick', at: now })
  return (
    <>
      {joined > 0 && (
        <Text selectable style={style}>
          {lines.slice(0, joined).map(lineText).join('\n')}
        </Text>
      )}
      {lines.slice(joined).map(line => (
        <LogLineRow
          key={line.id}
          words={line.text}
          text={lineText(line)}
          grows={grown.has(line.id)}
          style={style}
        />
      ))}
    </>
  )
}

/**
 * One line of the box, always a view of its own on the phones, which hold one
 * by its place among them. Its new words (a step's end, a practice build's next
 * week) fade in where its old ones stood; its clock ticks in place.
 */
const LogLineRow = memo(function LogLineRow({
  words,
  text,
  grows,
  style
}: {
  /** What the line says without its time. */
  words: string
  text: string
  /** Grows from no height as it is first drawn, fading in. */
  grows: boolean
  style: ReturnType<typeof getStyles>['line']
}): React.ReactElement {
  const line = (
    <InPlaceFade id={words}>
      <Text selectable style={style}>
        {text}
      </Text>
    </InPlaceFade>
  )
  return (
    <View collapsable={false}>
      {grows ? (
        <Reveal appear fadesOut={false}>
          {line}
        </Reveal>
      ) : (
        line
      )}
    </View>
  )
})

/** A build as its window draws it. */
interface BuildShown {
  state: ScheduleBuildState
  log: BuildLog
  /** Closed, but still drawn, until iOS says that it has gone. */
  closed?: boolean
}

/**
 * What a screen's build window shows, kept apart from the screen: each line
 * of the log draws the window alone, not every grid or game behind it.
 */
class BuildRecord {
  private now: BuildShown | undefined
  private readonly listeners = new Set<() => void>()
  /** Called once the window has drawn what was shown before it was set. */
  private painted: (() => void) | undefined

  readonly read = (): BuildShown | undefined => this.now

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
      // A window that has gone draws nothing more.
      if (this.listeners.size === 0) this.handleDrawn()
    }
  }

  show(shown: BuildShown | undefined): void {
    if (shown === this.now) return
    this.now = shown
    for (const listener of [...this.listeners]) listener()
  }

  /** The log after `action`, now; and the state, when given. */
  log(
    action: BuildLogAction,
    state?: (current: ScheduleBuildState) => ScheduleBuildState
  ): void {
    const { now } = this
    if (now == null || now.closed === true) return
    this.show({
      state: state == null ? now.state : state(now.state),
      log: logReducer(now.log, action)
    })
  }

  /** iOS says when the window has gone only while it is still drawn. */
  close(): void {
    this.show(
      this.now != null && Platform.OS === 'ios'
        ? { ...this.now, closed: true }
        : undefined
    )
  }

  /** The window has gone, unless another build has opened it again. */
  handleGone(): void {
    if (this.now?.closed === true) this.show(undefined)
  }

  /** The window has drawn what it was last shown. */
  handleDrawn(): void {
    const { painted } = this
    this.painted = undefined
    painted?.()
  }

  /**
   * Waits until the window has drawn what is logged now: a finished build's
   * last line, the upload's end, is put on screen (and so in the full log the
   * drivers keep) before the window closes.
   */
  async drawn(): Promise<void> {
    const { now } = this
    if (now == null || this.listeners.size === 0) return
    await new Promise<void>(resolve => {
      this.painted = resolve
      this.show({ ...now })
    })
  }
}

/** The window of a screen's builds: nothing until one runs. */
function BuildWindow({
  record,
  ...answers
}: Pick<BuildCardProps, 'onCancel' | 'onContinue' | 'onUse' | 'onClose'> & {
  record: BuildRecord
}): React.ReactElement | null {
  const shown = useSyncExternalStore(record.subscribe, record.read, record.read)
  useEffect(() => {
    record.handleDrawn()
  }, [record, shown])
  if (shown == null) return null
  return (
    <ScheduleBuildModal
      {...answers}
      state={shown.state}
      log={shown.log}
      visible={shown.closed !== true}
      onGone={() => {
        record.handleGone()
      }}
    />
  )
}

/**
 * Runs a league's schedule builds in the modal: `run` builds a preview on
 * this device and resolves it, or nothing when the build was canceled or
 * failed, which the modal then says. Cancel stops the build and discards
 * its preparation, unless the server had already stored its result, which
 * is then handed back; at the time limit the admin chooses to go on, use the
 * best schedule found, or cancel. A refusal with details for the screen,
 * such as divisions that already have games, is thrown for it to answer.
 * `modal` stays the same element, and draws itself as the build goes on.
 */
export function useScheduleBuild(
  client: TeamStationClient,
  leagueId: string
): {
  /** With `over`, a run of several leagues, whose log says so first. */
  run: (
    request: PreviewRequest,
    over?: { leagues: number; groups: number }
  ) => Promise<SchedulePreview | undefined>
  runPractices: (divisionIds: string[]) => Promise<PracticePreview | undefined>
  running: boolean
  modal: React.ReactElement
} {
  const [record] = useState(() => new BuildRecord())
  const [running, setRunning] = useState(false)
  const controller = useRef<AbortController>(undefined)
  const decide = useRef<(decision: EngineDecision) => void>(undefined)
  const answer = useCallback((decision: EngineDecision): void => {
    const resolve = decide.current
    decide.current = undefined
    resolve?.(decision)
  }, [])
  // A screen that goes away mid-build cancels it: the engine stops (a
  // pause at the time limit is answered `cancel`), its preparation is
  // discarded, and nothing it built is handed back.
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      controller.current?.abort()
      answer('cancel')
      record.handleDrawn()
    }
  }, [answer, record])
  const runBuild = useCallback(
    async <T,>(
      invoke: (session: BuildSession) => Promise<T>,
      /** The log's first line, before any step's. */
      note?: string
    ): Promise<T | undefined> => {
      if (controller.current != null) return undefined
      const abort = new AbortController()
      controller.current = abort
      setRunning(true)
      const at = Date.now()
      const log = startLog(at)
      record.show({
        state: { kind: 'building' },
        log:
          note == null ? log : logReducer(log, { type: 'note', text: note, at })
      })
      const show = (state: ScheduleBuildState): void => {
        if (!abort.signal.aborted && mounted.current)
          record.log({ type: 'stop', at: Date.now() }, () => state)
      }
      try {
        const preview = await invoke({
          signal: abort.signal,
          onProgress: event => {
            if (abort.signal.aborted) return
            // The first schedule, or the step after it, ends the wait for one.
            const found =
              event.kind === 'phase' ||
              (event.kind === 'progress' && event.incumbentGames > 0)
            record.log({ type: 'event', event, at: Date.now() }, state =>
              found && state.kind === 'building' && state.awaitingFirst === true
                ? { kind: 'building' }
                : state
            )
          },
          onLimit: async (limit: BuildLimit) =>
            await new Promise<EngineDecision>(resolve => {
              decide.current = resolve
              if (abort.signal.aborted || !mounted.current) return
              record.log({ type: 'pause', at: Date.now() }, () => ({
                kind: 'limit',
                ...reachedAt(limit)
              }))
            })
        })
        // The upload's end is logged as the preview returns, so closing at
        // once would batch it away unseen: the modal closes a render later.
        // Only Cancel, which aborts, closes it before then.
        if (mounted.current && !abort.signal.aborted) await record.drawn()
        // The screen went away: nothing it built is handed back.
        if (!mounted.current) return undefined
        record.close()
        // A preview that comes back after Cancel was already stored, and the
        // server kept it, so it opens rather than lingering unseen.
        return preview
      } catch (failure) {
        if (
          abort.signal.aborted ||
          (failure instanceof EngineFailureError &&
            failure.failure === 'canceled')
        ) {
          if (mounted.current) record.close()
          return undefined
        }
        if (
          failure instanceof EngineFailureError &&
          failure.failure === 'noSolver'
        ) {
          show({ kind: 'noSolver', reason: failure.message })
          return undefined
        }
        if (failure instanceof HttpError && isRecord(failure.details)) {
          // A refusal the screen answers, such as divisions that already
          // have games.
          record.close()
          throw failure
        }
        show({
          kind: 'failed',
          message:
            failure instanceof Error && failure.message !== ''
              ? failure.message
              : 'Try again.'
        })
        return undefined
      } finally {
        decide.current = undefined
        controller.current = undefined
        if (mounted.current) setRunning(false)
      }
    },
    [record]
  )
  const run = useCallback(
    async (
      request: PreviewRequest,
      over?: { leagues: number; groups: number }
    ) =>
      await runBuild(
        async session =>
          await client.buildSchedulePreview(leagueId, request, session),
        over != null && over.leagues > 1
          ? leaguesText(over.leagues, over.groups)
          : undefined
      ),
    [client, leagueId, runBuild]
  )
  const runPractices = useCallback(
    async (divisionIds: string[]) =>
      await runBuild(
        async session =>
          await client.buildPracticePreview(leagueId, divisionIds, session)
      ),
    [client, leagueId, runBuild]
  )
  const modal = useMemo(
    () => (
      <BuildWindow
        record={record}
        onCancel={() => {
          controller.current?.abort()
          answer('cancel')
          record.close()
        }}
        onContinue={() => {
          answer('continue')
          record.log(
            { type: 'resume', choice: 'continue', at: Date.now() },
            () => ({ kind: 'building' })
          )
        }}
        onUse={() => {
          answer('use')
          const state = record.read()?.state
          // With no schedule found yet, the engine waits for its first.
          const waits =
            state?.kind === 'limit' &&
            'bestGames' in state &&
            state.bestGames == null
          record.log(
            { type: 'resume', choice: 'use', first: waits, at: Date.now() },
            () =>
              waits
                ? { kind: 'building', awaitingFirst: true }
                : { kind: 'building' }
          )
        }}
        onClose={() => {
          record.close()
        }}
      />
    ),
    [answer, record]
  )
  return { run, runPractices, running, modal }
}

/** The space between the card's parts, in rem. */
const CARD_GAP_REM = 0.75

/** A log line's height, in rem: each row of the box. */
const LINE_REM = 1.25

const getStyles = cacheStyles((theme: Theme) => ({
  scrim: {
    flex: 1,
    padding: theme.rem(1),
    backgroundColor: theme.overlayBackgroundColor
  },
  cards: { flex: 1 },
  middle: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  card: {
    width: '100%',
    maxWidth: theme.rem(32),
    maxHeight: '80%',
    padding: theme.rem(1.5),
    gap: theme.rem(CARD_GAP_REM),
    backgroundColor: theme.cardBackgroundColor,
    borderRadius: theme.rem(theme.radiusRem)
  },
  heading: {
    color: theme.primaryTextColor,
    fontFamily: theme.boldTextFont,
    fontSize: theme.rem(1.25)
  },
  text: {
    color: theme.primaryTextColor,
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(1)
  },
  answers: { gap: theme.rem(CARD_GAP_REM) },
  log: { height: theme.rem(LINE_REM * LOG_ROWS), flexGrow: 0 },
  logRoom: { height: theme.rem(LINE_REM * LOG_ROWS) },
  line: {
    color: theme.secondaryTextColor,
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.8125),
    lineHeight: theme.rem(LINE_REM),
    fontVariant: ['tabular-nums' as const]
  },
  // On a phone's screen, for the drivers that read the accessibility tree,
  // but one pixel.
  fullLog: {
    position: 'absolute' as const,
    left: 0,
    top: 0,
    width: 1,
    height: 1,
    overflow: 'hidden' as const
  },
  // Never laid out on the web: in the page's text content alone.
  fullLogText: {
    display: 'none' as const,
    userSelect: 'none' as const,
    pointerEvents: 'none' as const
  }
}))

import React, {
  memo,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import { Platform, Pressable, Text, View, type ViewStyle } from 'react-native'
import Animated from 'react-native-reanimated'

import type { Page, TeamStationClient } from '../../common/api'
import { HttpError } from '../../common/errors'
import type { GroupRef } from '../../common/groupCreation'
import {
  CHAT_DEVICE_APPROVAL,
  isSchedulingNews,
  isUmpireNotice,
  LOCAL_COPY_EXPIRING,
  type Notification,
  RECORDING_UPLOAD,
  UMPIRE_MISSING_SLOTS,
  UMPIRE_SIGN_UP
} from '../../common/notifications'
import {
  DeviceApprovalActions,
  DeviceApprovalContext,
  useDeviceApprovals
} from '../chat/DeviceApprovalPrompt'
import type { ApprovalState, DeviceApprovals } from '../chat/deviceApprovals'
import { Button, Card, Screen } from '../components'
import { EasedButton } from '../components/EasedButton'
import { EasingRow } from '../components/EasingRow'
import { Expanding, type Kept, useKept } from '../components/Expanding'
import { HeldWidth, HeldWidths } from '../components/HeldWidth'
import { listGap } from '../components/listGap'
import { PagedList } from '../components/PagedList'
import { PagedListEnd } from '../components/PagedListEnd'
import { StateCrossFade } from '../components/StateCrossFade'
import {
  ENTER_MS,
  MOVE_MS,
  REDUCED_MS,
  STALL_MS,
  useStateMotion
} from '../components/stateMotion'
import { useHeldPage } from '../components/useHeldPage'
import { useTitleHandoff } from '../components/useTitleHandoff'
import { useLatestRequest } from '../hooks/useLatestRequest'
import { useNoticedRead } from '../hooks/useNoticedRead'
import { EMPTY_PAGE, type PagedRows, usePagedList } from '../hooks/usePagedList'
import { useStableCallback } from '../hooks/useStableCallback'
import { useUserTopic } from '../hooks/useUserTopic'
import { lstrings } from '../locales/strings'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'

/**
 * What to say when a decision did not do what was asked, because somebody
 * else got there first or it had lapsed: an answer that is not the one asked
 * for would otherwise read as done. A request can stay pending after an
 * accept, until the other side answers.
 */
function staleAnswer(
  item: Notification,
  action: 'accept' | 'decline',
  status: string
): string | undefined {
  if (
    action === 'accept'
      ? status === 'accepted' || status === 'pending'
      : status === 'declined'
  )
    return undefined
  if (status === 'accepted') return 'Somebody else already accepted this.'
  if (status === 'declined') return 'Somebody else already declined this.'
  return item.type === 'playerAdd'
    ? 'That add could no longer be changed.'
    : 'This request is no longer open.'
}

function accessRefused(error: unknown): boolean {
  return (
    error instanceof HttpError &&
    ['unauthorized', 'forbidden', 'notFound'].includes(error.code)
  )
}

const inviteDate = (time: string): string =>
  new Date(time).toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit'
  })

/** A reminder to upload a phone's recording, or that its copy is expiring. */
const isReminder = (item: Notification): boolean =>
  item.type === RECORDING_UPLOAD || item.type === LOCAL_COPY_EXPIRING

type Mode = 'pending' | 'sent' | 'history'

/** A row's height before it has been measured. */
const ROW_HEIGHT = 340
/** A list's space between its cards; the page ends at its last card. */
const RowGap = listGap(() => 1)

const requestIdOf = (item: Notification): string => item.requestId

const failureOf = (error: unknown, otherwise: string): string =>
  error instanceof Error ? error.message : otherwise

/** An error the list says: its own each time, though the words be the same. */
interface Said {
  words: string
  /**
   * Whether a read that succeeds closes it: a failed read's error, or a
   * refusal once the reader has asked for the list again.
   */
  untilRead: boolean
}

/** The approval being decided on its card, and how. */
interface Deciding {
  id: string
  action: 'accept' | 'decline'
}

export function NotificationsScreen({
  client,
  onOpen,
  onOpenTarget,
  onUpload,
  onDismissed,
  onDecided
}: {
  client: TeamStationClient
  onOpen: (id: string) => void
  /**
   * A scheduling notice opens what it names: a venue, a game, a league's
   * Auto-Scheduler or a division. An umpire notice opens its league's umpire
   * schedule on its game. It is marked read first.
   */
  onOpenTarget?: (notice: Notification) => void
  /** Opens the reminder's game on its Videos tab, where Upload Recording is. */
  onUpload?: (gameId: string) => void
  /** A reminder was dismissed, so the header's pending dot is asked again. */
  onDismissed?: () => void
  /**
   * An approval was accepted or rejected on its card: what the person may do
   * and the header's pending dot are asked again. The list stays.
   */
  onDecided?: () => void
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const handoff = useTitleHandoff('Notifications')
  const { state: approvals } = useDeviceApprovals()
  const [mode, setMode] = useState<Mode>('pending')
  // A change of list leaves the page where it was scrolled to.
  const page = useHeldPage(mode)
  const [said, setSaid] = useState<Said | undefined>()
  const error = said?.words ?? ''
  /** Says why an action was refused. */
  const refuse = (words: string): void => {
    setSaid({ words, untilRead: false })
  }
  /** Closes `open`, the error a press found, and none that opened since. */
  const closeError = (open: Said | undefined): void => {
    setSaid(now => (now === open ? undefined : now))
  }
  /** The last read was refused, and what every list held dropped with it. */
  const [denied, setDenied] = useState(false)
  const [dismissing, setDismissing] = useState<string | undefined>()
  const [deciding, setDeciding] = useState<Deciding | undefined>()
  const read = async (
    which: Mode,
    cursor: string | null
  ): Promise<Page<Notification>> => {
    try {
      const page = await client.notifications({
        history: which === 'history',
        sent: which === 'sent',
        ...(cursor == null ? {} : { cursor })
      })
      // The bell has the list read again within a second of any answer: a
      // refusal is still to be read then.
      setSaid(now => (now?.untilRead === true ? undefined : now))
      setDenied(false)
      // An inbox page has only a next cursor, and nothing else a list's has.
      return { ...EMPTY_PAGE, items: page.items, nextCursor: page.nextCursor }
    } catch (caught) {
      // Whatever each list held is no longer theirs to see.
      if (accessRefused(caught)) {
        setDenied(true)
        setSaid({
          words: failureOf(caught, 'Notifications could not load. Retry.'),
          untilRead: true
        })
        for (const list of Object.values(lists))
          list.apply(EMPTY_PAGE).catch(() => undefined)
      }
      throw caught
    }
  }
  // Each holds its own pages, for coming back to as they were.
  const lists: Record<Mode, PagedRows<Notification>> = {
    pending: useInbox('pending', read),
    sent: useInbox('sent', read),
    history: useInbox('history', read)
  }
  const list = lists[mode]
  const { rows, refreshHeld: load, loadMore } = list
  /** Whether it is still listed: its card stays drawn while it collapses. */
  const listed = useStableCallback((item: Notification): boolean =>
    rows.some(row => row.requestId === item.requestId)
  )
  /**
   * Reads for the reader: on a change of list, on coming back to the screen
   * and on Retry. Once it succeeds, an open refusal closes too.
   */
  const readAgain = useCallback(async (): Promise<void> => {
    setSaid(now =>
      now == null || now.untilRead ? now : { ...now, untilRead: true }
    )
    await load()
  }, [load])
  useNoticedRead(readAgain)
  // The person's bell says when what Notifications lists changed.
  useUserTopic('badge', load, undefined, { readNow: false })
  useEffect(() => {
    if (approvals.revision > 0) load().catch(() => undefined)
  }, [load, approvals.revision])
  /** Gone from every list. History reads it again from the server. */
  const settled = (item: Notification): void => {
    for (const held of Object.values(lists)) held.remove(item.requestId)
  }
  /**
   * Settles a reminder for good: it leaves Pending and moves to History. An
   * error that is open stays until the server answers, here and in `decide`:
   * closed at the press, it would open again half-way for a second refusal.
   * One that is taken closes that error alone: the other action can be out at
   * the same time, and what it was refused for since is still to be read.
   */
  const dismiss = useStableCallback(
    async (item: Notification): Promise<void> => {
      if (dismissing != null || !listed(item)) return
      setDismissing(item.requestId)
      try {
        await client.dismissNotification(item.requestId)
        closeError(said)
        settled(item)
        onDismissed?.()
      } catch (error) {
        refuse(failureOf(error, 'The reminder could not be dismissed. Retry.'))
      } finally {
        setDismissing(undefined)
      }
    }
  )
  /**
   * Accepts or rejects an approval on its card. Decided, it leaves Pending,
   * and History reads it again from the server; refused, the card stays with
   * the reason, to be pressed again.
   */
  const decide = useStableCallback(
    async (item: Notification, action: Deciding['action']): Promise<void> => {
      if (deciding != null || !listed(item)) return
      setDeciding({ id: item.requestId, action })
      try {
        const answer =
          item.type === 'game'
            ? await client.decideGameRequest(item.requestId, action)
            : await client.decideRelationship(item.requestId, action)
        const stale = staleAnswer(item, action, answer.status)
        if (stale == null) closeError(said)
        else refuse(stale)
        settled(item)
        onDecided?.()
      } catch (error) {
        refuse(failureOf(error, 'The request could not be decided. Retry.'))
      } finally {
        setDeciding(undefined)
      }
    }
  )
  const upload = useStableCallback((item: Notification): void => {
    if (item.gameId != null) onUpload?.(item.gameId)
  })
  const open = useStableCallback((item: Notification): void => {
    if (
      onOpenTarget != null &&
      (isSchedulingNews(item.type) || isUmpireNotice(item.type))
    ) {
      client.viewNotification(item.id).catch(() => undefined)
      onOpenTarget(item)
    } else onOpen(item.requestId)
  })
  const openApproval = useStableCallback((item: Notification): void => {
    onOpen(item.id)
  })
  const approvalDecided = useStableCallback((): void => {
    load().catch(() => undefined)
    onDecided?.()
  })
  // Pending reminders come before anything waiting on an approval: those on
  // the rows Pending first draws, and those a refresh brings at or above the
  // first row shown. One read on later stays where the server has it, so
  // that rows already shown do not move down under the reader.
  const hoisted = useRef<
    | { opened: number; ids: Set<string>; known: Set<string>; order: string[] }
    | undefined
  >(undefined)
  const { opened } = lists.pending
  const shown = useMemo(() => {
    if (mode !== 'pending' || rows.length === 0) return rows
    const last = hoisted.current
    const ids = new Set<string>()
    if (last?.opened !== opened)
      for (const item of rows.filter(isReminder)) ids.add(item.requestId)
    else {
      for (const id of last.ids) ids.add(id)
      const at = new Map(rows.map((item, index) => [item.requestId, index]))
      const top = last.order.find(id => at.has(id))
      const topAt = top == null ? rows.length : at.get(top)!
      rows.forEach((item, index) => {
        if (
          isReminder(item) &&
          !last.known.has(item.requestId) &&
          index <= topAt
        )
          ids.add(item.requestId)
      })
    }
    const order =
      ids.size === 0
        ? rows
        : [
            ...rows.filter(item => ids.has(item.requestId)),
            ...rows.filter(item => !ids.has(item.requestId))
          ]
    hoisted.current = {
      opened,
      ids,
      known: new Set(rows.map(requestIdOf)),
      order: order.map(requestIdOf)
    }
    return order
  }, [mode, opened, rows])
  const renderRow = useCallback(
    (item: Notification) => (
      <NotificationRow
        item={item}
        mode={mode}
        dismissing={dismissing}
        deciding={deciding}
        onUpload={upload}
        onDismiss={dismiss}
        onDecide={decide}
        onOpen={open}
        onOpenApproval={openApproval}
        listed={listed}
        onApprovalDecided={approvalDecided}
      />
    ),
    [
      approvalDecided,
      decide,
      deciding,
      dismiss,
      dismissing,
      listed,
      mode,
      open,
      openApproval,
      upload
    ]
  )
  const readOn = useStableCallback((): void => {
    loadMore().catch(() => undefined)
  })
  const shownError =
    error !== '' || list.error == null
      ? error
      : failureOf(list.error, 'Notifications could not load. Retry.')
  // One of three: a page that fails, or a refresh that does, keeps the list,
  // and so does an action that is refused, though it took the last card.
  const view = list.loading
    ? 'loading'
    : rows.length === 0 && (denied || list.error != null)
      ? 'failed'
      : 'list'
  return (
    <Screen
      pagedList
      onScroll={event => {
        page.handleScroll(event)
        handoff.handleScroll()
      }}
      onLayout={page.handleLayout}
      onContentSizeChange={(width, height) => {
        page.handleContentSizeChange(width, height)
        // A page that got shorter can move without a scroll to say so.
        handoff.handleScroll()
      }}
    >
      <View style={styles.page}>
        <View ref={handoff.ref} collapsable={false}>
          <Text accessibilityRole="header" style={styles.title}>
            Notifications
          </Text>
        </View>
        <View style={styles.tabs}>
          {(['pending', 'sent', 'history'] as const).map(value => (
            <EasedButton
              key={value}
              kind={mode === value ? 'primary' : 'secondary'}
              label={value[0].toUpperCase() + value.slice(1)}
              onPress={() => {
                setMode(value)
              }}
            />
          ))}
        </View>
        <Text style={styles.hint}>
          Oldest first. Any eligible administrator can answer on behalf of their
          team, division or league.
        </Text>
        <Expanding
          testID="notifications-error"
          gentleClose
          open={shownError !== ''}
          gap={theme.rem(1)}
        >
          <View style={styles.page}>
            <ErrorWords>{shownError}</ErrorWords>
            <Button
              label="Retry notifications"
              kind="secondary"
              onPress={() => {
                readAgain().catch(() => undefined)
              }}
            />
          </View>
        </Expanding>
        <Animated.View testID="notifications-held" {...page.held}>
          <StateCrossFade sequential id={`${mode} ${view}`}>
            <View
              key={`${mode} ${view}`}
              testID="notifications-shown"
              onLayout={event => {
                page.laidOut(
                  view === 'loading' ? undefined : mode,
                  event.nativeEvent.layout.height
                )
              }}
            >
              {view === 'loading' ? (
                <Text style={styles.hint}>Loading…</Text>
              ) : view === 'list' ? (
                <InboxList
                  key={mode}
                  mode={mode}
                  list={list}
                  shown={shown}
                  renderRow={renderRow}
                  onEndReached={readOn}
                />
              ) : null}
            </View>
          </StateCrossFade>
        </Animated.View>
      </View>
    </Screen>
  )
}

/** What a mode with nothing in it says. */
const EMPTY: Record<Mode, string> = {
  pending: 'No approvals are waiting for you.',
  sent: 'No sent invitations are waiting for approval.',
  history: 'No resolved notifications yet.'
}

/**
 * One mode's cards, each kept in place while it collapses after it was
 * dismissed or decided, and grown in when a refresh brings it. A change of
 * mode, or a first page, mounts a new one, so neither reads as cards that
 * leave or arrive.
 */
const InboxList = memo(function InboxList(props: {
  mode: Mode
  list: PagedRows<Notification>
  /** The list's rows, in the order they are drawn. */
  shown: Notification[]
  /** Changes with whatever a card draws besides its notification. */
  renderRow: (item: Notification) => React.ReactElement
  onEndReached: () => void
}): React.ReactElement {
  const { mode, list, shown, renderRow, onEndReached } = props
  const styles = getStyles(useTheme())
  const rows = useInboxRows(shown, list.loadingMore)
  const renderItem = useCallback(
    (row: InboxRow) => <InboxCard row={row}>{renderRow(row.item)}</InboxCard>,
    [renderRow]
  )
  return (
    // Each card brings the gap below it, so that nothing between two cards has
    // to be drawn when a page lands under the last: the page ends at its card.
    <View style={rows.length > 0 && styles.list}>
      <Expanding testID="notifications-none" gentle open={list.empty}>
        <Text style={styles.hint}>{EMPTY[mode]}</Text>
      </Expanding>
      <PagedList
        data={rows}
        keyOf={keyOfRow}
        renderItem={renderItem}
        extraData={renderRow}
        estimatedItemSize={ROW_HEIGHT}
        footer={<InboxEnd list={list} />}
        onEndReached={onEndReached}
      />
    </View>
  )
})

/**
 * What is on its way out takes no press. One that stays sets nothing: in a
 * browser, `auto` would take the presses that a page under another, or a list
 * that is fading out, has turned off for all it holds.
 */
const NO_PRESS = { pointerEvents: 'none' } as const

/** One card as the list holds it. */
type InboxRow = Kept<Notification>

const keyOfRow = (row: InboxRow): string => row.key

/**
 * `shown` as the list's data: with each card just taken away kept, shut, and
 * each a refresh brought marked to grow in. A row keeps its identity while
 * nothing about it changes, and the array while no row does, so a render or
 * a page that lands redraws no card already drawn.
 */
function useInboxRows(
  shown: readonly Notification[],
  loadingMore: boolean
): readonly InboxRow[] {
  const kept = useKept(shown, requestIdOf)
  /** Those drawn plain: read on at the end, or already grown in. */
  const plain = useRef(new Set<string>())
  const last = useRef<{
    rows: readonly InboxRow[]
    byKey: ReadonlyMap<string, InboxRow>
    loadingMore: boolean
  }>({ rows: [], byKey: new Map(), loadingMore: false })
  const was = last.current
  // A page read on lands after every card held, in the update that ends its
  // read: whether it was being read is what the last render said.
  if (was.loadingMore)
    for (let at = kept.length - 1; at >= 0; at--) {
      if (was.byKey.has(kept[at].key)) break
      plain.current.add(kept[at].key)
    }
  const rows = kept.map(({ key, item, open, ...one }): InboxRow => {
    // One that comes back later is new again.
    if (!open) plain.current.delete(key)
    const appear = open && one.appear && !plain.current.has(key)
    const before = was.byKey.get(key)
    return before?.item === item &&
      before.open === open &&
      before.appear === appear
      ? before
      : { key, item, open, appear }
  })
  const same =
    rows.length === was.rows.length &&
    rows.every((row, at) => row === was.rows[at])
  last.current = {
    rows: same ? was.rows : rows,
    byKey: same ? was.byKey : new Map(rows.map(row => [row.key, row])),
    loadingMore
  }
  // Grown in, a card is plain: one the list draws again as the reader
  // scrolls back to it does not grow a second time.
  const [, redraw] = useState(0)
  const growing = rows
    .filter(row => row.appear)
    .map(row => row.key)
    .join('\n')
  useEffect(() => {
    if (growing === '') return
    const timer = setTimeout(() => {
      for (const key of growing.split('\n')) plain.current.add(key)
      redraw(count => count + 1)
    }, ENTER_MS + STALL_MS)
    return () => {
      clearTimeout(timer)
    }
  }, [growing])
  return last.current.rows
}

/**
 * One card and the gap below it, in its `EasingRow`. Taken away, it goes on showing what it last
 * showed, its spinner included, and takes no press.
 */
function InboxCard(props: {
  row: InboxRow
  children: React.ReactElement
}): React.ReactElement {
  const { row, children } = props
  const drawn = useRef(children)
  if (row.open) drawn.current = children
  return (
    <HeldWidths>
      <EasingRow open={row.open} appear={row.appear}>
        <View
          testID={`notification-row-${row.key}`}
          style={!row.open && NO_PRESS}
        >
          {drawn.current}
        </View>
        <RowGap />
      </EasingRow>
    </HeldWidths>
  )
}

/**
 * The list's end. While more pages remain it stands open at its spinner's
 * height, so that a page read on as the reader scrolls lays nothing out again
 * but its cards: only the spinner fades in and out. It grows for a failure,
 * and collapses once, after the last page, still saying what it last said.
 * The spinner and Retry are one `PagedListEnd`, which fades one into the other
 * and keeps Retry's height for the spinner that Retry brings back.
 */
function InboxEnd(props: {
  list: PagedRows<Notification>
}): React.ReactElement {
  const { list } = props
  const styles = getStyles(useTheme())
  const { ends, failed, loadingMore, rows } = list
  const says = failed || loadingMore ? 'end' : 'nothing'
  return (
    <Expanding
      testID="notifications-end"
      gentle
      resize
      open={says !== 'nothing' || (rows.length > 0 && !ends.end)}
    >
      <View style={styles.end}>
        <StateCrossFade id={says}>
          {says === 'nothing' ? (
            <View style={styles.endAtRest} />
          ) : (
            <PagedListEnd list={list} />
          )}
        </StateCrossFade>
      </View>
    </Expanding>
  )
}

/** One mode's list, read when the screen asks. */
function useInbox(
  mode: Mode,
  read: (mode: Mode, cursor: string | null) => Promise<Page<Notification>>
): PagedRows<Notification> {
  return usePagedList<Notification>({
    listKey: mode,
    auto: false,
    keyOf: requestIdOf,
    read: async cursor => await read(mode, cursor)
  })
}

/** A notification as its mode shows it, and what can be done with it there. */
function NotificationRow(props: {
  item: Notification
  mode: Mode
  dismissing: string | undefined
  deciding: Deciding | undefined
  onUpload: (item: Notification) => void
  onDismiss: (item: Notification) => Promise<void>
  onDecide: (item: Notification, action: Deciding['action']) => Promise<void>
  onOpen: (item: Notification) => void
  onOpenApproval: (item: Notification) => void
  /** Whether it is still in the list, and not a card on its way out. */
  listed: (item: Notification) => boolean
  onApprovalDecided: () => void
}): React.ReactElement {
  const { item, mode, dismissing, deciding } = props
  const { onUpload: upload, onDismiss: dismiss, onDecide: decide } = props
  const theme = useTheme()
  const styles = getStyles(theme)
  if (item.type === CHAT_DEVICE_APPROVAL)
    return (
      <Card style={styles.card}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={item.title}
          onPress={() => {
            props.onOpenApproval(item)
          }}
        >
          <Text style={styles.hint}>{inviteDate(item.sentAt)}</Text>
          <Text style={styles.name}>{item.title}</Text>
          <Text style={styles.hint}>{item.description}</Text>
        </Pressable>
        <Text style={styles.status}>{statusLine(item, mode)}</Text>
        {item.canAct && (
          <CardApproval
            id={item.requestId}
            allowed={() => props.listed(item)}
            onDecided={props.onApprovalDecided}
          />
        )}
      </Card>
    )
  if (mode === 'pending' && isReminder(item))
    return (
      <Card style={styles.card}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${item.title}. ${item.description}`}
          style={styles.cardBody}
          onPress={() => {
            upload(item)
          }}
        >
          <Text style={styles.hint}>{inviteDate(item.sentAt)}</Text>
          <Text style={styles.name}>{item.title}</Text>
          <Text style={styles.hint}>{item.description}</Text>
        </Pressable>
        <Text style={styles.status}>{statusLine(item, mode)}</Text>
        <View style={styles.tabs}>
          {item.gameId != null && (
            <Button
              compact
              label="Upload"
              onPress={() => {
                upload(item)
              }}
            />
          )}
          <HeldWidth name="dismiss" held={dismissing === item.requestId}>
            <Button
              compact
              kind="secondary"
              label="Dismiss"
              busy={dismissing === item.requestId}
              disabled={dismissing != null}
              onPress={() => {
                dismiss(item).catch(() => undefined)
              }}
            />
          </HeldWidth>
        </View>
      </Card>
    )
  // The day's games still missing umpires: opens the umpire schedule on the
  // first, and waits until dismissed or the next day's replaces it.
  if (mode === 'pending' && item.type === UMPIRE_MISSING_SLOTS)
    return (
      <Card style={styles.card}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={item.title}
          style={styles.cardBody}
          onPress={() => {
            props.onOpen(item)
          }}
        >
          <Text style={styles.hint}>{inviteDate(item.sentAt)}</Text>
          <Text style={styles.name}>{item.title}</Text>
          <Text style={styles.hint}>{item.description}</Text>
        </Pressable>
        <Text style={styles.status}>{statusLine(item, mode)}</Text>
        <View style={styles.tabs}>
          <HeldWidth name="dismiss" held={dismissing === item.requestId}>
            <Button
              compact
              kind="secondary"
              label="Dismiss"
              accessibilityLabel={`Dismiss ${item.title}`}
              busy={dismissing === item.requestId}
              disabled={dismissing != null}
              onPress={() => {
                dismiss(item).catch(() => undefined)
              }}
            />
          </HeldWidth>
        </View>
      </Card>
    )
  // A player taken off the team by their side: read, and dismissed.
  if (mode === 'pending' && item.type === 'playerAddRejected')
    return (
      <Card style={styles.card}>
        <Text style={styles.hint}>{inviteDate(item.sentAt)}</Text>
        <Text style={styles.name}>{item.title}</Text>
        <Text style={styles.hint}>{item.description}</Text>
        <View style={styles.tabs}>
          <HeldWidth name="dismiss" held={dismissing === item.requestId}>
            <Button
              compact
              kind="secondary"
              label="Dismiss"
              accessibilityLabel={`Dismiss ${item.title}`}
              busy={dismissing === item.requestId}
              disabled={dismissing != null}
              onPress={() => {
                dismiss(item).catch(() => undefined)
              }}
            />
          </HeldWidth>
        </View>
      </Card>
    )
  // A change already made, which may be rejected for its 90 days: Reject
  // undoes it, Dismiss only moves it to History.
  if (mode !== 'sent' && item.canReject === true)
    return (
      <Card style={styles.card}>
        <Text style={styles.hint}>{inviteDate(item.sentAt)}</Text>
        <Text style={styles.name}>{item.title}</Text>
        <Text style={styles.hint}>{item.description}</Text>
        <Text style={styles.status}>{statusLine(item, mode)}</Text>
        <View style={styles.tabs}>
          <HeldWidth
            name="reject"
            held={
              deciding?.id === item.requestId && deciding.action === 'decline'
            }
          >
            <Button
              compact
              label="Reject"
              accessibilityLabel={`Reject ${item.title}`}
              testID="notification-reject"
              color={theme.dangerColor}
              textColor={theme.buttonTextColor}
              busy={
                deciding?.id === item.requestId && deciding.action === 'decline'
              }
              disabled={deciding != null}
              onPress={() => {
                decide(item, 'decline').catch(() => undefined)
              }}
            />
          </HeldWidth>
          {mode === 'pending' && (
            <HeldWidth name="dismiss" held={dismissing === item.requestId}>
              <Button
                compact
                kind="secondary"
                label="Dismiss"
                accessibilityLabel={`Dismiss ${item.title}`}
                busy={dismissing === item.requestId}
                disabled={dismissing != null}
                onPress={() => {
                  dismiss(item).catch(() => undefined)
                }}
              />
            </HeldWidth>
          )}
        </View>
      </Card>
    )
  // Decided here, on the card: the list stays on Notifications.
  if (mode === 'pending' && item.canAct)
    return (
      <Card style={styles.card}>
        <Text style={styles.hint}>{inviteDate(item.sentAt)}</Text>
        <Text style={styles.name}>{item.title}</Text>
        <Text style={styles.hint}>{item.description}</Text>
        <Text style={styles.status}>{statusLine(item, mode)}</Text>
        <View style={styles.tabs}>
          <HeldWidth
            name="accept"
            held={
              deciding?.id === item.requestId && deciding.action === 'accept'
            }
          >
            <Button
              compact
              label="Accept"
              accessibilityLabel={`Accept ${item.title}`}
              testID="notification-accept"
              color={theme.successColor}
              textColor={theme.buttonTextColor}
              busy={
                deciding?.id === item.requestId && deciding.action === 'accept'
              }
              disabled={deciding != null}
              onPress={() => {
                decide(item, 'accept').catch(() => undefined)
              }}
            />
          </HeldWidth>
          <HeldWidth
            name="reject"
            held={
              deciding?.id === item.requestId && deciding.action === 'decline'
            }
          >
            <Button
              compact
              label="Reject"
              accessibilityLabel={`Reject ${item.title}`}
              testID="notification-reject"
              color={theme.dangerColor}
              textColor={theme.buttonTextColor}
              busy={
                deciding?.id === item.requestId && deciding.action === 'decline'
              }
              disabled={deciding != null}
              onPress={() => {
                decide(item, 'decline').catch(() => undefined)
              }}
            />
          </HeldWidth>
        </View>
      </Card>
    )
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={item.title}
      onPress={() => {
        props.onOpen(item)
      }}
    >
      <Card style={styles.card}>
        <Text style={styles.hint}>{inviteDate(item.sentAt)}</Text>
        <Text style={styles.name}>{item.title}</Text>
        {/* An umpire sign-up or withdrawal says it all in its title. */}
        {item.description !== '' && (
          <Text style={styles.hint}>{item.description}</Text>
        )}
        <Text style={styles.status}>{statusLine(item, mode)}</Text>
      </Card>
    </Pressable>
  )
}

/** A device approval's actions on its card, whose height follows theirs. */
function CardApproval(props: {
  id: string
  allowed: () => boolean
  onDecided: () => void
}): React.ReactElement {
  const { id, allowed, onDecided } = props
  const { state } = useDeviceApprovals()
  return (
    <Expanding
      testID="notification-approval"
      open
      resize
      style={wordsAlone(state, id) && roomToGrow()}
    >
      <GuardedApproval id={id} allowed={allowed} onDecided={onDecided} />
    </Expanding>
  )
}

/**
 * A device approval's actions where they can be on their way out. A button
 * that leaves may still have the keyboard's focus, so Approve and Decline ask
 * `allowed` as they are pressed, and without it do nothing.
 */
function GuardedApproval(props: {
  id: string
  allowed: () => boolean
  onDecided: () => void
}): React.ReactElement {
  const { id, onDecided } = props
  const allowed = useStableCallback(props.allowed)
  const controller = useContext(DeviceApprovalContext)
  const guarded = useMemo((): DeviceApprovals | undefined => {
    if (controller == null) return undefined
    const decide: DeviceApprovals['decide'] = async (which, decision) => {
      // Rejected, not resolved: nothing was decided, so nobody is told.
      if (!allowed()) throw new Error('No longer open to an answer')
      await controller.decide(which, decision)
    }
    // The same controller in all else.
    return Object.create(controller, {
      decide: { value: decide }
    }) as DeviceApprovals
  }, [allowed, controller])
  return (
    <DeviceApprovalContext.Provider value={guarded}>
      <DeviceApprovalActions id={id} onDecided={onDecided} />
    </DeviceApprovalContext.Provider>
  )
}

/** Whether `DeviceApprovalActions` shows words alone for `id`, and no button. */
function wordsAlone(state: ApprovalState, id: string): boolean {
  if (!state.settled) return true
  return state.ready
    ? !state.links.some(link => link.id === id)
    : state.readError == null
}

/**
 * For an `Expanding open resize` that holds words alone, whose line count can
 * change. At rest it stands at the height its words had, and on a phone Yoga
 * lays a text in a view of a set height out no taller than that, unless the
 * view scrolls: longer words would be cut off there, and never ease to their
 * own height. It clips, which would cut a button's shadow; a block with a
 * button needs none of this, as the button makes it grow. A browser bounds no
 * text.
 */
function roomToGrow(): ViewStyle | undefined {
  return Platform.OS === 'web' ? undefined : { overflow: 'scroll' }
}

/**
 * What a notification's state is, in a word or two. Somebody being added to
 * a group needed nobody's approval: it is new until opened, then added.
 */
function statusLine(item: Notification, mode: Mode): string {
  if (item.type === CHAT_DEVICE_APPROVAL && item.status === 'accepted')
    return 'Approved'
  if (item.type === 'grant') return item.viewed ? 'Added' : 'New'
  if (isReminder(item)) return 'Reminder'
  if (isUmpireNotice(item.type))
    return item.type === UMPIRE_MISSING_SLOTS
      ? lstrings.umpire_notice_missing_slots
      : item.type === UMPIRE_SIGN_UP
        ? lstrings.umpire_notice_sign_up
        : lstrings.umpire_notice_withdraw
  if (item.status === 'applied')
    return item.canReject === true && item.rejectUntil != null
      ? `You can reject this until ${inviteDate(item.rejectUntil)}.`
      : `Added on ${inviteDate(item.sentAt)}.`
  if (item.status === 'pending')
    return mode === 'sent' ? 'Awaiting approval' : 'Needs your approval'
  return item.status[0].toUpperCase() + item.status.slice(1)
}

interface DetailProps {
  client: TeamStationClient
  id: string
  onChanged: (
    replacementId?: string,
    completion?: { gameId?: string; source?: GroupRef; notice: string }
  ) => void
  /** A reminder's Upload: opens its game on the Videos tab. */
  onUpload?: (gameId: string) => void
}

/** A different route owns a different cache and decision state. */
export function NotificationDetailScreen(
  props: DetailProps
): React.ReactElement {
  return <NotificationDetail key={props.id} {...props} />
}

function NotificationDetail({
  client,
  id,
  onChanged,
  onUpload
}: DetailProps): React.ReactElement {
  const styles = getStyles(useTheme())
  const ms = useNoticeMs()
  const { state: approvals } = useDeviceApprovals()
  const [item, setItem] = useState<Notification | undefined>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [readUnavailable, setReadUnavailable] = useState(false)
  /** The group just left from here, said once it is done. */
  const [left, setLeft] = useState<string | undefined>()
  const begin = useLatestRequest()
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const resendKey = useRef<{ id: string; key: string } | undefined>(undefined)
  const load = useCallback(async (): Promise<void> => {
    const current = begin()
    try {
      const found = await client.notification(id)
      if (!current()) return
      setItem(found)
      setError('')
      setReadUnavailable(false)
    } catch (error) {
      if (!current()) return
      if (accessRefused(error)) setItem(undefined)
      setReadUnavailable(true)
      setError(
        error instanceof Error
          ? error.message
          : 'This invitation could not load. Retry.'
      )
    }
  }, [client, id, begin])
  useNoticedRead(load)
  // The person's bell says when what Notifications lists changed.
  useUserTopic('badge', load, undefined, { readNow: false })
  useEffect(() => {
    if (approvals.revision > 0) load().catch(() => undefined)
  }, [load, approvals.revision])
  useEffect(() => {
    client.viewNotification(id).catch(() => undefined)
  }, [client, id])
  // An error that is open stays until the answer, as on the list; once one is
  // taken, the read that follows it closes the error or changes its words.
  const decide = async (
    action: 'accept' | 'decline' | 'withdraw' | 'resend'
  ): Promise<void> => {
    if (busy || readUnavailable || item?.requestId !== id) return
    setBusy(true)
    try {
      if (action === 'resend' && resendKey.current?.id !== id)
        resendKey.current = {
          id,
          key: `resend-${Date.now()}-${Math.random().toString(36).slice(2)}`
        }
      const key = action === 'resend' ? resendKey.current?.key : undefined
      const result =
        item?.type === 'game'
          ? await client.decideGameRequest(id, action, key)
          : await client.decideRelationship(id, action, key)
      if (!mounted.current) return
      if (action === 'resend') {
        resendKey.current = undefined
        setError('')
        onChanged(
          result.id,
          result.status !== 'accepted'
            ? undefined
            : {
                ...('gameId' in result && result.gameId != null
                  ? { gameId: result.gameId }
                  : {}),
                ...('source' in result ? { source: result.source } : {}),
                notice:
                  result.notice ??
                  (item.type === 'game' ? 'Game saved' : 'Connection saved')
              }
        )
      } else {
        await load()
        if (mounted.current) onChanged()
      }
    } catch (error) {
      if (mounted.current)
        setError(
          error instanceof Error
            ? error.message
            : 'The invitation could not be updated. Retry.'
        )
    } finally {
      if (mounted.current) setBusy(false)
    }
  }
  /** Leaves the team, division or league somebody was added to. */
  const leave = useStableCallback(async (): Promise<void> => {
    const group = item?.leave
    if (busy || group == null) return
    setBusy(true)
    try {
      await client.leaveGroup(group.kind, group.id)
      if (!mounted.current) return
      setLeft(group.name)
      await load()
      if (mounted.current) onChanged()
    } catch (error) {
      if (mounted.current)
        setError(
          error instanceof Error ? error.message : 'You could not leave. Retry.'
        )
    } finally {
      if (mounted.current) setBusy(false)
    }
  })
  // A button on its way out may still have the keyboard's focus: each press
  // asks what the notice allows now, not what it allowed when it was drawn.
  const answer = useStableCallback(
    (action: 'accept' | 'decline' | 'withdraw' | 'resend'): void => {
      const allowed =
        action === 'withdraw'
          ? item?.canWithdraw
          : action === 'resend'
            ? item?.canResend
            : item?.canAct
      if (allowed === true) decide(action).catch(() => undefined)
    }
  )
  const approvable = useStableCallback(
    (): boolean => item?.canAct === true && !readUnavailable
  )
  const retry = useStableCallback((): void => {
    if (error !== '') load().catch(() => undefined)
  })
  const word =
    item == null
      ? ''
      : item.type === CHAT_DEVICE_APPROVAL
        ? statusLine(item, 'pending')
        : item.type === 'grant'
          ? 'Added'
          : item.status[0].toUpperCase() + item.status.slice(1)
  const status = (
    <StateCrossFade id={word}>
      <Text style={styles.status}>{word}</Text>
    </StateCrossFade>
  )
  return (
    <Screen>
      <Card style={styles.card}>
        {/* No eased height around the notice: it would follow its parts a
            few frames late, and cut off its last button meanwhile. */}
        <View>
          <Expanding
            testID="invitation-loading"
            open={item == null}
            ms={ms}
            gentle
          >
            <Text style={styles.hint}>Loading invitation…</Text>
          </Expanding>
          <Expanding
            testID="notice"
            open={item != null}
            ms={ms}
            gentle
            style={item == null && NO_PRESS}
          >
            {item == null ? null : item.type === CHAT_DEVICE_APPROVAL ? (
              <View style={styles.card}>
                <Text style={styles.hint}>{inviteDate(item.sentAt)}</Text>
                <Text style={styles.title}>{item.title}</Text>
                <Text style={styles.hint}>{item.description}</Text>
                {status}
                <NoticePart
                  testID="notice-approval"
                  resize
                  wordsAlone={wordsAlone(approvals, item.requestId)}
                  open={item.canAct && !readUnavailable}
                >
                  <GuardedApproval
                    id={item.requestId}
                    allowed={approvable}
                    onDecided={() => {
                      load().catch(() => undefined)
                      onChanged()
                    }}
                  />
                </NoticePart>
              </View>
            ) : isReminder(item) ? (
              <View style={styles.card}>
                <Text style={styles.hint}>{inviteDate(item.sentAt)}</Text>
                <Text style={styles.title}>{item.title}</Text>
                <Text style={styles.hint}>{item.description}</Text>
                <Text style={styles.status}>Reminder</Text>
                {item.gameId != null && (
                  <Button
                    label="Upload"
                    onPress={() => {
                      if (item.gameId != null) onUpload?.(item.gameId)
                    }}
                  />
                )}
              </View>
            ) : (
              <View style={styles.card}>
                <Text style={styles.hint}>{inviteDate(item.sentAt)}</Text>
                <Text style={styles.title}>{item.title}</Text>
                <Text style={styles.hint}>{item.description}</Text>
                <NoticePart testID="notice-saved" open={readUnavailable}>
                  <Text style={styles.hint}>
                    Showing the saved invitation. Refresh before responding.
                  </Text>
                </NoticePart>
                {status}
                <NoticePart testID="notice-leave" open={item.leave != null}>
                  <Button
                    label={`Leave ${item.leave?.name ?? ''}`}
                    kind="secondary"
                    busy={busy}
                    onPress={() => {
                      leave().catch(() => undefined)
                    }}
                  />
                </NoticePart>
                <NoticePart testID="notice-left" open={left != null}>
                  <Text style={styles.hint}>You left {left}.</Text>
                </NoticePart>
                <NoticePart
                  testID="notice-until"
                  open={item.status === 'pending'}
                >
                  <Text style={styles.hint}>
                    Valid until {inviteDate(item.expiresAt)}. Opening this
                    invitation does not approve it.
                  </Text>
                </NoticePart>
                <NoticePart testID="notice-answers" open={item.canAct}>
                  <Button
                    label="Accept invitation"
                    busy={busy}
                    disabled={readUnavailable}
                    onPress={() => {
                      answer('accept')
                    }}
                  />
                  <Button
                    label="Decline invitation"
                    kind="secondary"
                    disabled={busy || readUnavailable}
                    onPress={() => {
                      answer('decline')
                    }}
                  />
                </NoticePart>
                <NoticePart testID="notice-withdraw" open={item.canWithdraw}>
                  <Button
                    label="Withdraw invitation"
                    kind="secondary"
                    disabled={busy || readUnavailable}
                    onPress={() => {
                      answer('withdraw')
                    }}
                  />
                </NoticePart>
                <NoticePart testID="notice-resend" open={item.canResend}>
                  <Button
                    label="Submit again"
                    kind="secondary"
                    disabled={busy || readUnavailable}
                    onPress={() => {
                      answer('resend')
                    }}
                  />
                </NoticePart>
              </View>
            )}
          </Expanding>
        </View>
        <NoticePart testID="notice-error" open={error !== ''}>
          <ErrorWords>{error}</ErrorWords>
          <Button label="Retry invitation" kind="secondary" onPress={retry} />
        </NoticePart>
      </Card>
    </Screen>
  )
}

/**
 * How long anything on a single notice takes to open or to close: one time for
 * all, eased in and out, so that what opens as something else closes moves
 * what is below one way, and no button at a part's end is cut off at once.
 */
function useNoticeMs(): number {
  return useStateMotion().reducedMotion ? REDUCED_MS : MOVE_MS
}

/**
 * A part of a single notice that comes and goes: it grows open and collapses
 * with the card's gap above it, shows what it last showed as it leaves, and
 * takes no press from then on.
 */
function NoticePart(props: {
  testID: string
  open: boolean
  /** Whether a change of its own height eases too. */
  resize?: boolean
  /** With `resize`, whether it holds no button now: see `roomToGrow`. */
  wordsAlone?: boolean
  children: React.ReactNode
}): React.ReactElement {
  const { testID, open, resize, wordsAlone = false, children } = props
  const ms = useNoticeMs()
  const theme = useTheme()
  const styles = getStyles(theme)
  return (
    <Expanding
      testID={testID}
      open={open}
      ms={ms}
      gentle
      resize={resize}
      gap={theme.rem(CARD_GAP_REM)}
      style={[!open && NO_PRESS, wordsAlone && roomToGrow()]}
    >
      <View style={styles.card}>{children}</View>
    </Expanding>
  )
}

/**
 * What an error says. Other words fade in over the last ones, and the change
 * in their height eases, so the Retry below them moves with it: in and out, as
 * a single notice's saved line above it opens.
 */
function ErrorWords(props: { children: string }): React.ReactElement {
  const { children: words } = props
  const styles = getStyles(useTheme())
  return (
    <Expanding testID="error-words" open resize="gentle" style={roomToGrow()}>
      <StateCrossFade id={words}>
        <Text accessibilityRole="alert" style={styles.error}>
          {words}
        </Text>
      </StateCrossFade>
    </Expanding>
  )
}

/** The space between the lines and buttons of a card. */
const CARD_GAP_REM = 0.75

const getStyles = cacheStyles((theme: Theme) => ({
  page: { gap: theme.rem(1) },
  /** Less the gap below its last card. */
  list: { marginBottom: -theme.rem(1) },
  /** What `list` takes back, so that the end stands clear of the tab bar. */
  end: { paddingBottom: theme.rem(1) },
  /** As high as `PagedListEnd` with its spinner, which is 20 points. */
  endAtRest: { height: 20 + 2 * theme.rem(theme.spaceMdRem) },
  title: {
    fontSize: theme.rem(1.5),
    color: theme.primaryTextColor,
    fontFamily: theme.semiBoldTextFont
  },
  name: {
    fontSize: theme.rem(1.125),
    color: theme.primaryTextColor,
    fontFamily: theme.semiBoldTextFont
  },
  hint: {
    fontSize: theme.rem(0.875),
    lineHeight: theme.rem(1.35),
    color: theme.secondaryTextColor,
    fontFamily: theme.regularTextFont
  },
  status: {
    fontSize: theme.rem(0.875),
    color: theme.primaryTextColor,
    fontFamily: theme.semiBoldTextFont
  },
  error: {
    fontSize: theme.rem(0.875),
    color: theme.dangerColor,
    fontFamily: theme.regularTextFont
  },
  tabs: {
    flexDirection: 'row' as const,
    flexWrap: 'wrap' as const,
    gap: theme.rem(0.5)
  },
  card: { gap: theme.rem(CARD_GAP_REM) },
  cardBody: { gap: theme.rem(CARD_GAP_REM) }
}))

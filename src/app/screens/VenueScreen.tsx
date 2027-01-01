import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import {
  ActivityIndicator,
  Platform,
  Pressable,
  type ScrollView,
  type StyleProp,
  StyleSheet,
  Switch,
  Text,
  View,
  type ViewStyle
} from 'react-native'
import Animated, {
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

import type { AccountPicture } from '../../common/accountSettings'
import type { TeamStationClient } from '../../common/api'
import type { TimedBlackout } from '../../common/blackouts'
import { HttpError } from '../../common/errors'
import {
  actingUse,
  byLeagueName,
  FIELD_SIZES,
  type FieldSize,
  fieldSizeLabel,
  keptUses,
  MAX_SIZE_SWITCH_MINUTES,
  SIZE_SWITCH_RANGE,
  sizesLabel,
  type VenueClaim,
  type VenueDetail,
  type VenueField,
  type VenueUse,
  withUse
} from '../../common/venues'
import { weeklyWindow, type WindowPeriod } from '../../common/windowPeriods'
import {
  Badge,
  Button,
  Card,
  Emblem,
  ListCard,
  Screen,
  StepHeader,
  stepNumbers,
  TextField
} from '../components'
import { ActionList, ActionRow, CardThemeScope } from '../components/ActionRow'
import { BlackoutDatesEditor } from '../components/BlackoutDatesEditor'
import { CachedPicture } from '../components/CachedPicture'
import { CancelAction } from '../components/CancelAction'
import { CheckRow } from '../components/CheckRow'
import { ChoiceSheet } from '../components/ChoiceSheet'
import { DangerText } from '../components/DangerText'
import { DateWindowsEditor } from '../components/DateWindowsEditor'
import { EasedHolds } from '../components/EasedHolds'
import { InPlaceFade } from '../components/InPlaceFade'
import {
  dateArrangement,
  Moved,
  MoveScope,
  useErrorLine,
  useMoved
} from '../components/Moved'
import { DIALOG_ROOM_REM, PickerDialog } from '../components/PickerDialog'
import { PinMap } from '../components/PinMap'
import { PlacePhoto } from '../components/PlacePhoto'
import {
  CROSS_FADE_MS,
  FADE_EASE,
  FADE_IN,
  FADE_OUT,
  useMovedTransition,
  useReorderedRows
} from '../components/presenceMotion'
import { Reveal, useLeaving } from '../components/Reveal'
import { scrollPageToKeyboard } from '../components/revealAboveKeyboard'
import { useSceneReveals } from '../components/sceneShown'
import { SettingChoiceRow } from '../components/settings/SettingChoiceRow'
import { SettingToggleRow } from '../components/settings/SettingToggleRow'
import { useConfirmedAction } from '../components/useConfirmedAction'
import { useMotionPreference } from '../components/useMotionPreference'
import { useLatestRequest } from '../hooks/useLatestRequest'
import { useLatestSave } from '../hooks/useLatestSave'
import { openEventDirections } from '../platform/eventDirections'
import { pickAccountPhoto } from '../platform/pickAccountPhoto'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'

const APPROVAL_DATE = new Intl.DateTimeFormat('en', {
  month: 'short',
  day: 'numeric',
  year: 'numeric'
})

/**
 * When a pending claim is approved by itself: its date, which reads the same
 * whatever the viewer's clock says.
 */
export function approvalLabel(approvesAt: string): string {
  return `approved automatically on ${APPROVAL_DATE.format(new Date(approvesAt))}`
}

/** A change of the venue's own settings, as `updateVenue` takes it. */
type VenueChange = Partial<{
  defaultWindows: WindowPeriod[]
  defaultBlackouts: string[]
  defaultTimedBlackouts: TimedBlackout[]
  photo: AccountPicture
  sizeSwitchMinutes: number
}>

/**
 * The parts of the venue its settings writes set: their answers set only
 * these, and a claim's, a field's or a load's only the rest.
 */
const SETTINGS: ReadonlyArray<keyof VenueDetail> = [
  'defaultWindows',
  'defaultHours',
  'defaultBlackouts',
  'defaultTimedBlackouts',
  'photoUrl',
  'photoLargeUrl',
  'sizeSwitchMinutes'
]

/** The venue with a change of its settings made; a photo shows once saved. */
function withSettings(venue: VenueDetail, change: VenueChange): VenueDetail {
  const { photo, ...shown } = change
  return { ...venue, ...shown }
}

/** What the page calls each part of a change of the venue's settings. */
const CHANGE_NAMES: Record<keyof VenueChange, string> = {
  defaultWindows: 'default hours',
  defaultBlackouts: 'blackout dates',
  defaultTimedBlackouts: 'blackout dates',
  photo: 'photo',
  sizeSwitchMinutes: 'size switch time'
}

/** Those names, for the parts a change holds, but for the minutes a dialog waits on. */
function changeNames(change: VenueChange | null, waitedOn: boolean): string[] {
  const keys = Object.keys(change ?? {}) as Array<keyof VenueChange>
  return keys
    .filter(key => !waitedOn || key !== 'sizeSwitchMinutes')
    .map(key => CHANGE_NAMES[key])
}

/** What Size switch time says when its minutes waited behind a refused change. */
const SWITCH_DROPPED =
  'The size switch time was not saved, as another change was refused. Save it again.'

/** What a failed write says. */
function failureText(failure: unknown): string {
  return failure instanceof Error && failure.message !== ''
    ? failure.message
    : 'That could not be saved. Try again.'
}

/** Approve, in the success colour of the card it sits on. */
function ApproveButton(
  props: Omit<React.ComponentProps<typeof Button>, 'kind' | 'textColor'>
): React.ReactElement {
  const theme = useTheme()
  return <Button {...props} kind="text" small textColor={theme.successColor} />
}

/**
 * A section of the page that comes and goes, growing and shrinking what is
 * below it along. `above` names the sections and rows shown over it, which
 * move it while they only fade; with none, its parts move themselves
 * (`Moved`), as the date editors' do. `followsDates`, it is below those, whose
 * cards and lines move it too.
 */
function Section({
  shown,
  above,
  appear,
  onGone,
  followsDates = false,
  children
}: {
  shown: boolean
  above?: string
  appear?: boolean
  onGone?: () => void
  followsDates?: boolean
  children: React.ReactNode
}): React.ReactElement {
  const theme = useTheme()
  const moved = useMovedTransition(above ?? '')
  const byDates = useMoved()
  return (
    <Reveal
      shown={shown}
      appear={appear}
      onGone={onGone}
      gapBefore={theme.rem(1)}
      layout={
        above == null
          ? undefined
          : (moved ?? (followsDates ? byDates : undefined))
      }
    >
      {children}
    </Reveal>
  )
}

const itself = (key: string): string => key

/**
 * A `Section` whose own height changes with `version`, in a render that may
 * move it as well. With Reduce Motion on, the web would fade it out squashed
 * to its new height, and cut the rows a shorter card no longer holds, so there
 * each version is a section of its own: the old one fades out where it stood
 * as the new one fades in.
 */
function ResizedSection({
  shown,
  above,
  version,
  followsDates,
  children
}: {
  shown: boolean
  above: string
  version: string
  followsDates?: boolean
  children: React.ReactNode
}): React.ReactElement {
  const reduced = useMotionPreference(true)
  const made = reduced && Platform.OS === 'web' ? version : ''
  const items = useMemo(() => [made], [made])
  const { entries, gone } = useLeaving(items, itself)
  return (
    <>
      {entries.map(entry => (
        <Section
          key={entry.key}
          shown={shown && entry.shown}
          above={above}
          followsDates={followsDates}
          appear={entry.fresh}
          onGone={() => {
            gone(entry.key)
          }}
        >
          {children}
        </Section>
      ))}
    </>
  )
}

/**
 * A section always on the page, moved by what comes and goes above it, the
 * date editors' cards and lines among them.
 */
function StandingSection({
  above,
  style,
  children
}: {
  above: string
  style?: StyleProp<ViewStyle>
  children: React.ReactNode
}): React.ReactElement {
  const moved = useMovedTransition(above)
  const byDates = useMoved()
  return (
    <Animated.View layout={moved ?? byDates} style={style}>
      {children}
    </Animated.View>
  )
}

/**
 * The rows of one card, each growing in as it joins, collapsing out as it
 * goes, and sliding to its place as the rows that stay change theirs.
 */
function useCardRows<Row>(
  items: readonly Row[],
  keyOf: (item: Row) => string,
  draw: (item: Row) => React.ReactElement | null,
  /** The rows hold no `Reveal`, so each eases a change of its own height. */
  resizes = false
): React.ReactElement[] {
  const { entries, gone } = useLeaving(items, keyOf)
  const order = entries
    .filter(entry => entry.shown)
    .map(entry => entry.key)
    .join(' ')
  const moved = useMovedTransition(order)
  // Nothing is dragged here: every new order is the venue's own.
  const dropped = useRef(false)
  const { rows, layout } = useReorderedRows(entries, dropped)
  return rows.map(({ key, item, shown, fresh }) => (
    <Reveal
      key={key}
      shown={shown}
      appear={fresh}
      resizes={resizes}
      layout={moved ?? layout}
      onGone={() => {
        gone(key)
      }}
    >
      {draw(item)}
    </Reveal>
  ))
}

type UseRow = 'league' | 'switch'
const useRowKey = (row: UseRow): string => row

/** How the acting league uses the venue: which league, and the venue's one switch. */
function UseCard({
  league,
  toggle
}: {
  /** The League row, for a person who chooses among several. */
  league: React.ReactElement | null
  /** The venue's switch, while it has no more than one field. */
  toggle: React.ReactElement | null
}): React.ReactElement {
  const choosing = league != null
  const toggling = toggle != null
  const items = useMemo(() => {
    const rows: UseRow[] = []
    if (choosing) rows.push('league')
    if (toggling) rows.push('switch')
    return rows
  }, [choosing, toggling])
  const rows = useCardRows(items, useRowKey, row =>
    row === 'league' ? league : toggle
  )
  return (
    <CardThemeScope>
      <ListCard>{rows}</ListCard>
    </CardThemeScope>
  )
}

/**
 * A card of the venue's rows. A row whose words or end change, by `look`,
 * crosses to the new ones where it stands.
 */
function RowsCard<Row>({
  items,
  keyOf,
  look,
  draw
}: {
  /** The same array while the rows are the same. */
  items: readonly Row[]
  keyOf: (item: Row) => string
  look: (item: Row) => string
  draw: (item: Row) => React.ReactElement | null
}): React.ReactElement {
  const rows = useCardRows(
    items,
    keyOf,
    item => <InPlaceFade id={look(item)}>{draw(item)}</InPlaceFade>,
    true
  )
  return <ActionList bounded>{rows}</ActionList>
}

/** A row's `look`: its title, its detail and what its end is. */
const rowLook = (title: string, detail: string, end = ''): string =>
  [title, detail, end].join('\n')

/** One of the Owners card's rows: an owner, or a claim still pending. */
interface OwnerRow {
  claimId: string
  name: string
  detail: string
  owner: boolean
}
const ownerKey = (row: OwnerRow): string => row.claimId
const claimKey = (item: VenueClaim): string => item.id
const claimDetail = (item: VenueClaim): string =>
  `${item.kind === 'claim' ? 'Claim' : 'Request to co-own'} · ${approvalLabel(item.approvesAt)}`

/** The claims the person may decide, and the rows of the Owners card. */
function claimRows(detail: VenueDetail | undefined): {
  decidable: VenueClaim[]
  pendingMine: VenueClaim[]
  owners: OwnerRow[]
} {
  if (detail == null) return { decidable: [], pendingMine: [], owners: [] }
  const { claims, rights } = detail
  const decides = (item: VenueClaim): boolean =>
    rights.decidableClaimIds.includes(item.id)
  const pendingMine = claims.filter(
    item =>
      item.status === 'pending' &&
      rights.leaveClaimIds.includes(item.id) &&
      !decides(item)
  )
  return {
    decidable: claims.filter(decides),
    pendingMine,
    owners: [
      ...detail.owners.map(owner => ({
        claimId: owner.claimId,
        name: owner.name,
        detail: 'Owner',
        owner: true
      })),
      ...pendingMine.map(item => ({
        claimId: item.id,
        name: item.leagueName,
        detail: `${item.kind === 'claim' ? 'Claim' : 'Request'} pending · ${approvalLabel(item.approvesAt)}`,
        owner: false
      }))
    ]
  }
}

/** The Fields card's last row, for an editor. */
const ADD = 'add'
const fieldKey = (item: VenueField | typeof ADD): string =>
  item === ADD ? ADD : item.id

/** The venue's fields, and for an editor the row that adds one. */
function FieldsCard({
  fields,
  end,
  row,
  add
}: {
  fields: VenueField[]
  /** What each row ends in, by name. */
  end: string
  row: (field: VenueField) => React.ReactElement
  add: React.ReactElement | null
}): React.ReactElement {
  const adds = add != null
  const items = useMemo<Array<VenueField | typeof ADD>>(
    () => (adds ? [...fields, ADD] : fields),
    [adds, fields]
  )
  return (
    <RowsCard
      items={items}
      keyOf={fieldKey}
      look={item =>
        item === ADD ? ADD : rowLook(item.name, sizesLabel(item.sizes), end)
      }
      draw={item => (item === ADD ? add : row(item))}
    />
  )
}

/** Each field's use by the league the screen acts for. */
interface FieldUse {
  /** Whether it uses each field, by the field's id. */
  on: ReadonlyMap<string, boolean>
  /** Whether the switches are held, as a use saves. */
  held: boolean
}
const FieldUseContext = createContext<FieldUse | null>(null)

/** Tells the field switches in it their state (`FieldSwitch`). */
function FieldUses({
  fields,
  usedIds,
  held,
  children
}: {
  fields: VenueField[]
  /** The fields used; null while the rows have no switch. */
  usedIds: string[] | null
  held: boolean
  children: React.ReactNode
}): React.ReactElement {
  const use = useMemo(() => {
    if (usedIds == null) return null
    const used = new Set(usedIds)
    return { on: new Map(fields.map(({ id }) => [id, used.has(id)])), held }
  }, [fields, usedIds, held])
  return (
    <FieldUseContext.Provider value={use}>{children}</FieldUseContext.Provider>
  )
}

/**
 * A field's use switch. Its row hands new children to its `InPlaceFade` a
 * commit late, and a phone's switch still given its old value in the commit
 * its press makes is sent back before it goes on: so it reads its value from
 * a context, which reaches it in that first commit. One whose field or
 * switches have gone keeps what it last read, as it fades out.
 */
function FieldSwitch({
  field,
  onChange
}: {
  field: { id: string; name: string }
  onChange: (on: boolean) => void
}): React.ReactElement {
  const use = useContext(FieldUseContext)
  const last = useRef({ on: false, held: true })
  const on = use?.on.get(field.id)
  if (use != null && on != null) last.current = { on, held: use.held }
  return (
    <Switch
      accessibilityLabel={`Use ${field.name} for scheduling`}
      value={last.current.on}
      disabled={last.current.held}
      onValueChange={onChange}
    />
  )
}

/** How long a photo that never answers is waited for. */
const PHOTO_WAIT_MS = 10000

/**
 * The hero's photo. A new one takes the tile's place once it can be drawn,
 * so the two cross with nothing blank between; until then the tile stays as
 * it was. One that will not load, or has not in time, gives the tile its
 * mark, and is not asked for again while nothing has changed: its picture
 * stays, out of sight, and crosses with the mark once it can be drawn, as
 * when a phone back on the network has its file.
 */
function HeroPhoto({
  uri,
  ...props
}: React.ComponentProps<typeof PlacePhoto>): React.ReactElement {
  const [shown, setShown] = useState({ uri, drawn: true })
  if (uri == null && shown.uri != null) setShown({ uri, drawn: true })
  const fresh = uri != null && uri !== shown.uri
  const waiting = fresh || (uri != null && !shown.drawn)
  // The same element through the screen's renders, each of which would
  // otherwise start its load again.
  const next = useMemo(
    () =>
      waiting ? (
        <CachedPicture
          key={uri}
          uri={uri}
          style={StyleSheet.absoluteFill}
          onSettled={drawn => {
            setShown({ uri, drawn })
          }}
        />
      ) : null,
    [waiting, uri]
  )
  useEffect(() => {
    if (!fresh) return
    const timer = setTimeout(() => {
      setShown({ uri, drawn: false })
    }, PHOTO_WAIT_MS)
    return () => {
      clearTimeout(timer)
    }
  }, [fresh, uri])
  return (
    <View>
      <InPlaceFade
        id={`${shown.uri ?? ''} ${shown.drawn} ${props.onChangePhoto != null}`}
      >
        <PlacePhoto {...props} uri={shown.uri} broken={!shown.drawn} />
      </InPlaceFade>
      {next != null && (
        <View
          testID="next-photo"
          aria-hidden
          style={[StyleSheet.absoluteFill, UNSEEN]}
        >
          {next}
        </View>
      )}
    </View>
  )
}
const UNSEEN = { opacity: 0, pointerEvents: 'none' as const }

type Scroller = React.ComponentRef<typeof ScrollView>

/** How long after a refusal is drawn, or last grew, it has grown in. */
const GROWN_MS = 300
const STILL_MS = 100

/** With Reduce Motion, a dialog's way out of sight to scroll, and back. */
const DIP_OUT = {
  duration: 120,
  easing: FADE_EASE,
  // Asked of it only with that setting on, which would skip it.
  reduceMotion: ReduceMotion.Never
}
const DIP_BACK = { ...DIP_OUT, duration: 160 }

/** Where a view stands in the window. */
async function placeOf(
  view: Pick<React.ComponentRef<typeof View>, 'measureInWindow'>
): Promise<{ top: number; bottom: number }> {
  return await new Promise(resolve => {
    view.measureInWindow((_x, top, _width, height) => {
      resolve({ top, bottom: top + height })
    })
  })
}

/**
 * A dialog that waits on its own write: refused, it says why over its actions
 * until it is tried again. The dialog is centered, so what is above the words
 * moves as well as what is below them. In a window too short for it all, it
 * then scrolls to the words and the action, unless both can be seen. With
 * Reduce Motion it does so out of sight, and once refused it keeps the words'
 * room while it is tried again: closing up at once, it would cut what is
 * still on show. The next answer takes the room of its own words.
 */
function AskingSheet({
  refusal,
  scroller,
  action,
  onCancel,
  children
}: {
  /** Why the last try was refused; empty for none. */
  refusal: string
  /** The scroll view of the dialog it is in. */
  scroller: React.RefObject<Scroller | null>
  /** The button that sends the write. */
  action: React.ReactNode
  onCancel: () => void
  children: React.ReactNode
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const reduced = useMotionPreference(true)
  const dialogRoom = theme.rem(DIALOG_ROOM_REM)
  const refused = refusal !== ''
  const words = useRef<React.ComponentRef<typeof View>>(null)
  const pressed = useRef<React.ComponentRef<typeof View>>(null)
  const sheet = useRef<React.ComponentRef<typeof View>>(null)
  // The room the words have taken, their gap included.
  const room = useRef(0)
  // What the lines around the words last moved for: another refusal, which may
  // take more room, and not the words going while their room is kept.
  const told = useRef('')
  if (refused) told.current = refusal
  const above = refused || reduced ? told.current : ''
  const dip = useSharedValue(1)
  const dipped = useAnimatedStyle(() => ({ opacity: dip.value }))
  const land = useCallback(
    (y: number) => {
      scroller.current?.scrollTo({ y, animated: false })
      dip.value = withTiming(1, DIP_BACK)
    },
    [scroller, dip]
  )
  // Set while a refusal just drawn has still to be brought into view.
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const bring = useCallback(async () => {
    timer.current = undefined
    const [view, top, foot, all] = [scroller, words, pressed, sheet].map(
      each => each.current
    )
    if (view == null || top == null || foot == null || all == null) return
    const [scrolls, message, button, whole] = await Promise.all(
      [view, top, foot, all].map(placeOf)
    )
    // The scroller holds the dialog's own room, which stays clear.
    const seen = {
      top: scrolls.top + dialogRoom,
      bottom: scrolls.bottom - dialogRoom
    }
    // A point of rounding is not a cut.
    if (message.top >= seen.top - 1 && button.bottom <= seen.bottom + 1) return
    // To its end, or as far as leaves the words' first line in view.
    const height = seen.bottom - seen.top
    const y = Math.min(
      message.top - whole.top,
      Math.max(0, whole.bottom - whole.top - height)
    )
    if (reduced)
      dip.value = withTiming(0, DIP_OUT, done => {
        if (done === true) scheduleOnRN(land, y)
      })
    else scroller.current?.scrollTo({ y, animated: true })
  }, [scroller, reduced, dip, land, dialogRoom])
  const wait = useCallback(
    (ms: number) => {
      clearTimeout(timer.current)
      timer.current = setTimeout(() => {
        bring().catch(() => undefined)
      }, ms)
    },
    [bring]
  )
  useEffect(() => {
    if (!refused) return
    // With Reduce Motion on, the words are at their height already, but the
    // button is drawn at its old place until its fade has taken it on.
    wait(reduced ? Math.max(GROWN_MS, CROSS_FADE_MS) : GROWN_MS)
    return () => {
      clearTimeout(timer.current)
      timer.current = undefined
    }
  }, [refused, reduced, wait])
  return (
    <Animated.View style={dipped}>
      <View
        ref={sheet}
        collapsable={false}
        style={styles.sheet}
        onLayout={() => {
          // Growing still: once it stands.
          if (timer.current != null && !reduced) wait(STILL_MS)
        }}
      >
        <StandingSection above={above} style={styles.sheet}>
          {children}
        </StandingSection>
        <View
          testID="refusal-room"
          style={[
            styles.room,
            reduced && !refused && { minHeight: room.current }
          ]}
          onLayout={({ nativeEvent }) => {
            if (refused) room.current = nativeEvent.layout.height
          }}
        >
          <Reveal shown={refused} style={styles.why}>
            <View ref={words} collapsable={false}>
              <Text accessibilityRole="alert" style={styles.error}>
                {refusal}
              </Text>
            </View>
          </Reveal>
        </View>
        <StandingSection above={above} style={styles.sheet}>
          <View ref={pressed} collapsable={false}>
            {action}
          </View>
          <CancelAction onPress={onCancel} />
        </StandingSection>
      </View>
    </Animated.View>
  )
}

/**
 * A dialog's button that sends its write, crossing to its busy look. It is the
 * same element while it looks the same, so typing in the dialog, which makes
 * its `onPress` anew, gives the `InPlaceFade` nothing to draw.
 */
function SendButton({
  label,
  busy,
  disabled,
  onPress
}: {
  label: string
  busy: boolean
  disabled: boolean
  onPress: () => void
}): React.ReactElement {
  const pressed = useRef(onPress)
  pressed.current = onPress
  const button = useMemo(
    () => (
      <Button
        label={label}
        busy={busy}
        disabled={disabled}
        onPress={() => {
          pressed.current()
        }}
      />
    ),
    [label, busy, disabled]
  )
  return <InPlaceFade id={busy ? 'busy' : 'ready'}>{button}</InPlaceFade>
}

/** The venue (`Venue`), the buttons its writes hold eased as they are. */
export function VenueScreen(
  props: React.ComponentProps<typeof Venue>
): React.ReactElement {
  return (
    <EasedHolds>
      <Venue {...props} />
    </EasedHolds>
  )
}

/**
 * One venue: its photo, owners and fields, and what the person may do with
 * it. An owner edits it here; anyone else can claim it or ask to co-own it.
 * A league that does not own it can use it for scheduling, a Google place not
 * in the registry included: that registers it, and this same screen goes on
 * as the venue's. A write from the page that fails says so in the shell's
 * toast, one from a dialog in that dialog, and a save of the venue's own
 * settings under the hero.
 */
function Venue({
  client,
  venueId,
  placeId,
  leagueId,
  onOpenField,
  onClaimed,
  onUsed,
  onNotice,
  pickPhoto = pickAccountPhoto,
  openDirections = openEventDirections
}: {
  client: TeamStationClient
  venueId?: string
  placeId?: string
  /** The league the venue was opened from, which the screen acts for. */
  leagueId?: string
  /** Opens a field, for the league the venue acts for, when it acts for one. */
  onOpenField: (venueId: string, fieldId: string, leagueId?: string) => void
  /** A claim made a Google place a registry venue: open it by its own id. */
  onClaimed: (venueId: string) => void
  /**
   * A league's use registered the Google place the screen was opened as: open
   * it by its own id, for that league.
   */
  onUsed?: (venueId: string, leagueId: string) => void
  /**
   * The shell's notice over the page: a save or a claim that went through,
   * or, with the error tone, a write from the page that failed.
   */
  onNotice?: (message: string, tone?: 'error') => void
  pickPhoto?: typeof pickAccountPhoto
  openDirections?: typeof openEventDirections
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  // A refused save of the venue's settings, and apart from it a failed load,
  // which only the next answer clears.
  const [error, setError] = useState('')
  const [loadError, setLoadError] = useState('')
  // Set by claims, claim decisions and field adds; the settings' saves are
  // ordered by their queue and lock nothing.
  const [busy, setBusy] = useState(false)
  const [savingSwitch, setSavingSwitch] = useState(false)
  // A use switch's write, shown from the press: outside the settings' queue
  // and apart from `busy`, so nothing else on the screen waits on it.
  const [usingWrite, setUsingWrite] = useState<VenueUse | null>(null)
  // Each league's last use answer, laid over a load's, a claim's or a
  // Delete's answer to a request that went before it came.
  const [kept] = useState(keptUses)
  const [chosenLeague, setChosenLeague] = useState<string>()
  // A use of a venue with no field yet (a Google place, or one registered
  // without any), from the press until the venue has loaded with its field:
  // its switch reads on, and is held. `usedAt` is when that use answered, so
  // only a load that went after it ends the hold.
  const [startingUse, setStartingUse] = useState(false)
  const usedAt = useRef<number>(undefined)
  // The league such a use put in the address, opened from none: still the
  // person's own choice here, whose League row stays.
  const [carried, setCarried] = useState<string>()
  const routeLeague = leagueId === carried ? undefined : leagueId
  const [openedAsPlace] = useState(venueId == null)
  // Whether the place has its venue's id, from whichever of a use, a claim
  // or a load brought it first: a claim after that leaves the address alone.
  const registered = useRef(venueId != null)
  const address = useRef(venueId)
  address.current = venueId
  // The size switch time's save its open dialog waits on, by number; 0 for
  // none, and once the dialog is closed.
  const switchWrite = useRef(0)
  const switchWrites = useRef(0)
  const switchOpen = useRef(false)
  // Whether a claim is out. Read at the press: the button crossing to its
  // busy look still takes a key, and calls what it was last drawn with.
  const claiming = useRef(false)
  // Whether the page's error came while that dialog was over it: it stays to
  // be read until a save asked with the dialog closed.
  const unread = useRef(false)
  // Every write of the venue's own settings, one at a time.
  const venue = useLatestSave<VenueDetail, VenueChange>({
    keys: SETTINGS,
    apply: withSettings,
    send: async (change, record) =>
      await client.updateVenue(record.id ?? '', change),
    onSend: () => {
      if (!unread.current) setError('')
    },
    onAnswer: notice => {
      if (notice !== '') onNotice?.(notice)
    },
    onFailure: (failure, refused, dropped) => {
      const why = failureText(failure)
      // Said under one not read yet, not in its place.
      const tell = (message: string): void => {
        const kept = unread.current
        setError(was =>
          kept && was !== '' && was !== message ? `${was}\n${message}` : message
        )
      }
      if (!switchOpen.current) {
        tell(why)
        return
      }
      // Under the open dialog the page names what was lost, but for minutes
      // the dialog waits on, which it tells of itself.
      const asked = switchWrite.current !== 0
      const waits = asked && dropped != null && 'sizeSwitchMinutes' in dropped
      const withIt = changeNames(refused, asked && !waits)
      const others = new Set([...withIt, ...changeNames(dropped, waits)])
      if (asked) {
        switchWrite.current = 0
        setSavingSwitch(false)
        // Another change is at fault only for minutes that never went. Of
        // several refused together nothing says which was, so it gives the
        // reason it got.
        setSwitchRefusal(waits ? SWITCH_DROPPED : why)
      }
      if (others.size === 0) return
      tell(
        `Not saved: ${[...others].join(', ')}. ${withIt.length === 0 ? 'Another change was refused first.' : why}`
      )
      unread.current = true
    }
  })
  const { mark, outside, snapshot } = venue
  const save = async (change: VenueChange, notice: string): Promise<void> => {
    if (!switchOpen.current) unread.current = false
    await venue.save(change, notice)
  }
  const detail = venue.latest
  const errorLine = useErrorLine(error, detail != null)
  // A week's field low on the screen scrolls above a phone's keyboard.
  const page = useRef<React.ComponentRef<typeof ScrollView>>(null)
  const scrollToKeyboard = useMemo(() => scrollPageToKeyboard(page), [])
  const [revision, setRevision] = useState(0)
  // The sheet of leagues to claim for: once opened it stays drawn, hidden, so
  // it leaves along the path it came by.
  const [claimSheet, setClaimSheet] = useState<{
    title: string
    open: boolean
  }>()
  // Each dialog, once opened, stays drawn, hidden, so it fades out with what
  // it last held; each opening, by number, starts afresh.
  const openings = useRef(0)
  // Which opening of Add field is up; 0 while it is closed.
  const fieldOpening = useRef(0)
  const [fieldSheet, setFieldSheet] = useState<{
    opening: number
    open: boolean
  }>()
  const [fieldRefusal, setFieldRefusal] = useState('')
  const [switchTime, setSwitchTime] = useState<{
    opening: number
    open: boolean
  }>()
  const [switchRefusal, setSwitchRefusal] = useState('')
  const switchScroller = useRef<Scroller>(null)
  const begin = useLatestRequest()
  const confirm = useConfirmedAction(client, venueId ?? placeId ?? '')
  // A field's screen, pushed over this one, renames and resizes it.
  const reveals = useSceneReveals()
  useEffect(() => {
    const current = begin()
    setError('')
    // With the venue on show its failure stays until an answer replaces it.
    if (snapshot() == null) setLoadError('')
    const since = mark()
    const went = kept.stamp()
    const read =
      venueId != null
        ? client.venue(venueId)
        : client.venueForPlace(placeId ?? '')
    read.then(
      found => {
        if (!current()) return
        outside(kept.over(found, went), since)
        setLoadError('')
        if (found.id == null) return
        registered.current = true
        if (usedAt.current == null || went <= usedAt.current) return
        usedAt.current = undefined
        setStartingUse(false)
      },
      (failure: unknown) => {
        if (current())
          setLoadError(
            failure instanceof Error && failure.message !== ''
              ? failure.message
              : 'The venue could not load. Try again.'
          )
      }
    )
  }, [
    client,
    venueId,
    placeId,
    revision,
    reveals,
    begin,
    mark,
    outside,
    snapshot,
    kept
  ])
  const run = useCallback(
    async (
      write: () => Promise<VenueDetail>,
      done?: string,
      /** Takes what a failure says, for a dialog still open to say it. */
      refuse?: (message: string) => boolean
    ): Promise<VenueDetail | undefined> => {
      setBusy(true)
      setError('')
      const since = mark()
      const went = kept.stamp()
      try {
        const next = await write()
        outside(kept.over(next, went), since)
        if (done != null) onNotice?.(done)
        return next
      } catch (failure) {
        const message = failureText(failure)
        if (refuse?.(message) !== true) onNotice?.(message, 'error')
        return undefined
      } finally {
        setBusy(false)
      }
    },
    [mark, outside, onNotice, kept]
  )
  // The default hours as windows, the same array while the venue's are:
  // each week keeps its hours, and draws nothing, over the screen's renders.
  const savedWindows = detail?.defaultWindows
  const savedHours = detail?.defaultHours
  const defaultWindows = useMemo(
    () => savedWindows ?? weeklyWindow(savedHours ?? []),
    [savedWindows, savedHours]
  )
  const { decidable, pendingMine, owners } = useMemo(
    () => claimRows(detail),
    [detail]
  )
  const reload = (): void => {
    setRevision(value => value + 1)
  }
  // Drawn first whether or not the venue is here, so each part of the first
  // load fades out where it stands as the next takes its place. The key keeps
  // it one child: React takes a lone fragment without one apart.
  const arrival = (
    <React.Fragment key="arrival">
      <Reveal still appear shown={detail == null && loadError === ''}>
        <ActivityIndicator accessibilityLabel="Loading venue" />
      </Reveal>
      {detail == null && loadError !== '' && (
        <Animated.View
          entering={FADE_IN}
          exiting={FADE_OUT}
          style={styles.page}
        >
          <Text accessibilityRole="alert" style={styles.error}>
            {loadError}
          </Text>
          <Button label="Retry" onPress={reload} />
        </Animated.View>
      )}
    </React.Fragment>
  )
  // The loaded screen's own Screen, which keeps the scroll ref it mounted
  // with.
  if (detail == null) return <Screen scrollRef={page}>{arrival}</Screen>
  const { rights } = detail
  // A venue's last field cannot be deleted.
  const canDeleteFields = rights.canEdit && detail.fields.length > 1
  const id = detail.id
  // An owner sets the venue up in steps; anyone else sees the same sections
  // unnumbered.
  const shown: Array<'fields' | 'windows' | 'blackouts'> = []
  if (id != null) shown.push('fields')
  if (id != null && rights.canEdit) shown.push('windows', 'blackouts')
  const steps = stepNumbers(rights.owns ? shown : [])
  const claim = async (league: string): Promise<void> => {
    // By the venue as it is now: a claim answered since the button pressed
    // was drawn has taken its league off.
    const free = snapshot()?.rights.claimLeagues ?? []
    if (claiming.current || !free.some(({ id: each }) => each === league))
      return
    claiming.current = true
    const next = await run(
      async () =>
        id == null
          ? await client.claimPlace(detail.placeId, league)
          : await client.claimVenue(id, league),
      rights.canRequest
        ? 'Your request to co-own this venue was sent.'
        : 'Claimed. The claim is approved in 7 days, or sooner by a site administrator.'
    ).finally(() => {
      claiming.current = false
    })
    // Read as the answer comes: a use of the same place may have answered
    // since the press, and its address, which names its league, stays.
    if (next?.id == null || registered.current) return
    registered.current = true
    onClaimed(next.id)
  }
  // The league the screen acts for, and its use of the venue's live fields:
  // the venue's one switch on a venue with one, each field's on one with
  // more. A place not in the registry and a venue with no field have the one
  // switch too, which gives them their Main field.
  const acting = actingUse(detail.uses, routeLeague, chosenLeague)
  const venueSwitch = acting != null && detail.fields.length <= 1
  const leagueRow = routeLeague == null && detail.uses.length > 1
  const usedIds =
    usingWrite != null && usingWrite.leagueId === acting?.leagueId
      ? usingWrite.fieldIds
      : (acting?.fieldIds ?? [])
  const fieldSwitches = acting != null && detail.fields.length > 1
  const useHeld = usingWrite != null || startingUse
  // Used before it has a field: the server registers the place if it must,
  // gives it its Main field and lists that for the league, all at once. The
  // load that follows brings the venue.
  const startUse = (): void => {
    if (acting == null) return
    const { leagueId: league, leagueName } = acting
    setStartingUse(true)
    setError('')
    // The league shown stays chosen, though the address now names it.
    if (routeLeague == null) {
      setChosenLeague(league)
      setCarried(league)
    }
    client.usePlace(league, detail.placeId).then(
      answer => {
        kept.keep({ leagueId: league, leagueName, fieldIds: [answer.fieldId] })
        usedAt.current = kept.stamp()
        if (openedAsPlace) {
          registered.current = true
          onUsed?.(answer.venueId, league)
        }
        // With no new address to load, it loads again.
        if (address.current != null) reload()
      },
      (failure: unknown) => {
        setStartingUse(false)
        onNotice?.(failureText(failure), 'error')
        // The place is not as it was read: the league's own claim counts now.
        if (failure instanceof HttpError && failure.code === 'conflict')
          reload()
      }
    )
  }
  // A switch sends its one field turned on or off, never the list it read,
  // so a field another admin listed since stays listed.
  const setUsed = (fieldId: string, on: boolean): void => {
    if (id == null || acting == null) return
    const asked = {
      ...acting,
      fieldIds: detail.fields
        .map(field => field.id)
        .filter(item => (item === fieldId ? on : usedIds.includes(item)))
    }
    setUsingWrite(asked)
    setError('')
    client
      .saveVenueUse(acting.leagueId, id, {
        addedFieldIds: on ? [fieldId] : [],
        removedFieldIds: on ? [] : [fieldId]
      })
      .then(
        answer => {
          // Kept for any answer read before it, and taken over the record
          // held now, which is as new as anything the settings' queue has
          // answered.
          kept.keep(answer)
          const held = snapshot()
          if (held != null) outside(withUse(held, answer), mark())
          setUsingWrite(null)
        },
        (failure: unknown) => {
          setUsingWrite(null)
          onNotice?.(failureText(failure), 'error')
        }
      )
  }
  const fieldSwitch = (field: {
    id: string
    name: string
  }): React.ReactElement => (
    <FieldSwitch
      field={field}
      onChange={on => {
        setUsed(field.id, on)
      }}
    />
  )
  const deleteField = (field: {
    id: string
    name: string
  }): React.ReactElement => (
    <DangerText
      label="Delete"
      accessibilityLabel={`Delete ${field.name}`}
      disabled={busy || confirm.busy}
      onPress={() => {
        if (id == null) return
        confirm.open({
          title: `Delete ${field.name}?`,
          detail:
            'Games already booked on it stay, and upcoming ones show a warning.',
          label: 'Delete',
          run: async current => {
            const since = mark()
            const went = kept.stamp()
            const next = await client.deleteField(id, field.id)
            if (current()) outside(kept.over(next, went), since)
          }
        })
      }}
    />
  )
  const startClaim = (kind: 'claim' | 'request'): void => {
    if (claiming.current) return
    if (rights.claimLeagues.length === 1)
      claim(rights.claimLeagues[0].id).catch(() => undefined)
    else
      setClaimSheet({
        title: kind === 'claim' ? 'Claim for' : 'Co-own for',
        open: true
      })
  }
  const ownerAction = (row: OwnerRow): string | undefined =>
    rights.leaveClaimIds.includes(row.claimId)
      ? row.owner
        ? 'Leave'
        : 'Withdraw'
      : rights.canRemoveOwners
        ? 'Remove'
        : undefined
  const decide = (item: VenueClaim, decision: 'approve' | 'reject'): void => {
    if (id == null) return
    run(
      async () => await client.decideVenueClaim(id, item.id, decision),
      `${item.leagueName}: ${decision === 'approve' ? 'approved' : item.kind === 'claim' ? 'rejected' : 'declined'}.`
    ).catch(() => undefined)
  }
  const changePhoto = (): void => {
    if (id == null) return
    pickPhoto().then(
      picture => {
        if (picture == null) return
        save({ photo: picture }, 'Photo saved.').catch(() => undefined)
      },
      (failure: unknown) => {
        onNotice?.(
          failure instanceof Error
            ? failure.message
            : 'That photo could not be read.',
          'error'
        )
      }
    )
  }
  const pendingClaim = detail.claims.some(item => item.status === 'pending')
  const badges: Array<{ key: string } & React.ComponentProps<typeof Badge>> =
    detail.owners.length > 0
      ? detail.owners.map(owner => ({
          key: owner.claimId,
          label: owner.name,
          tone: 'win'
        }))
      : pendingClaim
        ? [{ key: 'pending', label: 'Claim pending', tone: 'honour' }]
        : [{ key: 'unclaimed', label: 'Unclaimed' }]
  const openField = (): void => {
    const opening = ++openings.current
    fieldOpening.current = opening
    setFieldRefusal('')
    setFieldSheet({ opening, open: true })
  }
  const closeField = (): void => {
    fieldOpening.current = 0
    setFieldSheet(sheet => (sheet == null ? sheet : { ...sheet, open: false }))
  }
  const openSwitchTime = (): void => {
    setSwitchRefusal('')
    setSavingSwitch(false)
    unread.current = false
    switchOpen.current = true
    setSwitchTime({ opening: ++openings.current, open: true })
  }
  // Its button is left as it was, for the dialog to fade out with.
  const closeSwitchTime = (): void => {
    switchWrite.current = 0
    switchOpen.current = false
    setSwitchTime(dialog =>
      dialog == null ? dialog : { ...dialog, open: false }
    )
  }
  const saveSwitchTime = (minutes: number): void => {
    // One save a press, whichever of its button's two looks was pressed.
    if (!switchOpen.current || switchWrite.current !== 0) return
    // The server would refuse them, and whatever went with them.
    if (minutes > MAX_SIZE_SWITCH_MINUTES) {
      setSwitchRefusal(SIZE_SWITCH_RANGE)
      return
    }
    const write = ++switchWrites.current
    switchWrite.current = write
    setSavingSwitch(true)
    setSwitchRefusal('')
    save({ sizeSwitchMinutes: minutes }, 'Size switch time saved.').then(
      () => {
        if (switchWrite.current === write) closeSwitchTime()
      },
      // Said by the queue's `onFailure`, here or on the page.
      () => undefined
    )
  }
  const claimKind = rights.canClaim
    ? 'claim'
    : rights.canRequest
      ? 'request'
      : ''
  const claimable = claimKind !== ''
  const editing = id != null && rights.canEdit
  const owning = id != null && owners.length > 0
  const hero = badges.map(badge => badge.label).join('\n')
  // What each section has above it, by the sections and rows shown, and the
  // hero's badges and the error, which may take another line. What is above the
  // date editors is their `MoveScope`'s too: a refused save brings the error and
  // puts a date back in one render, so their section stands, and each part of it
  // moves once, by both.
  const aboveLoadError = `${hero} ${errorLine}`
  const aboveUse = `${aboveLoadError} ${loadError !== ''}`
  const aboveClaim = `${aboveUse} ${leagueRow} ${venueSwitch}`
  const aboveBlocked = `${aboveClaim} ${claimKind}`
  const aboveFields = `${aboveBlocked} ${rights.claimBlocked != null}`
  const aboveEditor = `${aboveFields} ${id != null} ${detail.fields.map(field => field.id).join()} ${editing}`
  const aboveOwners = `${aboveEditor} ${decidable.map(item => item.id).join()}`
  const aboveMap = `${aboveOwners} ${owners.map(ownerKey).join()}`
  return (
    <Screen scrollRef={page}>
      {arrival}
      <Animated.View entering={FADE_IN}>
        <MoveScope
          style={styles.page}
          arrangement={dateArrangement({
            error: aboveEditor,
            windows: defaultWindows,
            blackouts: detail.defaultBlackouts,
            timedBlackouts: detail.defaultTimedBlackouts
          })}
        >
          <Card style={styles.hero}>
            <HeroPhoto
              uri={detail.photoUrl}
              name={detail.name}
              onChangePhoto={rights.canEdit ? changePhoto : undefined}
              disabled={busy}
            />
            <Text accessibilityRole="header" style={styles.name}>
              {detail.name}
            </Text>
            {detail.address !== '' && (
              <Pressable
                accessibilityRole="link"
                accessibilityLabel={`Directions to ${detail.address}`}
                onPress={() => {
                  openDirections(detail.address).catch(() => undefined)
                }}
              >
                <Text style={styles.address}>{detail.address}</Text>
              </Pressable>
            )}
            <Reveal resizes>
              <InPlaceFade id={hero}>
                <View style={styles.pills}>
                  {badges.map(({ key, ...badge }) => (
                    <Badge key={key} {...badge} />
                  ))}
                </View>
              </InPlaceFade>
            </Reveal>
          </Card>
          <Reveal resizes shown={errorLine !== ''} gapBefore={theme.rem(1)}>
            <InPlaceFade id={errorLine} hold>
              <Text accessibilityRole="alert" style={styles.error}>
                {errorLine}
              </Text>
            </InPlaceFade>
          </Reveal>
          <Section shown={loadError !== ''} above={aboveLoadError}>
            <View style={styles.errorRow}>
              <InPlaceFade id={loadError} style={styles.errorText}>
                <Text accessibilityRole="alert" style={styles.error}>
                  {loadError}
                </Text>
              </InPlaceFade>
              <Button label="Retry" kind="secondary" small onPress={reload} />
            </View>
          </Section>
          <ResizedSection
            shown={leagueRow || venueSwitch}
            above={aboveUse}
            version={`${leagueRow} ${venueSwitch}`}
          >
            {/* A lone setting's card, with no header: not one of the steps. */}
            <UseCard
              league={
                leagueRow && acting != null ? (
                  <SettingChoiceRow
                    label="League"
                    options={byLeagueName(detail.uses).map(use => ({
                      id: use.leagueId,
                      label: use.leagueName
                    }))}
                    selected={acting.leagueId}
                    disabled={useHeld}
                    onSelect={setChosenLeague}
                  />
                ) : null
              }
              toggle={
                venueSwitch ? (
                  // A venue with one field is one choice: its switch is that
                  // field's.
                  <SettingToggleRow
                    label="Use this venue for scheduling"
                    value={
                      startingUse ||
                      detail.fields.some(field => usedIds.includes(field.id))
                    }
                    disabled={useHeld}
                    onChange={on => {
                      const [only] = detail.fields
                      if (only == null) startUse()
                      else setUsed(only.id, on)
                    }}
                  />
                ) : null
              }
            />
          </ResizedSection>
          <ResizedSection
            shown={claimable}
            above={aboveClaim}
            version={claimKind}
          >
            <Reveal resizes>
              <InPlaceFade id={claimKind}>
                <View style={styles.section}>
                  <Text style={styles.sentence}>
                    {rights.canClaim
                      ? 'Claim this venue for your league to set up its available field times and to prevent conflicts with other leagues. A site administrator is told, and the claim is approved after 7 days unless they decide sooner.'
                      : 'Other leagues own this venue. Ask to co-own it: its owners or a site administrator decide, and the request is approved after 7 days otherwise.'}
                  </Text>
                  <InPlaceFade id={busy ? 'busy' : 'ready'}>
                    <Button
                      label={rights.canClaim ? 'Claim' : 'Request to co-own'}
                      busy={busy}
                      onPress={() => {
                        startClaim(rights.canClaim ? 'claim' : 'request')
                      }}
                    />
                  </InPlaceFade>
                </View>
              </InPlaceFade>
            </Reveal>
          </ResizedSection>
          <Section shown={rights.claimBlocked != null} above={aboveBlocked}>
            <Text style={styles.sentence}>{rights.claimBlocked}</Text>
          </Section>
          <ResizedSection
            shown={id != null}
            above={aboveFields}
            version={`${editing ? 'edited' : 'read'} ${detail.fields.map(fieldKey).join()}`}
          >
            <View style={styles.section}>
              <StepHeader
                step={steps.fields}
                title="Fields"
                note={String(detail.fields.length)}
              />
              <Reveal
                shown={detail.fields.length === 0 && !rights.canEdit}
                gapBefore={theme.rem(0.75)}
              >
                <Text style={styles.sentence}>
                  No fields have been set up here yet.
                </Text>
              </Reveal>
              <Reveal
                shown={detail.fields.length > 0 || rights.canEdit}
                gapBefore={theme.rem(0.75)}
              >
                <FieldUses
                  fields={detail.fields}
                  usedIds={fieldSwitches ? usedIds : null}
                  held={useHeld}
                >
                  <FieldsCard
                    fields={detail.fields}
                    end={`${canDeleteFields} ${fieldSwitches}`}
                    row={field => (
                      <ActionRow
                        title={field.name}
                        detail={sizesLabel(field.sizes)}
                        onOpen={() => {
                          if (id != null)
                            onOpenField(
                              id,
                              field.id,
                              routeLeague ?? acting?.leagueId
                            )
                        }}
                        openLabel={`Open ${field.name}`}
                        // A venue keeps at least one field, so its only one has
                        // no Delete, and opens from its chevron as any row does;
                        // its use is the venue's switch.
                        separateEndAction={canDeleteFields || fieldSwitches}
                        end={
                          canDeleteFields && fieldSwitches ? (
                            // Side by side, as a request's two decisions are.
                            <View style={styles.decisions}>
                              {fieldSwitch(field)}
                              {deleteField(field)}
                            </View>
                          ) : fieldSwitches ? (
                            fieldSwitch(field)
                          ) : canDeleteFields ? (
                            deleteField(field)
                          ) : undefined
                        }
                      />
                    )}
                    // An editor adds a field from the last row, the one way to.
                    add={
                      rights.canEdit ? (
                        <ActionRow
                          title="Add field"
                          leading={<Emblem fallback="" icon="add" />}
                          onOpen={openField}
                          openLabel="Add field"
                        />
                      ) : null
                    }
                  />
                </FieldUses>
              </Reveal>
            </View>
          </ResizedSection>
          <Section shown={editing}>
            <View style={styles.sections}>
              <View style={styles.section}>
                <Moved style={styles.section}>
                  <StepHeader step={steps.windows} title="Date windows" />
                  <Text style={styles.sentence}>
                    Fields use these hours unless they set their own.
                  </Text>
                </Moved>
                <DateWindowsEditor
                  label="Default hours"
                  value={defaultWindows}
                  empty="No date windows: open every day, all day."
                  busy={busy}
                  saving={
                    venue.pending != null && 'defaultWindows' in venue.pending
                  }
                  scrollToKeyboard={scrollToKeyboard}
                  onChange={windows => {
                    save({ defaultWindows: windows }, 'Hours saved.').catch(
                      () => undefined
                    )
                  }}
                />
              </View>
              <View style={styles.section}>
                <Moved style={styles.section}>
                  <StepHeader step={steps.blackouts} title="Blackout dates" />
                  <Text style={styles.sentence}>
                    Every field here is closed on these days.
                  </Text>
                </Moved>
                <BlackoutDatesEditor
                  value={detail.defaultBlackouts}
                  timedValue={detail.defaultTimedBlackouts}
                  onTimedChange={defaultTimedBlackouts => {
                    save(
                      { defaultTimedBlackouts },
                      'Blackout days saved.'
                    ).catch(() => undefined)
                  }}
                  busy={busy}
                  onChange={dates => {
                    save(
                      { defaultBlackouts: dates },
                      'Blackout days saved.'
                    ).catch(() => undefined)
                  }}
                />
              </View>
              <Moved style={styles.section}>
                <StepHeader title="Venue settings" />
                <CardThemeScope>
                  <ListCard>
                    <Reveal resizes>
                      <InPlaceFade id={String(detail.sizeSwitchMinutes)}>
                        <ActionRow
                          title="Size switch time"
                          detail={`${detail.sizeSwitchMinutes} minutes to change a field from one size to another`}
                          onOpen={openSwitchTime}
                          openLabel="Change size switch time"
                        />
                      </InPlaceFade>
                    </Reveal>
                  </ListCard>
                </CardThemeScope>
              </Moved>
            </View>
          </Section>
          <ResizedSection
            shown={decidable.length > 0}
            above={aboveEditor}
            version={decidable.map(claimKey).join()}
            followsDates
          >
            <View style={styles.section}>
              <StepHeader title="Requests" note={String(decidable.length)} />
              <RowsCard
                items={decidable}
                keyOf={claimKey}
                look={item => rowLook(item.leagueName, claimDetail(item))}
                draw={item => (
                  <ActionRow
                    title={item.leagueName}
                    detail={claimDetail(item)}
                    end={
                      <View style={styles.decisions}>
                        <ApproveButton
                          label="Approve"
                          accessibilityLabel={`Approve ${item.leagueName}`}
                          disabled={busy}
                          onPress={() => {
                            decide(item, 'approve')
                          }}
                        />
                        <DangerText
                          label="Decline"
                          accessibilityLabel={`Decline ${item.leagueName}`}
                          disabled={busy}
                          onPress={() => {
                            decide(item, 'reject')
                          }}
                        />
                      </View>
                    }
                  />
                )}
              />
            </View>
          </ResizedSection>
          <ResizedSection
            shown={owning}
            above={aboveOwners}
            version={owners.map(ownerKey).join()}
            followsDates
          >
            <View style={styles.section}>
              <StepHeader
                title="Owners"
                note={
                  pendingMine.length === 0
                    ? String(detail.owners.length)
                    : `${detail.owners.length} · ${pendingMine.length} pending`
                }
              />
              <RowsCard
                items={owners}
                keyOf={ownerKey}
                look={row => rowLook(row.name, row.detail, ownerAction(row))}
                draw={row => {
                  const action = ownerAction(row)
                  return (
                    <ActionRow
                      title={row.name}
                      detail={row.detail}
                      end={
                        action == null ? undefined : (
                          <DangerText
                            label={action}
                            accessibilityLabel={`${action} ${row.name}`}
                            disabled={busy || confirm.busy}
                            onPress={() => {
                              confirm.open({
                                title: `${action} ${row.name}?`,
                                detail:
                                  action === 'Remove'
                                    ? `${row.name} will no longer own ${detail.name}. Its fields stay.`
                                    : `${row.name} will no longer own ${detail.name}. Its fields stay, and once no league owns it the venue is unclaimed.`,
                                label: action,
                                run: async current => {
                                  if (id == null) return
                                  const since = mark()
                                  const went = kept.stamp()
                                  const next = await client.endVenueClaim(
                                    id,
                                    row.claimId
                                  )
                                  if (current())
                                    outside(kept.over(next, went), since)
                                }
                              })
                            }}
                          />
                        )
                      }
                    />
                  )
                }}
              />
            </View>
          </ResizedSection>
          <StandingSection above={aboveMap}>
            <View style={styles.section}>
              <StepHeader title="Map" />
              <PinMap
                settings={{
                  latitude: detail.map.latitude,
                  longitude: detail.map.longitude,
                  googleMapsApiKey: detail.map.googleMapsApiKey,
                  editable: false
                }}
              />
            </View>
          </StandingSection>
        </MoveScope>
      </Animated.View>
      {confirm.sheet}
      {claimSheet != null && (
        <ChoiceSheet
          visible={claimSheet.open}
          title={claimSheet.title}
          choices={rights.claimLeagues.map(league => ({
            label: league.name,
            onPress: () => {
              claim(league.id).catch(() => undefined)
            }
          }))}
          onClose={() => {
            setClaimSheet({ ...claimSheet, open: false })
          }}
        />
      )}
      {fieldSheet != null && id != null && (
        <AddFieldSheet
          opening={fieldSheet.opening}
          visible={fieldSheet.open}
          refusal={fieldRefusal}
          onCancel={closeField}
          onAdd={async (name, sizes) => {
            const opening = fieldOpening.current
            setFieldRefusal('')
            const next = await run(
              async () => await client.createField(id, { name, sizes }),
              `${name} added.`,
              message => {
                if (fieldOpening.current !== opening) return false
                setFieldRefusal(message)
                return true
              }
            )
            if (next != null && fieldOpening.current === opening) closeField()
            return next != null
          }}
        />
      )}
      {switchTime != null && id != null && (
        <PickerDialog
          visible={switchTime.open}
          scrollRef={switchScroller}
          onClose={closeSwitchTime}
        >
          <SwitchTimeForm
            key={switchTime.opening}
            saved={detail.sizeSwitchMinutes}
            saving={savingSwitch}
            refusal={switchRefusal}
            scroller={switchScroller}
            onSave={saveSwitchTime}
            onCancel={closeSwitchTime}
          />
        </PickerDialog>
      )}
    </Screen>
  )
}

/**
 * Size switch time's minutes, from the venue's own as it opens. What is typed
 * stays here, so a digit draws the dialog alone and not the page behind it.
 */
function SwitchTimeForm({
  saved,
  saving,
  refusal,
  scroller,
  onSave,
  onCancel
}: {
  /** The venue's minutes. */
  saved: number
  saving: boolean
  /** Why the last try was refused; empty for none. */
  refusal: string
  scroller: React.RefObject<Scroller | null>
  onSave: (minutes: number) => void
  onCancel: () => void
}): React.ReactElement {
  const styles = getStyles(useTheme())
  const [minutes, setMinutes] = useState(String(saved))
  return (
    <AskingSheet
      refusal={refusal}
      scroller={scroller}
      onCancel={onCancel}
      action={
        <SendButton
          label="Save"
          busy={saving}
          disabled={!/^\d{1,3}$/.test(minutes)}
          onPress={() => {
            onSave(Number(minutes))
          }}
        />
      }
    >
      <Text accessibilityRole="header" style={styles.subhead}>
        Size switch time
      </Text>
      <Text style={styles.sentence}>
        The minutes it takes to change a field here from one size to another.
        They are added to the time between two games of different sizes.
      </Text>
      <TextField
        label="Minutes"
        value={minutes}
        onChangeText={setMinutes}
        keyboardType="number-pad"
        maxLength={3}
      />
    </AskingSheet>
  )
}

interface AddFieldProps {
  /** Why the last try was refused; empty for none. */
  refusal: string
  /** Whether the field was added. */
  onAdd: (name: string, sizes: FieldSize[]) => Promise<boolean>
  onCancel: () => void
}

/**
 * Names a new field and the sizes it can be set up in. Each opening, by
 * number, starts with nothing filled in.
 */
function AddFieldSheet({
  opening,
  visible,
  ...props
}: AddFieldProps & {
  opening: number
  visible: boolean
}): React.ReactElement {
  const scroller = useRef<Scroller>(null)
  return (
    <PickerDialog
      visible={visible}
      scrollRef={scroller}
      onClose={props.onCancel}
    >
      <AddFieldForm key={opening} {...props} scroller={scroller} />
    </PickerDialog>
  )
}

function AddFieldForm({
  refusal,
  scroller,
  onAdd,
  onCancel
}: AddFieldProps & {
  scroller: React.RefObject<Scroller | null>
}): React.ReactElement {
  const styles = getStyles(useTheme())
  const [name, setName] = useState('')
  const [sizes, setSizes] = useState<FieldSize[]>([])
  const [saving, setSaving] = useState(false)
  // Set from the press until a refusal; added, it stays so as the form goes.
  const sending = useRef(false)
  const refused = (): void => {
    sending.current = false
    setSaving(false)
  }
  return (
    <AskingSheet
      refusal={refusal}
      scroller={scroller}
      onCancel={onCancel}
      action={
        <SendButton
          label="Add field"
          busy={saving}
          disabled={name.trim() === ''}
          onPress={() => {
            // Read here, not from the last draw: the button crossing to its
            // busy look still takes a key.
            if (sending.current) return
            sending.current = true
            setSaving(true)
            onAdd(name.trim(), sizes).then(added => {
              // Added, it fades out as it is.
              if (!added) refused()
            }, refused)
          }}
        />
      }
    >
      <Text accessibilityRole="header" style={styles.subhead}>
        Add field
      </Text>
      <TextField
        label="Field name"
        value={name}
        onChangeText={setName}
        placeholder="Field 1"
        maxLength={100}
        autoCapitalize="words"
      />
      <Text style={styles.sentence}>
        The sizes it can be set up in. Choose every one it can take. Leave them
        unchecked for a practice-only field.
      </Text>
      <ListCard>
        {FIELD_SIZES.map(size => (
          <CheckRow
            key={size}
            label={fieldSizeLabel(size)}
            checked={sizes.includes(size)}
            onToggle={() => {
              setSizes(current =>
                current.includes(size)
                  ? current.filter(item => item !== size)
                  : FIELD_SIZES.filter(
                      item => item === size || current.includes(item)
                    )
              )
            }}
          />
        ))}
      </ListCard>
    </AskingSheet>
  )
}

export const getStyles = cacheStyles((theme: Theme) => ({
  page: { gap: theme.rem(1), paddingBottom: theme.rem(6) },
  hero: { gap: theme.rem(0.5) },
  name: {
    fontFamily: theme.primaryTextFont,
    fontSize: theme.rem(1.5),
    color: theme.primaryTextColor
  },
  address: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.9375),
    color: theme.linkTextColor
  },
  pills: {
    flexDirection: 'row' as const,
    flexWrap: 'wrap' as const,
    gap: theme.rem(0.375)
  },
  section: { gap: theme.rem(0.75) },
  sections: { gap: theme.rem(1) },
  subhead: {
    fontFamily: theme.boldTextFont,
    fontSize: theme.rem(1.0625),
    color: theme.primaryTextColor
  },
  sentence: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.9375),
    color: theme.secondaryTextColor
  },
  error: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.9375),
    color: theme.dangerColor
  },
  errorRow: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: theme.rem(0.75)
  },
  errorText: { flex: 1 },
  decisions: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: theme.rem(0.5)
  },
  sheet: { gap: theme.rem(1) },
  // A refusal's own box, which takes back its sheet's gap: the words bring
  // the gap with them.
  room: { marginTop: -theme.rem(1) },
  why: { paddingTop: theme.rem(1) }
}))

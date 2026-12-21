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
  Switch,
  Text,
  View
} from 'react-native'
import Animated, { type BaseAnimationBuilder } from 'react-native-reanimated'

import type { AccountPicture } from '../../common/accountSettings'
import type { TeamStationClient } from '../../common/api'
import type { TimedBlackout } from '../../common/blackouts'
import {
  actingUse,
  byLeagueName,
  FIELD_SIZES,
  type FieldSize,
  fieldSizeLabel,
  keptUses,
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
import { CancelAction } from '../components/CancelAction'
import { CheckRow } from '../components/CheckRow'
import { ChoiceSheet } from '../components/ChoiceSheet'
import { DangerText } from '../components/DangerText'
import { DateWindowsEditor } from '../components/DateWindowsEditor'
import { scrollPageToKeyboard } from '../components/GridNumberCell'
import { InPlaceFade } from '../components/InPlaceFade'
import {
  dateArrangement,
  Moved,
  MoveScope,
  nextFrame,
  useErrorLine,
  useMovedAround
} from '../components/Moved'
import { PickerDialog } from '../components/PickerDialog'
import { PinMap } from '../components/PinMap'
import { PlacePhoto } from '../components/PlacePhoto'
import { Reveal, useLeaving } from '../components/Reveal'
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

/**
 * When a pending claim is approved by itself: its date, which reads the same
 * whatever the viewer's clock says.
 */
export function approvalLabel(approvesAt: string): string {
  return `approved automatically on ${new Intl.DateTimeFormat('en', {
    month: 'short',
    day: 'numeric',
    year: 'numeric'
  }).format(new Date(approvesAt))}`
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

/** A section's key for `useMovedAround`. */
const SECTION = 'section'

/**
 * The move a section's own parts take in its place, in a render that changes
 * its height (`Section`).
 */
const PartsMove = createContext<BaseAnimationBuilder | undefined>(undefined)

/**
 * A section of the page that comes and goes, growing and shrinking what is
 * below it along. With Reduce Motion on, what the page's `MoveScope` names
 * moves it whole, or, when the same render changes its own height, moves its
 * parts instead (`Part`), which a cross-fade of the whole would squash: never
 * both. `size` names what decides that height. A section whose parts move
 * themselves, as a date editor's do, is `apart`, and never moves whole.
 */
function Section({
  shown,
  size = '',
  apart = false,
  appear,
  onGone,
  children
}: {
  shown: boolean
  size?: string
  apart?: boolean
  appear?: boolean
  onGone?: () => void
  children: React.ReactNode
}): React.ReactElement {
  const theme = useTheme()
  const { moved, resized } = useMovedAround(new Map([[SECTION, size]]))
  const inParts = resized.has(SECTION)
  return (
    <PartsMove.Provider value={shown && inParts ? moved : undefined}>
      <Reveal
        shown={shown}
        appear={appear}
        onGone={onGone}
        gapBefore={theme.rem(1)}
        layout={shown && !apart && !inParts ? moved : undefined}
      >
        {children}
      </Reveal>
    </PartsMove.Provider>
  )
}

/** A part of a `Section` that keeps its own size as the section's changes. */
function Part({ children }: { children: React.ReactNode }): React.ReactElement {
  return (
    <Animated.View layout={useContext(PartsMove)}>{children}</Animated.View>
  )
}

const itself = (key: string): string => key

/**
 * A `Section` most of which changes with `version`. With Reduce Motion on, on
 * the web, each version is a section of its own: the old one fades out where
 * it stood as the new one fades in.
 */
function VersionedSection({
  shown,
  size,
  version,
  children
}: {
  shown: boolean
  size: string
  version: string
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
          size={size}
          appear={entry.fresh}
          onGone={() => {
            nextFrame(() => {
              gone(entry.key)
            })
          }}
        >
          {children}
        </Section>
      ))}
    </>
  )
}

/** The rows of a section's card, each growing in as it joins and collapsing out. */
function useCardRows<Row>(
  items: readonly Row[],
  keyOf: (item: Row) => string,
  draw: (item: Row) => React.ReactElement | null
): React.ReactElement[] {
  const { entries, gone } = useLeaving(items, keyOf)
  const moved = useContext(PartsMove)
  return rows.map(({ key, item, shown, fresh }) => (
    <Reveal
      key={key}
      shown={shown}
      appear={fresh}
      layout={shown ? moved : undefined}
      onGone={() => {
        nextFrame(() => {
          gone(key)
        })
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

/** The Fields card's last row, for an editor. */
const ADD = 'add'
const fieldKey = (item: VenueField | typeof ADD): string =>
  item === ADD ? ADD : item.id

/** The venue's fields, and for an editor the row that adds one. */
function FieldsCard({
  fields,
  row,
  add
}: {
  fields: VenueField[]
  row: (field: VenueField) => React.ReactElement
  add: React.ReactElement | null
}): React.ReactElement {
  const adds = add != null
  const items = useMemo<Array<VenueField | typeof ADD>>(
    () => (adds ? [...fields, ADD] : fields),
    [adds, fields]
  )
  const rows = useCardRows(items, fieldKey, item =>
    item === ADD ? add : row(item)
  )
  return <ActionList bounded>{rows}</ActionList>
}

/**
 * A dialog that waits on its own write: refused, it says why over its actions
 * until it is tried again. The dialog is centered, so what is above the words
 * moves as well as what is below them.
 */
function AskingSheet({
  refusal,
  actions,
  children
}: {
  /** Why the last try was refused; empty for none. */
  refusal: string
  actions: React.ReactNode
  children: React.ReactNode
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const refused = refusal !== ''
  return (
    <MoveScope arrangement={String(refused)} style={styles.sheet}>
      <Moved style={styles.sheet}>{children}</Moved>
      <Reveal shown={refused} gapBefore={theme.rem(1)}>
        <Text accessibilityRole="alert" style={styles.error}>
          {refusal}
        </Text>
      </Reveal>
      <Moved style={styles.sheet}>{actions}</Moved>
    </MoveScope>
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
export function VenueScreen({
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
  // Every write of the venue's own settings, one at a time.
  const venue = useLatestSave<VenueDetail, VenueChange>({
    keys: SETTINGS,
    apply: withSettings,
    send: async (change, record) =>
      await client.updateVenue(record.id ?? '', change),
    onSend: () => {
      setError('')
    },
    onAnswer: notice => {
      if (notice !== '') onNotice?.(notice)
    },
    onFailure: failure => {
      // The open dialog waiting on the save says so itself.
      if (switchWrite.current === 0) setError(failureText(failure))
    }
  })
  const { mark, outside, save, snapshot } = venue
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
  // Which opening of Add field is up, by number; 0 while it is closed.
  const fieldOpening = useRef(0)
  const fieldOpenings = useRef(0)
  const [addingField, setAddingField] = useState(false)
  const [fieldRefusal, setFieldRefusal] = useState('')
  const [switchTime, setSwitchTime] = useState<string>()
  const [switchRefusal, setSwitchRefusal] = useState('')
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
  const reload = (): void => {
    setRevision(value => value + 1)
  }
  if (detail == null)
    return (
      // The loaded screen's own Screen, which keeps the scroll ref it
      // mounted with.
      <Screen scrollRef={page}>
        {loadError === '' ? (
          <ActivityIndicator accessibilityLabel="Loading venue" />
        ) : (
          <View style={styles.page}>
            <Text accessibilityRole="alert" style={styles.error}>
              {loadError}
            </Text>
            <Button label="Retry" onPress={reload} />
          </View>
        )}
      </Screen>
    )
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
    const next = await run(
      async () =>
        id == null
          ? await client.claimPlace(detail.placeId, league)
          : await client.claimVenue(id, league),
      rights.canRequest
        ? 'Your request to co-own this venue was sent.'
        : 'Claimed. The claim is approved in 7 days, or sooner by a site administrator.'
    )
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
    <Switch
      accessibilityLabel={`Use ${field.name} for scheduling`}
      value={usedIds.includes(field.id)}
      disabled={useHeld}
      onValueChange={on => {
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
    if (rights.claimLeagues.length === 1)
      claim(rights.claimLeagues[0].id).catch(() => undefined)
    else
      setClaimSheet({
        title: kind === 'claim' ? 'Claim for' : 'Co-own for',
        open: true
      })
  }
  const decidable = detail.claims.filter(item =>
    rights.decidableClaimIds.includes(item.id)
  )
  const pendingMine = detail.claims.filter(
    item =>
      item.status === 'pending' &&
      rights.leaveClaimIds.includes(item.id) &&
      !rights.decidableClaimIds.includes(item.id)
  )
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
    fieldOpening.current = ++fieldOpenings.current
    setFieldRefusal('')
    setAddingField(true)
  }
  const closeField = (): void => {
    fieldOpening.current = 0
    setAddingField(false)
  }
  const closeSwitchTime = (): void => {
    switchWrite.current = 0
    setSavingSwitch(false)
    setSwitchTime(undefined)
  }
  const saveSwitchTime = (minutes: number): void => {
    const write = ++switchWrites.current
    switchWrite.current = write
    setSavingSwitch(true)
    setSwitchRefusal('')
    save({ sizeSwitchMinutes: minutes }, 'Size switch time saved.').then(
      () => {
        if (switchWrite.current === write) closeSwitchTime()
      },
      (failure: unknown) => {
        // Closed since, it left the failure to the page.
        if (switchWrite.current !== write) return
        switchWrite.current = 0
        setSavingSwitch(false)
        setSwitchRefusal(failureText(failure))
      }
    )
  }
  const claimable = rights.canClaim || rights.canRequest
  const editing = id != null && rights.canEdit
  const owning = id != null && detail.owners.length + pendingMine.length > 0
  const fieldIds = detail.fields.map(field => field.id).join()
  const useSize = `${leagueRow} ${venueSwitch}`
  const fieldsSize = `${fieldIds} ${editing}`
  const requestsSize = decidable.map(item => item.id).join()
  const ownersSize = [
    ...detail.owners.map(owner => owner.claimId),
    ...pendingMine.map(item => item.id)
  ].join()
  // Everything on the page that can come, go or change its height, and so
  // move the rest of it.
  const arrangement = [
    badges.map(badge => badge.label).join(),
    loadError,
    useSize,
    claimable,
    rights.canClaim,
    rights.claimBlocked,
    id != null,
    fieldsSize,
    requestsSize,
    ownersSize,
    dateArrangement({
      error: errorLine,
      windows: defaultWindows,
      blackouts: detail.defaultBlackouts,
      timedBlackouts: detail.defaultTimedBlackouts
    })
  ].join('\n')
  return (
    <Screen scrollRef={page}>
      <MoveScope style={styles.page} arrangement={arrangement}>
        <Card style={styles.hero}>
          <InPlaceFade id={`${detail.photoUrl ?? ''} ${rights.canEdit}`}>
            <PlacePhoto
              uri={detail.photoUrl}
              name={detail.name}
              onChangePhoto={rights.canEdit ? changePhoto : undefined}
              disabled={busy}
            />
          </InPlaceFade>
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
            <InPlaceFade id={badges.map(badge => badge.label).join('\n')}>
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
        <Section shown={loadError !== ''} size={loadError}>
          <View style={styles.errorRow}>
            <Text
              accessibilityRole="alert"
              style={[styles.error, styles.errorText]}
            >
              {loadError}
            </Text>
            <Button label="Retry" kind="secondary" small onPress={reload} />
          </View>
        </Section>
        <Section shown={leagueRow || venueSwitch} size={useSize}>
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
        </Section>
        <Section shown={claimable} size={String(rights.canClaim)}>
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
        </Section>
        <Section
          shown={rights.claimBlocked != null}
          size={rights.claimBlocked ?? undefined}
        >
          <Text style={styles.sentence}>{rights.claimBlocked}</Text>
        </Section>
        <VersionedSection
          shown={id != null}
          size={fieldsSize}
          version={editing ? 'edited' : 'read'}
        >
          <View style={styles.section}>
            <Part>
              <StepHeader
                step={steps.fields}
                title="Fields"
                note={String(detail.fields.length)}
              />
            </Part>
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
              <FieldsCard
                fields={detail.fields}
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
            </Reveal>
          </View>
        </VersionedSection>
        <Section shown={editing} apart>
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
        </Section>
        <Section shown={editing} apart>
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
                save({ defaultTimedBlackouts }, 'Blackout days saved.').catch(
                  () => undefined
                )
              }}
              busy={busy}
              onChange={dates => {
                save({ defaultBlackouts: dates }, 'Blackout days saved.').catch(
                  () => undefined
                )
              }}
            />
          </View>
        </Section>
        <Section shown={editing}>
          <View style={styles.section}>
            <StepHeader title="Venue settings" />
            <CardThemeScope>
              <ListCard>
                <ActionRow
                  title="Size switch time"
                  detail={`${detail.sizeSwitchMinutes} minutes to change a field from one size to another`}
                  onOpen={() => {
                    setSwitchRefusal('')
                    setSwitchTime(String(detail.sizeSwitchMinutes))
                  }}
                  openLabel="Change size switch time"
                />
              </ListCard>
            </CardThemeScope>
          </View>
        </Section>
        <Section shown={decidable.length > 0} size={requestsSize}>
          <View style={styles.section}>
            <Part>
              <StepHeader title="Requests" note={String(decidable.length)} />
            </Part>
            <ActionList bounded>
              {decidable.map(item => (
                <Part key={item.id}>
                  <ActionRow
                    title={item.leagueName}
                    detail={`${item.kind === 'claim' ? 'Claim' : 'Request to co-own'} · ${approvalLabel(item.approvesAt)}`}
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
                </Part>
              ))}
            </ActionList>
          </View>
        </Section>
        <Section shown={owning} size={ownersSize}>
          <View style={styles.section}>
            <Part>
              <StepHeader
                title="Owners"
                note={
                  pendingMine.length === 0
                    ? String(detail.owners.length)
                    : `${detail.owners.length} · ${pendingMine.length} pending`
                }
              />
            </Part>
            <ActionList bounded>
              {[
                ...detail.owners.map(owner => ({
                  claimId: owner.claimId,
                  name: owner.name,
                  detail: 'Owner'
                })),
                ...pendingMine.map(item => ({
                  claimId: item.id,
                  name: item.leagueName,
                  detail: `${item.kind === 'claim' ? 'Claim' : 'Request'} pending · ${approvalLabel(item.approvesAt)}`
                }))
              ].map(row => {
                const own = rights.leaveClaimIds.includes(row.claimId)
                const action = own
                  ? row.detail === 'Owner'
                    ? 'Leave'
                    : 'Withdraw'
                  : rights.canRemoveOwners
                    ? 'Remove'
                    : undefined
                return (
                  <Part key={row.claimId}>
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
                  </Part>
                )
              })}
            </ActionList>
          </View>
        </Section>
        <Moved style={styles.section}>
          <StepHeader title="Map" />
          <PinMap
            settings={{
              latitude: detail.map.latitude,
              longitude: detail.map.longitude,
              googleMapsApiKey: detail.map.googleMapsApiKey,
              editable: false
            }}
          />
        </Moved>
      </MoveScope>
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
      {addingField && id != null && (
        <AddFieldSheet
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
          }}
        />
      )}
      {switchTime != null && id != null && (
        <PickerDialog onClose={closeSwitchTime}>
          <AskingSheet
            refusal={switchRefusal}
            actions={
              <>
                <InPlaceFade id={savingSwitch ? 'busy' : 'ready'}>
                  <Button
                    label="Save"
                    busy={savingSwitch}
                    disabled={!/^\d{1,3}$/.test(switchTime)}
                    onPress={() => {
                      saveSwitchTime(Number(switchTime))
                    }}
                  />
                </InPlaceFade>
                <CancelAction onPress={closeSwitchTime} />
              </>
            }
          >
            <Text accessibilityRole="header" style={styles.subhead}>
              Size switch time
            </Text>
            <Text style={styles.sentence}>
              The minutes it takes to change a field here from one size to
              another. They are added to the time between two games of different
              sizes.
            </Text>
            <TextField
              label="Minutes"
              value={switchTime}
              onChangeText={setSwitchTime}
              keyboardType="number-pad"
              maxLength={3}
            />
          </AskingSheet>
        </PickerDialog>
      )}
    </Screen>
  )
}

/** Names a new field and the sizes it can be set up in. */
function AddFieldSheet({
  refusal,
  onAdd,
  onCancel
}: {
  /** Why the last try was refused; empty for none. */
  refusal: string
  onAdd: (name: string, sizes: FieldSize[]) => Promise<void>
  onCancel: () => void
}): React.ReactElement {
  const styles = getStyles(useTheme())
  const [name, setName] = useState('')
  const [sizes, setSizes] = useState<FieldSize[]>([])
  const [saving, setSaving] = useState(false)
  return (
    <PickerDialog onClose={onCancel}>
      <AskingSheet
        refusal={refusal}
        actions={
          <>
            <InPlaceFade id={saving ? 'busy' : 'ready'}>
              <Button
                label="Add field"
                busy={saving}
                disabled={name.trim() === ''}
                onPress={() => {
                  setSaving(true)
                  onAdd(name.trim(), sizes)
                    .catch(() => undefined)
                    .finally(() => {
                      setSaving(false)
                    })
                }}
              />
            </InPlaceFade>
            <CancelAction onPress={onCancel} />
          </>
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
          The sizes it can be set up in. Choose every one it can take. Leave
          them unchecked for a practice-only field.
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
    </PickerDialog>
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
  sheet: { gap: theme.rem(1) }
}))

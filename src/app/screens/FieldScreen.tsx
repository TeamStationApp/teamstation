import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ActivityIndicator, type ScrollView, Text, View } from 'react-native'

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
  MAIN_FIELD,
  type VenueDetail,
  type VenueField,
  type VenueUse,
  withUse
} from '../../common/venues'
import { weeklyWindow, type WindowPeriod } from '../../common/windowPeriods'
import {
  Button,
  Card,
  ListCard,
  Screen,
  StepHeader,
  stepNumbers,
  TextField
} from '../components'
import { CardThemeScope } from '../components/ActionRow'
import {
  BlackoutDatesEditor,
  BlackoutRangeList
} from '../components/BlackoutDatesEditor'
import { CheckRow } from '../components/CheckRow'
import { DateRangeDialog, DateRangeRow } from '../components/DateRangeRow'
import { DateWindowsEditor } from '../components/DateWindowsEditor'
import { InPlaceFade } from '../components/InPlaceFade'
import {
  dateArrangement,
  Moved,
  MoveScope,
  useErrorLine
} from '../components/Moved'
import { useKeptDialog } from '../components/PickerDialog'
import { PinMap } from '../components/PinMap'
import { PlacePhoto } from '../components/PlacePhoto'
import { Reveal } from '../components/Reveal'
import { scrollPageToKeyboard } from '../components/revealAboveKeyboard'
import { SegmentedPill } from '../components/SegmentedPill'
import { SettingChoiceRow } from '../components/settings/SettingChoiceRow'
import { SettingToggleRow } from '../components/settings/SettingToggleRow'
import { useLatestRequest } from '../hooks/useLatestRequest'
import { useLatestSave } from '../hooks/useLatestSave'
import { pickAccountPhoto } from '../platform/pickAccountPhoto'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { LeagueTimeWindowsList } from './LeagueTimeWindowsList'

/** A change of the field, as `updateField` takes it. */
type FieldChange = Partial<{
  name: string
  sizes: FieldSize[]
  pin: { latitude: number; longitude: number }
  photo: AccountPicture
  startsOn: string | null
  endsOn: string | null
  /** Null takes the venue's hours. */
  windows: WindowPeriod[] | null
  blackouts: string[]
  timedBlackouts: TimedBlackout[]
}>

/**
 * The part of the venue a field's save writes: its answers set only this,
 * and a load's or a use write's only the rest.
 */
const FIELD_PARTS: ReadonlyArray<keyof VenueDetail> = ['fields']

/** The venue with a change of one field made; a photo shows once saved. */
function withField(
  venue: VenueDetail,
  fieldId: string,
  change: FieldChange
): VenueDetail {
  const { photo, ...shown } = change
  return {
    ...venue,
    fields: venue.fields.map(field =>
      field.id === fieldId ? { ...field, ...shown } : field
    )
  }
}

/** Whether a field keeps hours of its own, rather than the venue's. */
function ownsHours(field: VenueField): boolean {
  return field.windows !== undefined
    ? field.windows != null
    : field.hours != null
}

/**
 * The field's Dates card and the calendar its row opens, kept here so
 * opening and closing the calendar draws this card alone. The calendar sits
 * beside the card's theme, not in it: the dialog has the screen's background.
 */
function FieldDates({
  range,
  disabled
}: {
  range: Omit<React.ComponentProps<typeof DateRangeDialog>, 'onClose'>
  disabled: boolean
}): React.ReactElement {
  const dating = useKeptDialog()
  return (
    <>
      <CardThemeScope>
        <ListCard>
          <DateRangeRow
            title="Dates"
            {...range}
            emptyText="Open all year"
            disabled={disabled}
            onOpen={dating.handleOpen}
          />
        </ListCard>
      </CardThemeScope>
      {dating.opening > 0 && (
        <DateRangeDialog
          key={dating.opening}
          {...range}
          visible={dating.visible}
          onClose={dating.handleClose}
        />
      )}
    </>
  )
}

/**
 * One field: its photo, where it is on the map, the sizes it can be set up
 * in, and when it is open. An owner edits each of them in place; the rest
 * read them.
 */
export function FieldScreen({
  client,
  venueId,
  fieldId,
  leagueId,
  signedIn = true,
  onOpenLeagueTimes,
  onGone,
  onNotice,
  pickPhoto = pickAccountPhoto
}: {
  client: TeamStationClient
  venueId: string
  fieldId: string
  leagueId?: string
  /** Signed out, the field shows no league's times. */
  signedIn?: boolean
  /** Opens a league's own times for the field, from its row or the Add. */
  onOpenLeagueTimes?: (leagueId: string) => void
  /** The field is not there any more. */
  onGone?: () => void
  /** A save went through: the shell's notice over the page. */
  onNotice?: (message: string) => void
  pickPhoto?: typeof pickAccountPhoto
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  const [name, setName] = useState('')
  const [savingName, setSavingName] = useState(false)
  // The field's use write, shown from the press, outside the field's queue.
  const [usingWrite, setUsingWrite] = useState<VenueUse | null>(null)
  // Each league's last use answer, laid over a load's answer to a request
  // that went before it came.
  const [kept] = useState(keptUses)
  const [chosenLeague, setChosenLeague] = useState<string>()
  // The shell's opener is new with each of its renders: the list is handed
  // one that is not, so neither those nor the field's own state draw it.
  const opener = useRef(onOpenLeagueTimes)
  opener.current = onOpenLeagueTimes
  const openLeagueTimes = useCallback((id: string) => {
    opener.current?.(id)
  }, [])
  // Every write of the field, one at a time, over the venue it answers.
  const queue = useLatestSave<VenueDetail, FieldChange>({
    keys: FIELD_PARTS,
    apply: (record, change) => withField(record, fieldId, change),
    send: async change => await client.updateField(venueId, fieldId, change),
    onSend: () => {
      setError('')
    },
    onAnswer: notice => {
      if (notice !== '') onNotice?.(notice)
    },
    onFailure: failure => {
      setError(
        failure instanceof Error && failure.message !== ''
          ? failure.message
          : 'That could not be saved. Try again.'
      )
    }
  })
  const { mark, outside, snapshot } = queue
  // A week's field low on the screen scrolls above a phone's keyboard.
  const page = useRef<React.ComponentRef<typeof ScrollView>>(null)
  const scrollToKeyboard = useMemo(() => scrollPageToKeyboard(page), [])
  const save = (change: FieldChange, done: string): void => {
    queue.save(change, done).catch(() => undefined)
  }
  const begin = useLatestRequest()
  useEffect(() => {
    const current = begin()
    setError('')
    const since = mark()
    const went = kept.stamp()
    client.venue(venueId).then(
      found => {
        if (!current()) return
        outside(kept.over(found, went), since)
        setName(found.fields.find(field => field.id === fieldId)?.name ?? '')
      },
      () => {
        if (current()) setError('The field could not load. Try again.')
      }
    )
  }, [client, venueId, fieldId, revision, begin, mark, outside, kept])
  const venue = queue.latest
  const field: VenueField | undefined = venue?.fields.find(
    item => item.id === fieldId
  )
  const errorLine = useErrorLine(error, field != null)
  // The field's hours as windows, the same array while their parts are:
  // each week keeps its hours, and draws nothing, as the name is typed.
  const ownWindows = field?.windows
  const ownHourList = field?.hours
  const venueWindows = venue?.defaultWindows
  const venueHours = venue?.defaultHours
  const fieldWindows = useMemo(
    () =>
      ownWindows ??
      (ownWindows === undefined && ownHourList != null
        ? weeklyWindow(ownHourList)
        : (venueWindows ?? weeklyWindow(venueHours ?? []))),
    [ownWindows, ownHourList, venueWindows, venueHours]
  )
  if (venue == null || field == null)
    return (
      // The loaded screen's own Screen, which keeps the scroll ref it
      // mounted with.
      <Screen scrollRef={page}>
        {venue != null ? (
          <View style={styles.page}>
            <Text style={styles.sentence}>
              This field has been deleted. Games already booked on it stay.
            </Text>
            {onGone != null && (
              <Button label="Back to venue" onPress={onGone} />
            )}
          </View>
        ) : error === '' ? (
          <ActivityIndicator accessibilityLabel="Loading field" />
        ) : (
          <View style={styles.page}>
            <Text accessibilityRole="alert" style={styles.error}>
              {error}
            </Text>
            <Button
              label="Retry"
              onPress={() => {
                setRevision(value => value + 1)
              }}
            />
          </View>
        )}
      </Screen>
    )
  const editable = venue.rights.canEdit
  // The field a venue is made with keeps its name until a claim on the venue
  // counts: nobody renames it before then.
  const nameLocked = field.name === MAIN_FIELD && venue.owners.length === 0
  const pin = field.pin ?? {
    latitude: venue.map.latitude,
    longitude: venue.map.longitude
  }
  const ownHours = ownsHours(field)
  // The league the field acts for, as its venue would: the route's, else the
  // one its League row shows. None for a league that owns the venue.
  const acting = actingUse(venue.uses, leagueId, chosenLeague)
  const leagueRow = leagueId == null && venue.uses.length > 1
  const usedIds =
    usingWrite != null && usingWrite.leagueId === acting?.leagueId
      ? usingWrite.fieldIds
      : (acting?.fieldIds ?? [])
  // The switch sends this field turned on or off, never the list it read,
  // so a field of the venue another admin listed since stays listed.
  const setFieldUsed = (on: boolean): void => {
    if (acting == null) return
    const asked = {
      ...acting,
      fieldIds: venue.fields
        .map(item => item.id)
        .filter(id => (id === fieldId ? on : usedIds.includes(id)))
    }
    setUsingWrite(asked)
    setError('')
    client
      .saveVenueUse(acting.leagueId, venueId, {
        addedFieldIds: on ? [fieldId] : [],
        removedFieldIds: on ? [] : [fieldId]
      })
      .then(
        answer => {
          // Kept for a load read before it, and taken over the record held
          // now. A field save in flight sets only the fields when it
          // answers, so it never puts the old use back.
          kept.keep(answer)
          const held = snapshot()
          if (held != null) outside(withUse(held, answer), mark())
          setUsingWrite(null)
        },
        (failure: unknown) => {
          setUsingWrite(null)
          setError(
            failure instanceof Error && failure.message !== ''
              ? failure.message
              : 'That could not be saved. Try again.'
          )
        }
      )
  }
  // An owner sets the field up in steps; anyone else sees the same sections
  // unnumbered.
  const steps = stepNumbers(
    venue.rights.owns
      ? (['place', 'sizes', 'windows', 'blackouts'] as const)
      : []
  )
  const changePhoto = (): void => {
    pickPhoto().then(
      picture => {
        if (picture != null) save({ photo: picture }, 'Photo saved.')
      },
      (failure: unknown) => {
        setError(
          failure instanceof Error
            ? failure.message
            : 'That photo could not be read.'
        )
      }
    )
  }
  // The field's dates, as its Dates row shows them and its calendar sets them.
  const range = {
    startsOn: field.startsOn,
    endsOn: field.endsOn,
    onChoose: ({ startsOn, endsOn }: { startsOn: string; endsOn: string }) => {
      save({ startsOn, endsOn }, 'Dates saved.')
    },
    onClear:
      field.startsOn == null && field.endsOn == null
        ? undefined
        : () => {
            save({ startsOn: null, endsOn: null }, 'Dates cleared.')
          }
  }
  return (
    <Screen scrollRef={page}>
      <MoveScope
        style={styles.page}
        arrangement={dateArrangement({
          error: errorLine,
          windows: fieldWindows,
          blackouts: [...venue.defaultBlackouts, ...field.blackouts],
          timedBlackouts: [
            ...venue.defaultTimedBlackouts,
            ...field.timedBlackouts
          ]
        })}
      >
        <Card style={styles.hero}>
          <PlacePhoto
            uri={field.photoUrl}
            name={field.name}
            onChangePhoto={editable ? changePhoto : undefined}
          />
          <Text accessibilityRole="header" style={styles.name}>
            {field.name}
          </Text>
          <Text style={styles.sentence}>{venue.name}</Text>
        </Card>
        <Reveal resizes shown={errorLine !== ''} gapBefore={theme.rem(1)}>
          <InPlaceFade id={errorLine} hold>
            <Text accessibilityRole="alert" style={styles.error}>
              {errorLine}
            </Text>
          </InPlaceFade>
        </Reveal>
        {acting != null && (
          // The venue's use card, for this field: no header, not a step.
          <Moved>
            <CardThemeScope>
              <ListCard>
                {leagueRow && (
                  <SettingChoiceRow
                    label="League"
                    options={byLeagueName(venue.uses).map(use => ({
                      id: use.leagueId,
                      label: use.leagueName
                    }))}
                    selected={acting.leagueId}
                    disabled={usingWrite != null}
                    onSelect={setChosenLeague}
                  />
                )}
                <SettingToggleRow
                  label="Use this field for scheduling"
                  value={usedIds.includes(fieldId)}
                  disabled={usingWrite != null}
                  onChange={setFieldUsed}
                />
              </ListCard>
            </CardThemeScope>
          </Moved>
        )}
        {editable && (
          <Moved style={styles.section}>
            <TextField
              label="Field name"
              value={name}
              onChangeText={setName}
              maxLength={100}
              autoCapitalize="words"
              locked={nameLocked}
            />
            {nameLocked && (
              <Text style={styles.lockedNote}>
                This field can be renamed once the venue is claimed.
              </Text>
            )}
            {!nameLocked &&
              (savingName ||
                (name.trim() !== field.name && name.trim() !== '')) && (
                <Button
                  label="Save name"
                  busy={savingName}
                  onPress={() => {
                    // In view and busy until its own change answers, though
                    // the field shows the new name from the press.
                    setSavingName(true)
                    queue.save({ name: name.trim() }, 'Name saved.').then(
                      () => {
                        setSavingName(false)
                      },
                      () => {
                        setSavingName(false)
                      }
                    )
                  }}
                />
              )}
          </Moved>
        )}
        <Moved style={styles.section}>
          <StepHeader step={steps.place} title="Where it is" />
          <Text style={styles.sentence}>
            {editable
              ? 'Drag the pin onto the field itself, so teams find the right diamond.'
              : field.pin == null
                ? 'The pin marks the venue.'
                : 'The pin marks the field.'}
          </Text>
          <PinMap
            settings={{
              ...pin,
              googleMapsApiKey: venue.map.googleMapsApiKey,
              editable
            }}
            onMove={moved => {
              save({ pin: moved }, 'Pin saved.')
            }}
          />
        </Moved>
        <Moved style={styles.section}>
          <StepHeader step={steps.sizes} title="Field sizes" />
          {field.sizes.length === 0 && (
            <Text style={styles.sentence}>Practice only</Text>
          )}
          <CardThemeScope>
            <ListCard>
              {FIELD_SIZES.map(size => (
                <CheckRow
                  key={size}
                  label={fieldSizeLabel(size)}
                  checked={field.sizes.includes(size)}
                  disabled={!editable}
                  onToggle={() => {
                    const next = field.sizes.includes(size)
                      ? field.sizes.filter(item => item !== size)
                      : [...field.sizes, size]
                    save({ sizes: next }, 'Sizes saved.')
                  }}
                />
              ))}
            </ListCard>
          </CardThemeScope>
        </Moved>
        <View style={styles.section}>
          <Moved style={styles.section}>
            <StepHeader step={steps.windows} title="Date windows" />
            {!editable && (
              // Why its date controls below are dimmed.
              <Text style={styles.sentence}>
                Only the venue’s owners change this field’s dates, hours and
                blackout days.
              </Text>
            )}
            <FieldDates range={range} disabled={!editable} />
            <Text style={styles.sentence}>
              Dates do not repeat: set them again each year.
            </Text>
            {editable && (
              <SegmentedPill
                options={[
                  { id: 'venue', label: 'Venue hours' },
                  { id: 'own', label: 'Its own hours' }
                ]}
                selected={ownHours ? 'own' : 'venue'}
                onSelect={id => {
                  if ((id === 'own') === ownHours) return
                  // In the field's one queue: it follows a save of the week
                  // asked before it, and is the field's last.
                  save(
                    {
                      windows:
                        id === 'own'
                          ? (venue.defaultWindows ??
                            weeklyWindow(venue.defaultHours))
                          : null
                    },
                    id === 'own'
                      ? 'This field now keeps its own hours.'
                      : 'This field now uses the venue’s hours.'
                  )
                }}
                accessibilityLabel="Venue hours or its own"
              />
            )}
          </Moved>
          <DateWindowsEditor
            label="Field hours"
            value={fieldWindows}
            empty="No date windows: open every day, all day."
            disabled={!editable || !ownHours}
            readOnly={!editable || !ownHours}
            saving={queue.pending != null && 'windows' in queue.pending}
            scrollToKeyboard={scrollToKeyboard}
            onChange={windows => {
              // Once the field is on the venue's hours, a save its week
              // asks is dropped.
              const now = snapshot()?.fields.find(item => item.id === fieldId)
              if (now == null || !ownsHours(now)) return
              save({ windows }, 'Time windows saved.')
            }}
          />
        </View>
        <View style={styles.section}>
          <Moved>
            <StepHeader step={steps.blackouts} title="Blackout dates" />
          </Moved>
          {(venue.defaultBlackouts.length > 0 ||
            venue.defaultTimedBlackouts.length > 0) && (
            <>
              <Moved>
                <Text style={styles.sentence}>
                  The venue is also closed on these days:
                </Text>
              </Moved>
              <BlackoutRangeList
                dates={venue.defaultBlackouts}
                timedValue={venue.defaultTimedBlackouts}
              />
              <Moved>
                <Text style={styles.sentence}>
                  This field’s own blackout days:
                </Text>
              </Moved>
            </>
          )}
          <BlackoutDatesEditor
            value={field.blackouts}
            timedValue={field.timedBlackouts}
            onTimedChange={timedBlackouts => {
              save({ timedBlackouts }, 'Blackout days saved.')
            }}
            disabled={!editable}
            empty="No blackout days for this field."
            onChange={dates => {
              save({ blackouts: dates }, 'Blackout days saved.')
            }}
          />
        </View>
        <LeagueTimeWindowsList
          client={client}
          venueId={venueId}
          fieldId={fieldId}
          signedIn={signedIn}
          onOpenLeague={openLeagueTimes}
        />
      </MoveScope>
    </Screen>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  page: { gap: theme.rem(1), paddingBottom: theme.rem(6) },
  hero: { gap: theme.rem(0.5) },
  name: {
    fontFamily: theme.primaryTextFont,
    fontSize: theme.rem(1.5),
    color: theme.primaryTextColor
  },
  section: { gap: theme.rem(0.75) },
  sentence: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.9375),
    color: theme.secondaryTextColor
  },
  // A read-only value's reason, as the game form's venue fields give theirs.
  lockedNote: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.8125),
    color: theme.secondaryTextColor
  },
  error: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.9375),
    color: theme.dangerColor
  }
}))

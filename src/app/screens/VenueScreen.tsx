import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ActivityIndicator,
  Pressable,
  type ScrollView,
  Switch,
  Text,
  View
} from 'react-native'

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
  useErrorLine
} from '../components/Moved'
import { PickerDialog } from '../components/PickerDialog'
import { PinMap } from '../components/PinMap'
import { PlacePhoto } from '../components/PlacePhoto'
import { Reveal } from '../components/Reveal'
import { useSceneReveals } from '../components/sceneShown'
import { SettingChoiceRow } from '../components/settings/SettingChoiceRow'
import { SettingToggleRow } from '../components/settings/SettingToggleRow'
import { useConfirmedAction } from '../components/useConfirmedAction'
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

/**
 * One venue: its photo, owners and fields, and what the person may do with
 * it. An owner edits it here; anyone else can claim it or ask to co-own it.
 */
export function VenueScreen({
  client,
  venueId,
  placeId,
  leagueId,
  onOpenField,
  onClaimed,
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
  /** A Google place became a registry venue: open it by its own id. */
  onClaimed: (venueId: string) => void
  /** A save or a claim went through: the shell's notice over the page. */
  onNotice?: (message: string) => void
  pickPhoto?: typeof pickAccountPhoto
  openDirections?: typeof openEventDirections
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const [error, setError] = useState('')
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
      setError(failureText(failure))
    }
  })
  const { mark, outside, save, snapshot } = venue
  const detail = venue.latest
  const errorLine = useErrorLine(error, detail != null)
  // A week's field low on the screen scrolls above a phone's keyboard.
  const page = useRef<React.ComponentRef<typeof ScrollView>>(null)
  const scrollToKeyboard = useMemo(() => scrollPageToKeyboard(page), [])
  const [revision, setRevision] = useState(0)
  const [choosingLeague, setChoosingLeague] = useState<'claim' | 'request'>()
  const [addingField, setAddingField] = useState(false)
  const [switchTime, setSwitchTime] = useState<string>()
  const begin = useLatestRequest()
  const confirm = useConfirmedAction(client, venueId ?? placeId ?? '')
  // A field's screen, pushed over this one, renames and resizes it.
  const reveals = useSceneReveals()
  useEffect(() => {
    const current = begin()
    setError('')
    const since = mark()
    const went = kept.stamp()
    const read =
      venueId != null
        ? client.venue(venueId)
        : client.venueForPlace(placeId ?? '')
    read.then(
      found => {
        if (current()) outside(kept.over(found, went), since)
      },
      (failure: unknown) => {
        if (current())
          setError(
            failure instanceof Error && failure.message !== ''
              ? failure.message
              : 'The venue could not load. Try again.'
          )
      }
    )
  }, [client, venueId, placeId, revision, reveals, begin, mark, outside, kept])
  const run = useCallback(
    async (
      write: () => Promise<VenueDetail>,
      done?: string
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
        setError(failureText(failure))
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
  if (detail == null)
    return (
      // The loaded screen's own Screen, which keeps the scroll ref it
      // mounted with.
      <Screen scrollRef={page}>
        {error === '' ? (
          <ActivityIndicator accessibilityLabel="Loading venue" />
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
  const claim = async (leagueId: string): Promise<void> => {
    const next = await run(
      async () =>
        id == null
          ? await client.claimPlace(detail.placeId, leagueId)
          : await client.claimVenue(id, leagueId),
      rights.canRequest
        ? 'Your request to co-own this venue was sent.'
        : 'Claimed. The claim is approved in 7 days, or sooner by a site administrator.'
    )
    if (id == null && next?.id != null) onClaimed(next.id)
  }
  // The league the screen acts for, and its use of the venue's live fields:
  // the venue's one switch on a venue with one, each field's on one with
  // more. Nothing for a place not in the registry or a venue with no field.
  const acting = actingUse(detail.uses, leagueId, chosenLeague)
  const usable = id != null && acting != null && detail.fields.length > 0
  const leagueRow = leagueId == null && detail.uses.length > 1
  const usedIds =
    usingWrite != null && usingWrite.leagueId === acting?.leagueId
      ? usingWrite.fieldIds
      : (acting?.fieldIds ?? [])
  const fieldSwitches = usable && detail.fields.length > 1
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
          setError(failureText(failure))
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
      disabled={usingWrite != null}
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
    else setChoosingLeague(kind)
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
        setError(
          failure instanceof Error
            ? failure.message
            : 'That photo could not be read.'
        )
      }
    )
  }
  return (
    <Screen scrollRef={page}>
      <MoveScope
        style={styles.page}
        arrangement={dateArrangement({
          error: errorLine,
          windows: defaultWindows,
          blackouts: detail.defaultBlackouts,
          timedBlackouts: detail.defaultTimedBlackouts
        })}
      >
        <Card style={styles.hero}>
          <PlacePhoto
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
          <View style={styles.pills}>
            {detail.owners.map(owner => (
              <Badge key={owner.claimId} label={owner.name} tone="win" />
            ))}
            {detail.owners.length === 0 &&
              detail.claims.some(item => item.status === 'pending') && (
                <Badge label="Claim pending" tone="honour" />
              )}
            {detail.owners.length === 0 &&
              !detail.claims.some(item => item.status === 'pending') && (
                <Badge label="Unclaimed" />
              )}
          </View>
        </Card>
        <Reveal resizes shown={errorLine !== ''} gapBefore={theme.rem(1)}>
          <InPlaceFade id={errorLine} hold>
            <Text accessibilityRole="alert" style={styles.error}>
              {errorLine}
            </Text>
          </InPlaceFade>
        </Reveal>
        {usable && (leagueRow || detail.fields.length === 1) && (
          // A lone setting's card, with no header: not one of the steps.
          <Moved>
            <CardThemeScope>
              <ListCard>
                {leagueRow && (
                  <SettingChoiceRow
                    label="League"
                    options={byLeagueName(detail.uses).map(use => ({
                      id: use.leagueId,
                      label: use.leagueName
                    }))}
                    selected={acting.leagueId}
                    disabled={usingWrite != null}
                    onSelect={setChosenLeague}
                  />
                )}
                {detail.fields.length === 1 && (
                  // A venue with one field is one choice: its switch is that
                  // field's.
                  <SettingToggleRow
                    label="Use this venue for scheduling"
                    value={usedIds.includes(detail.fields[0].id)}
                    disabled={usingWrite != null}
                    onChange={on => {
                      setUsed(detail.fields[0].id, on)
                    }}
                  />
                )}
              </ListCard>
            </CardThemeScope>
          </Moved>
        )}
        {(rights.canClaim || rights.canRequest) && (
          <Moved style={styles.section}>
            <Text style={styles.sentence}>
              {rights.canClaim
                ? 'Claim this venue for your league to set up its available field times and to prevent conflicts with other leagues. A site administrator is told, and the claim is approved after 7 days unless they decide sooner.'
                : 'Other leagues own this venue. Ask to co-own it: its owners or a site administrator decide, and the request is approved after 7 days otherwise.'}
            </Text>
            <Button
              label={rights.canClaim ? 'Claim' : 'Request to co-own'}
              busy={busy}
              onPress={() => {
                startClaim(rights.canClaim ? 'claim' : 'request')
              }}
            />
          </Moved>
        )}
        {rights.claimBlocked != null && (
          <Moved>
            <Text style={styles.sentence}>{rights.claimBlocked}</Text>
          </Moved>
        )}
        {id != null && (
          <Moved style={styles.section}>
            <StepHeader
              step={steps.fields}
              title="Fields"
              note={String(detail.fields.length)}
            />
            {detail.fields.length === 0 && !rights.canEdit ? (
              <Text style={styles.sentence}>
                No fields have been set up here yet.
              </Text>
            ) : (
              <ActionList bounded>
                {detail.fields.map(field => (
                  <ActionRow
                    key={field.id}
                    title={field.name}
                    detail={sizesLabel(field.sizes)}
                    onOpen={() => {
                      onOpenField(id, field.id, leagueId ?? acting?.leagueId)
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
                ))}
                {/* An editor adds a field from the last row, the one way to. */}
                {rights.canEdit && (
                  <ActionRow
                    key="add"
                    title="Add field"
                    leading={<Emblem fallback="" icon="add" />}
                    onOpen={() => {
                      setAddingField(true)
                    }}
                    openLabel="Add field"
                  />
                )}
              </ActionList>
            )}
          </Moved>
        )}
        {id != null && rights.canEdit && (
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
        )}
        {id != null && rights.canEdit && (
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
        )}
        {id != null && rights.canEdit && (
          <Moved style={styles.section}>
            <StepHeader title="Venue settings" />
            <CardThemeScope>
              <ListCard>
                <ActionRow
                  title="Size switch time"
                  detail={`${detail.sizeSwitchMinutes} minutes to change a field from one size to another`}
                  onOpen={() => {
                    setSwitchTime(String(detail.sizeSwitchMinutes))
                  }}
                  openLabel="Change size switch time"
                />
              </ListCard>
            </CardThemeScope>
          </Moved>
        )}
        {decidable.length > 0 && (
          <Moved style={styles.section}>
            <StepHeader title="Requests" note={String(decidable.length)} />
            <ActionList bounded>
              {decidable.map(item => (
                <ActionRow
                  key={item.id}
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
              ))}
            </ActionList>
          </Moved>
        )}
        {(detail.owners.length > 0 || pendingMine.length > 0) && id != null && (
          <Moved style={styles.section}>
            <StepHeader
              title="Owners"
              note={
                pendingMine.length === 0
                  ? String(detail.owners.length)
                  : `${detail.owners.length} · ${pendingMine.length} pending`
              }
            />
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
                  <ActionRow
                    key={row.claimId}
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
              })}
            </ActionList>
          </Moved>
        )}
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
      {choosingLeague != null && (
        <ChoiceSheet
          title={choosingLeague === 'claim' ? 'Claim for' : 'Co-own for'}
          choices={rights.claimLeagues.map(league => ({
            label: league.name,
            onPress: () => {
              claim(league.id).catch(() => undefined)
            }
          }))}
          onClose={() => {
            setChoosingLeague(undefined)
          }}
        />
      )}
      {addingField && id != null && (
        <AddFieldSheet
          onCancel={() => {
            setAddingField(false)
          }}
          onAdd={async (name, sizes) => {
            const next = await run(
              async () => await client.createField(id, { name, sizes }),
              `${name} added.`
            )
            if (next != null) setAddingField(false)
          }}
        />
      )}
      {switchTime != null && id != null && (
        <PickerDialog
          onClose={() => {
            setSwitchTime(undefined)
          }}
        >
          <View style={styles.sheet}>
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
            <Button
              label="Save"
              busy={savingSwitch}
              disabled={!/^\d{1,3}$/.test(switchTime)}
              onPress={() => {
                // The dialog waits on its own change, and stays open with
                // the error when it is refused.
                setSavingSwitch(true)
                save(
                  { sizeSwitchMinutes: Number(switchTime) },
                  'Size switch time saved.'
                ).then(
                  () => {
                    setSavingSwitch(false)
                    setSwitchTime(undefined)
                  },
                  () => {
                    setSavingSwitch(false)
                  }
                )
              }}
            />
            <CancelAction
              onPress={() => {
                setSwitchTime(undefined)
              }}
            />
          </View>
        </PickerDialog>
      )}
    </Screen>
  )
}

/** Names a new field and the sizes it can be set up in. */
function AddFieldSheet({
  onAdd,
  onCancel
}: {
  onAdd: (name: string, sizes: FieldSize[]) => Promise<void>
  onCancel: () => void
}): React.ReactElement {
  const styles = getStyles(useTheme())
  const [name, setName] = useState('')
  const [sizes, setSizes] = useState<FieldSize[]>([])
  const [saving, setSaving] = useState(false)
  return (
    <PickerDialog onClose={onCancel}>
      <View style={styles.sheet}>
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
        <CancelAction onPress={onCancel} />
      </View>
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
  decisions: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: theme.rem(0.5)
  },
  sheet: { gap: theme.rem(1) }
}))

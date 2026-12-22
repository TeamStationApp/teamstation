import React, {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import { Platform, Text, View } from 'react-native'
import Animated, { LayoutAnimationConfig } from 'react-native-reanimated'

import type { TeamStationClient } from '../../common/api'
import type {
  GroupKind,
  GroupPicture,
  GroupRef
} from '../../common/groupCreation'
import type { ParentAction } from '../../common/groupLinks'
import type { Locality } from '../../common/locality'
import type { PublicGroup } from '../../common/publicGroups'
import { seasonTimeFrames } from '../../common/seasonTimeFrames'
import { Button, Card, ListCard, Screen, TextField } from '../components'
import { CardThemeScope } from '../components/ActionRow'
import type { ButtonProps } from '../components/Button'
import { DateRangeDialog, DateRangeRow } from '../components/DateRangeRow'
import { GroupPictureChooser } from '../components/GroupPictureChooser'
import { InPlaceFade } from '../components/InPlaceFade'
import { LocationRow } from '../components/LocationRow'
import { Modal } from '../components/Modal'
import { useMovedTransition } from '../components/presenceMotion'
import { RadioRows } from '../components/RadioRows'
import { Reveal } from '../components/Reveal'
import {
  moveScreenReader,
  useScreenReaderWatch
} from '../components/screenReader'
import { useFadeThrough } from '../components/useFadeThrough'
import { useMotionPreference } from '../components/useMotionPreference'
import { lstrings } from '../locales/strings'
import { offlineCreateFailure } from '../sync/useOffline'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { LocationScreen } from './LocationScreen'
import { type ParentChoice, ParentChooser } from './ParentChooser'

/** What was made: a league, division or team, or a league's season. */
export type CreatedGroup = GroupRef | { kind: 'season'; id: string }

export interface CreateGroupScreenProps {
  client: TeamStationClient
  /** A season is made in its league, the `parent`. */
  kind: GroupKind | 'season'
  parent?: GroupRef
  custodian?: GroupRef
  /** A division made in this season of its league `parent`: no date step. */
  seasonId?: string
  initialLocality?: Locality
  onCreated: (group: CreatedGroup) => void
  onCancel: () => void
}

export function CreateGroupScreen({
  client,
  kind,
  parent,
  custodian,
  seasonId,
  initialLocality,
  onCreated,
  onCancel
}: CreateGroupScreenProps): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  // The group the form's group steps make; a season reaches none of them.
  const groupKind: GroupKind = kind === 'season' ? 'league' : kind
  // Created from Home, with no parent given, a team or division can still be
  // taken in by the leagues and divisions its creator administers: those are
  // offered as the last step, when there are any.
  const asksParents =
    kind !== 'league' &&
    kind !== 'season' &&
    parent == null &&
    custodian == null
  const [administered, setAdministered] = useState<PublicGroup[]>([])
  useEffect(() => {
    if (!asksParents) return
    let active = true
    client.ownGroups('admin').then(
      groups => {
        if (active) setAdministered(groups)
      },
      // Without the list the group is simply created without a parent.
      () => undefined
    )
    return () => {
      active = false
    }
  }, [asksParents, client])
  const adminLeagues = administered.filter(group => group.kind === 'league')
  const adminDivisions =
    kind === 'team'
      ? administered.filter(group => group.kind === 'division')
      : []
  const [parents, setParents] = useState<ParentChoice>({ divisionIds: [] })
  const steps = [
    ...(kind === 'league'
      ? ['name', 'location', 'photo']
      : kind === 'season'
        ? // Its dates, with the league's timezone: no timezone to ask.
          ['name', 'range']
        : kind === 'division'
          ? [
              'name',
              // In a season, it takes the season's dates.
              ...(seasonId == null ? ['range'] : []),
              // Made in a league, it shows the league's picture until one
              // is chosen in its settings.
              ...(parent?.kind === 'league' ? [] : ['photo'])
            ]
          : ['name', 'location', 'photo']),
    ...(asksParents && adminLeagues.length + adminDivisions.length > 0
      ? ['parents']
      : [])
  ]
  const [position, setPosition] = useState(0)
  const step = steps[position]
  const [name, setName] = useState('')
  const [locality, setLocality] = useState<Locality | undefined>(
    initialLocality
  )
  // Each dialog stays drawn once opened, so it leaves the way it came; a
  // count of its openings starts what it holds afresh at each.
  const [locationOpen, setLocationOpen] = useState(false)
  const [locationOpening, setLocationOpening] = useState(0)
  // What the sheet opened on, which it goes on reading as it leaves.
  const [locationWas, setLocationWas] = useState(locality)
  const [timezone, setTimezone] = useState(
    Intl.DateTimeFormat().resolvedOptions().timeZone
  )
  const [contextPending, setContextPending] = useState(
    parent != null || custodian != null
  )
  const [contextError, setContextError] = useState('')
  const [contextRetry, setContextRetry] = useState(0)
  // By what it is, not by the object: a host may give a new one each time it
  // draws, and the details are read once.
  const contextKind = (parent ?? custodian)?.kind
  const contextId = (parent ?? custodian)?.id
  const context = useMemo(
    (): GroupRef | undefined =>
      contextKind == null || contextId == null
        ? undefined
        : { kind: contextKind, id: contextId },
    [contextKind, contextId]
  )
  useEffect(() => {
    let active = true
    if (context == null) {
      setContextPending(false)
      return
    }
    // A retry's old error goes as the loading line comes, in its place.
    setContextError('')
    setContextPending(true)
    client
      .group(context)
      .then(
        detail => {
          if (!active) return
          const inherited =
            detail.group.locality ??
            detail.parents.find(group => group.kind === 'league')?.locality ??
            undefined
          if (kind === 'team' && inherited != null)
            setLocality(value => value ?? inherited)
          if (
            (kind === 'division' || kind === 'season') &&
            inherited?.timezone != null
          )
            setTimezone(inherited.timezone)
          setContextError('')
        },
        (error: unknown) => {
          if (active)
            setContextError(
              error instanceof Error
                ? error.message
                : 'Parent details could not load. Retry.'
            )
        }
      )
      .finally(() => {
        if (active) setContextPending(false)
      })
    return () => {
      active = false
    }
  }, [client, context, kind, contextRetry])
  const [picture, setPicture] = useState<GroupPicture | undefined>()
  const [range, setRange] = useState<
    { startsOn: string; endsOn: string } | undefined
  >()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const locked = useRef(false)
  const submitted = useRef<{ body: string; key: string } | undefined>(undefined)
  // The range as the Dates card reads it: with Reduce Motion on, the card
  // takes a new one, which may be of two lines where the old was of one,
  // while faded out.
  const [dates, setDates] = useState(range)
  const { style: datesFade, through: throughDates } = useFadeThrough()
  const chooseRange = (next: { startsOn: string; endsOn: string }): void => {
    setRange(next)
    throughDates(true, () => {
      setDates(next)
    })
  }
  const [presets] = useState(() => seasonTimeFrames())
  const [dating, setDating] = useState(false)
  const [datingOpening, setDatingOpening] = useState(0)
  const [photoError, setPhotoError] = useState('')
  const valid =
    step === 'name'
      ? name.trim().length > 0 && name.trim().length <= 120
      : step === 'location'
        ? locality != null
        : step === 'photo'
          ? picture != null
          : step === 'parents'
            ? true
            : range != null
  /**
   * One retry key for one set of details: a Retry of the same details sends
   * it again, so a create that was made but whose answer was lost answers
   * as it first did; changed details make a new one.
   */
  const retryKey = (fields: object): string => {
    const serialized = JSON.stringify(fields)
    if (submitted.current?.body !== serialized)
      submitted.current = {
        body: serialized,
        key: `create-${Date.now()}-${Math.random().toString(36).slice(2)}`
      }
    return submitted.current.key
  }
  /** A season of the league it is made in, with its dates. */
  const saveSeason = async (): Promise<void> => {
    if (parent == null || range == null) return
    const fields = {
      leagueId: parent.id,
      name,
      startsOn: range.startsOn,
      endsOn: range.endsOn,
      timezone
    }
    const created = await client.createSeason({
      ...fields,
      idempotencyKey: retryKey({ kind: 'season', ...fields })
    })
    onCreated({ kind: 'season', id: created.id })
  }
  const save = async (): Promise<void> => {
    if (locked.current) return
    locked.current = true
    setBusy(true)
    setError('')
    if (kind === 'season') {
      try {
        await saveSeason()
      } catch (error) {
        setError(
          offlineCreateFailure(client, error) ??
            (error instanceof Error
              ? error.message
              : 'The season could not be created. Retry.')
        )
      } finally {
        locked.current = false
        setBusy(false)
      }
      return
    }
    // The first division chosen is the parent the group is created under (its
    // league follows from it); every other choice is linked straight after.
    const chosenParent: GroupRef | undefined =
      parent ??
      (parents.divisionIds[0] != null
        ? { kind: 'division', id: parents.divisionIds[0] }
        : parents.leagueId != null
          ? { kind: 'league', id: parents.leagueId }
          : undefined)
    const fields = {
      kind: groupKind,
      name,
      locality,
      parent: chosenParent,
      picture,
      startsOn: range?.startsOn,
      endsOn: range?.endsOn,
      timezone,
      ...(custodian == null ? {} : { external: true, custodian }),
      ...(seasonId == null ? {} : { seasonId })
    }
    try {
      const created = await client.createGroup({
        ...fields,
        idempotencyKey: retryKey(fields)
      })
      const more: ParentAction[] = parents.divisionIds.slice(1).map(id => ({
        operation: 'attach',
        child: { kind: groupKind, id: created.id },
        parent: { kind: 'division', id }
      }))
      if (more.length > 0)
        try {
          await client.changeParents(await client.parentPreview(more))
        } catch (error) {
          throw new Error(
            `${name.trim()} was created, but not every division could take it in: ${error instanceof Error ? error.message : 'retry'}. Retry to add the rest.`
          )
        }
      onCreated({ kind: groupKind, id: created.id })
    } catch (error) {
      setError(
        offlineCreateFailure(client, error) ??
          (error instanceof Error
            ? error.message
            : 'The group could not be created. Retry.')
      )
    } finally {
      locked.current = false
      setBusy(false)
    }
  }
  const reduced = useMotionPreference(true)
  // With Reduce Motion on, the card takes another step's height faded out,
  // drawn anew: nothing in it moves, or goes on leaving, as it fades in.
  const { style: seen, through } = useFadeThrough()
  const [drawing, setDrawing] = useState(0)
  // The card's two buttons as now drawn: the one going on, the one going back.
  const buttons = useRef<PressedNode[]>([])
  // The button the focus was on as the step turned, or on a phone the one
  // pressed, and which of the two it was: its new self takes the focus.
  const held = useRef<{ at: number; node: PressedNode } | undefined>(undefined)
  useScreenReaderWatch()
  // The step it stands at once what is still fading out has changed.
  const heading = useRef(0)
  const turn = (by: 1 | -1): void => {
    heading.current = Math.max(0, heading.current + by)
    through(true, () => {
      const at =
        Platform.OS === 'web'
          ? buttons.current.findIndex(
              node =>
                (node as unknown as Element | null) === document.activeElement
            )
          : by > 0
            ? 0
            : 1
      held.current = at < 0 ? undefined : { at, node: buttons.current[at] }
      if (reduced) setDrawing(count => count + 1)
      setError('')
      setPosition(heading.current)
    })
  }
  useLayoutEffect(() => {
    const was = held.current
    held.current = undefined
    if (was == null) return
    const now = buttons.current[was.at]
    if (now == null || now === was.node) return
    if (Platform.OS === 'web') {
      const node = now as unknown as HTMLElement
      node.focus()
      return
    }
    // Drawn from nothing: a screen reader passes over it until it has faded in.
    const timer = setTimeout(() => {
      moveScreenReader(now)
    }, FADED_IN_MS)
    return () => {
      clearTimeout(timer)
    }
  }, [position, drawing])
  const advance = (): void => {
    // On its way to a step whose own check is still to pass.
    if (heading.current > position) return
    if (heading.current < steps.length - 1) {
      turn(1)
      return
    }
    setError('')
    save().catch(() => undefined)
  }
  const title =
    step === 'parents'
      ? kind === 'division'
        ? 'Add Division to League'
        : 'Add Team to Division or League'
      : `Create ${custodian == null ? '' : 'Placeholder '}${kind[0].toUpperCase()}${kind.slice(1)}`
  const gap = theme.rem(CARD_GAP_REM)
  // What stands above the buttons: any of it changing can move them.
  const moved = useMovedTransition(
    JSON.stringify([
      step,
      contextPending,
      contextError,
      error,
      photoError,
      picture?.image != null,
      picture?.initials,
      parents,
      dates
    ])
  )
  /** A step's content, one growing in as the step before collapses out. */
  const stepped = (
    name: string,
    content: () => React.ReactNode
  ): React.ReactElement => (
    <Reveal gentle shown={step === name} gapBefore={gap} style={{ gap }}>
      {step === name && content()}
    </Reveal>
  )
  const preset = presets.find(
    ({ startsOn, endsOn }) =>
      range?.startsOn === startsOn && range?.endsOn === endsOn
  )
  return (
    <Screen>
      <Animated.View style={seen}>
        <LayoutAnimationConfig key={drawing} skipExiting>
          <View>
            <Card style={[styles.card, { gap }]}>
              <InPlaceFade id={title}>
                <Text style={styles.title}>{title}</Text>
              </InPlaceFade>
              {stepped('name', () => (
                <>
                  <TextField
                    label={
                      kind === 'division'
                        ? 'Division name'
                        : kind === 'team'
                          ? 'Team name'
                          : kind === 'season'
                            ? 'Season name'
                            : 'League name'
                    }
                    value={name}
                    onChangeText={setName}
                    placeholder={
                      kind === 'league'
                        ? lstrings.create_league_name_placeholder
                        : kind === 'division'
                          ? 'Majors, Minors, AAA, AA, 10U, 11U'
                          : kind === 'season'
                            ? 'Spring 2027 or Fall 2027'
                            : 'Hawks'
                    }
                  />
                  {kind === 'league' && (
                    <Text style={styles.hint}>
                      Use the name of the organization that organizes divisions
                      and teams on a recurring basis. This name should not
                      represent a time period for a schedule.
                    </Text>
                  )}
                </>
              ))}
              {stepped('location', () => (
                <>
                  <Text style={styles.hint}>
                    Choose this {kind}’s city and state.
                  </Text>
                  <ListCard>
                    <LocationRow
                      value={locality ?? null}
                      onPress={() => {
                        setLocationWas(locality)
                        setLocationOpen(true)
                        setLocationOpening(count => count + 1)
                      }}
                    />
                  </ListCard>
                  {locationOpening > 0 && (
                    <Modal
                      visible={locationOpen}
                      animationType={reduced ? 'fade' : 'slide'}
                      presentationStyle="fullScreen"
                      onRequestClose={() => {
                        setLocationOpen(false)
                      }}
                    >
                      <LocationScreen
                        key={locationOpening}
                        client={client}
                        current={locationWas ?? null}
                        onSave={async value => {
                          // Leaving, it answers no press.
                          if (!locationOpen) return
                          setLocality(value)
                          setLocationOpen(false)
                        }}
                        onCancel={() => {
                          setLocationOpen(false)
                        }}
                      />
                    </Modal>
                  )}
                </>
              ))}
              {stepped('range', () => (
                <View style={styles.options}>
                  <Text style={styles.hint}>
                    Choose a reference time frame. Games can still be scheduled
                    outside it.
                  </Text>
                  <RadioRows
                    label="Time frame"
                    choices={presets.map(({ label }) => ({
                      key: label,
                      label
                    }))}
                    value={preset?.label}
                    onChoose={label => {
                      const chosen = presets.find(at => at.label === label)
                      if (chosen != null)
                        chooseRange({
                          startsOn: chosen.startsOn,
                          endsOn: chosen.endsOn
                        })
                    }}
                  />
                  <CardThemeScope>
                    <Animated.View style={datesFade}>
                      <ListCard>
                        <DateRangeRow
                          title="Dates"
                          startsOn={dates?.startsOn ?? null}
                          endsOn={dates?.endsOn ?? null}
                          emptyText="Not set"
                          onChoose={chooseRange}
                          onOpen={() => {
                            setDating(true)
                            setDatingOpening(count => count + 1)
                          }}
                        />
                      </ListCard>
                    </Animated.View>
                  </CardThemeScope>
                  {/* Beside the card's theme, not in it: the dialog has the screen's background. */}
                  {datingOpening > 0 && (
                    <DateRangeDialog
                      animated
                      visible={dating}
                      opening={datingOpening}
                      startsOn={range?.startsOn ?? null}
                      endsOn={range?.endsOn ?? null}
                      onChoose={chooseRange}
                      onClose={() => {
                        setDating(false)
                      }}
                    />
                  )}
                </View>
              ))}
              {stepped('photo', () => (
                <GroupPictureChooser
                  animated
                  fitInitials
                  group={{ kind: groupKind, id: null }}
                  client={client}
                  name={name}
                  value={picture}
                  onChange={setPicture}
                  onError={setPhotoError}
                />
              ))}
              {stepped('parents', () => (
                <ParentChooser
                  kind={kind === 'division' ? 'division' : 'team'}
                  leagues={adminLeagues}
                  divisions={adminDivisions}
                  choice={parents}
                  onChange={setParents}
                />
              ))}
              <Reveal shown={error !== ''} gapBefore={gap} layout={moved}>
                <Text accessibilityRole="alert" style={styles.error}>
                  {error}
                </Text>
              </Reveal>
              <Reveal shown={contextPending} gapBefore={gap} layout={moved}>
                <Text style={styles.hint}>Loading parent details…</Text>
              </Reveal>
              <Reveal
                shown={contextError !== ''}
                gapBefore={gap}
                layout={moved}
                style={{ gap }}
              >
                <Text accessibilityRole="alert" style={styles.error}>
                  {contextError}
                </Text>
                <Button
                  label="Retry parent details"
                  kind="secondary"
                  onPress={() => {
                    setContextRetry(value => value + 1)
                  }}
                />
              </Reveal>
              <Animated.View layout={moved} style={{ gap }}>
                <StepButton
                  pressRef={node => {
                    // One that has left goes later than its new self came.
                    if (node != null) buttons.current[0] = node
                  }}
                  label={
                    position === steps.length - 1
                      ? `Create ${kind[0].toUpperCase()}${kind.slice(1)}`
                      : 'Continue'
                  }
                  disabled={!valid || contextPending || contextError !== ''}
                  busy={busy}
                  onPress={advance}
                />
                <StepButton
                  pressRef={node => {
                    if (node != null) buttons.current[1] = node
                  }}
                  label={position === 0 ? 'Cancel' : 'Previous step'}
                  kind="secondary"
                  disabled={busy}
                  onPress={() => {
                    position === 0 ? onCancel() : turn(-1)
                  }}
                />
              </Animated.View>
            </Card>
          </View>
        </LayoutAnimationConfig>
      </Animated.View>
    </Screen>
  )
}

/**
 * A button whose words change with the step, one cross-fading over the
 * other.
 */
function StepButton(props: ButtonProps): React.ReactElement {
  return (
    <InPlaceFade id={props.label}>
      <Button {...props} />
    </InPlaceFade>
  )
}

/** A button's own pressable node. */
type PressedNode = Parameters<NonNullable<ButtonProps['pressRef']>>[0]

/** By when a button drawn anew has faded in. */
const FADED_IN_MS = 200

/** The gap between the card's parts, which each brings and takes with it. */
const CARD_GAP_REM = 1

const getStyles = cacheStyles((theme: Theme) => ({
  // With Reduce Motion on, what leaves fades where it stood, which the card,
  // already shorter, would cut off. Nothing in it reaches its corners.
  card: { overflow: 'visible' as const },
  title: {
    fontSize: theme.rem(1.5),
    color: theme.primaryTextColor,
    fontFamily: theme.semiBoldTextFont
  },
  hint: {
    fontSize: theme.rem(0.875),
    lineHeight: theme.rem(1.35),
    color: theme.secondaryTextColor
  },
  options: { gap: theme.rem(CARD_GAP_REM) },
  error: { fontSize: theme.rem(0.875), color: theme.dangerColor }
}))

import React, { useCallback, useEffect, useRef, useState } from 'react'
import { ActivityIndicator, Pressable, Text, View } from 'react-native'

import { eventInfoPath, type TeamStationClient } from '../../common/api'
import {
  asEventInfo,
  type EventInfo,
  type EventLocation,
  playerRsvpCounts,
  type Rsvp
} from '../../common/eventInfo'
import type { UmpireGameBlock } from '../../common/umpireSchedule'
import { placeLabel } from '../../common/venues'
import {
  Button,
  ButtonIcon,
  Card,
  ListRow,
  PersonEmblem,
  SectionHeader
} from '../components'
import { EventMap } from '../components/EventMap'
import { RSVP_COLORS } from '../components/eventRsvpPosition'
import { InPlaceFade } from '../components/InPlaceFade'
import { PlayerRsvpCounts } from '../components/PlayerRsvpCounts'
import { SegmentedPill } from '../components/SegmentedPill'
import { useNoticedRead } from '../hooks/useNoticedRead'
import { useScreenScope } from '../hooks/useScreenScope'
import {
  copyEventAddress,
  openEventDirections,
  openPointDirections
} from '../platform/eventDirections'
import { StoredFirst } from '../sync/storedFirst'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { GameUmpires } from '../umpires/GameUmpires'
import { attendanceSections, attendanceSubtitle } from './eventAttendance'
import {
  eventReplyRows,
  EventRsvpModal,
  type RsvpEvent
} from './EventRsvpModal'

/** How a reply reads, and its colour on the RSVP capsule. */
export function replyLabel(response: Rsvp | null): {
  label: string
  color: string
} {
  return response === 'yes'
    ? { label: 'Yes', color: RSVP_COLORS[0] }
    : response === 'no'
      ? { label: 'No', color: RSVP_COLORS[2] }
      : {
          label: response === 'maybe' ? 'Maybe' : 'No reply',
          color: RSVP_COLORS[1]
        }
}

export function EventInfoTab({
  client,
  eventId,
  event,
  onLoaded,
  umpires,
  onOpenPerson,
  onNotice
}: {
  client: TeamStationClient
  eventId: string
  /** The event the RSVP card's modal answers for; without it the card is read-only. */
  event?: RsvpEvent
  onLoaded?: (info: EventInfo) => void
  umpires?: UmpireGameBlock | null
  /** Opens an umpire's league card from the Umpires section. */
  onOpenPerson?: (userId: string, name: string) => void
  /**
   * Shows a passing notice (the address copied, or directions that cannot
   * open) over the page, as the app's toast: it never pushes the tab down.
   * A failure comes with the error tone, so it never reads as a confirmation.
   */
  onNotice?: (message: string, tone?: 'error') => void
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const [info, setInfo] = useState<EventInfo>()
  const [error, setError] = useState('')
  const [selectedTeam, setSelectedTeam] = useState<string>()
  const [replying, setReplying] = useState(false)
  const [location, setLocation] = useState<EventLocation>()
  const [mapError, setMapError] = useState('')
  // Google is down: the event simply has no map, and says nothing about it.
  const [noMap, setNoMap] = useState(false)
  const [mapRetry, setMapRetry] = useState(0)
  const generation = useRef(0)
  const live = useRef(true)
  useEffect(() => {
    live.current = true
    return () => {
      live.current = false
      generation.current++
    }
  }, [])
  /** The read whose answer `info` holds, stored or the server's. */
  const shownRead = useRef<string | undefined>(undefined)
  /** The read whose stored copy has been asked for, so it is asked once. */
  const paintedRead = useRef<string | undefined>(undefined)
  const refresh = useCallback(async (): Promise<void> => {
    const request = ++generation.current
    const current = (): boolean =>
      live.current && request === generation.current
    // What the phone stored for this read paints at once, as the game above
    // it does: with no signal the read answers the same, but only once its
    // deadline has passed. An answer already shown for it is not painted
    // over.
    const path = eventInfoPath(eventId, selectedTeam)
    const stored = new StoredFirst()
    if (shownRead.current !== path && paintedRead.current !== path) {
      paintedRead.current = path
      stored
        .paint(
          client,
          path,
          asEventInfo,
          value => {
            shownRead.current = path
            setInfo(value)
          },
          current
        )
        .catch(() => undefined)
    }
    try {
      const found = await client.eventInfo(eventId, selectedTeam)
      stored.answered()
      if (current()) {
        shownRead.current = path
        setInfo(found)
        onLoaded?.(found)
        setError('')
      }
    } catch (error) {
      if (live.current && request === generation.current)
        setError(
          error instanceof Error
            ? error.message
            : 'Attendance could not load. Try again.'
        )
    }
  }, [client, eventId, selectedTeam, onLoaded])
  // What the phone stored paints at once, before the scope is acknowledged.
  const paint = useCallback(async (): Promise<void> => {
    const path = eventInfoPath(eventId, selectedTeam)
    if (shownRead.current === path || paintedRead.current === path) return
    paintedRead.current = path
    // Until an answer for this read is shown: then the stored copy is late.
    await new StoredFirst().paint(
      client,
      path,
      asEventInfo,
      value => {
        shownRead.current = path
        setInfo(value)
      },
      () => live.current && shownRead.current !== path
    )
  }, [client, eventId, selectedTeam])
  useNoticedRead(useScreenScope(refresh, client, paint))
  const address =
    info?.address?.trim() !== '' && info?.address != null
      ? info.address
      : info?.venue
  const latitude = info?.latitude
  const longitude = info?.longitude
  // A game or practice on a registry field names it with its venue:
  // "Example Park/Field 1", or the venue alone for its only Main field. A
  // practice there answers no field name, so it reads the venue alone too.
  const fieldName = info?.field?.name ?? info?.practiceFieldName
  const venueName = info?.venue?.trim() ?? ''
  const place =
    fieldName == null
      ? info?.venue
      : venueName === ''
        ? fieldName
        : placeLabel({
            name: fieldName,
            venueName,
            byVenue: info?.field?.byVenue ?? false
          })
  useEffect(() => {
    setLocation(undefined)
    setMapError('')
    setNoMap(false)
    if (address == null || address.trim() === '') return
    let active = true
    client.eventLocation(eventId).then(
      found => {
        if (!active) return
        if (found.mapUnavailable === true) setNoMap(true)
        else if (found.latitude == null || found.longitude == null)
          setMapError('The address could not be located.')
        else setLocation(found)
      },
      (error: unknown) => {
        if (active)
          setMapError(
            error instanceof Error ? error.message : 'The map could not load.'
          )
      }
    )
    return () => {
      active = false
    }
  }, [address, latitude, longitude, client, eventId, mapRetry])
  const directionsFailed = (error: unknown): void => {
    if (live.current)
      onNotice?.(
        error instanceof Error ? error.message : 'Directions could not open.',
        'error'
      )
  }
  const directions = (): void => {
    if (address == null) return
    const field = info?.field
    if (field != null) {
      openPointDirections({
        latitude: field.latitude,
        longitude: field.longitude,
        label: place ?? field.name
      }).catch(directionsFailed)
      return
    }
    const venueOnly = (info?.address?.trim() ?? '') === ''
    if (venueOnly && location == null) {
      // While Google is down a venue has no point, and its name alone could
      // route anywhere: say so rather than open the wrong place.
      if (noMap) onNotice?.('Directions are unavailable right now.', 'error')
      return
    }
    const destination = venueOnly
      ? `${location!.latitude},${location!.longitude}`
      : address
    openEventDirections(destination).catch(directionsFailed)
  }
  const copy = (): void => {
    if (address == null) return
    copyEventAddress(address).then(
      () => {
        if (live.current) onNotice?.('Address copied')
      },
      () => {
        if (live.current)
          onNotice?.('The address could not be copied. Try again.', 'error')
      }
    )
  }
  // An answer that comes late fades in over the spinner it was waited for by.
  const drawn = (
    id: string,
    section: React.ReactElement
  ): React.ReactElement => <InPlaceFade id={id}>{section}</InPlaceFade>
  if (info == null)
    return drawn(
      error === '' ? 'loading' : 'failed',
      <View style={styles.section}>
        {error === '' ? (
          <ActivityIndicator accessibilityLabel="Loading event information" />
        ) : (
          <>
            <Text accessibilityRole="alert" style={styles.error}>
              {error}
            </Text>
            <Button
              label="Retry event information"
              onPress={() => {
                refresh().catch(() => undefined)
              }}
            />
          </>
        )}
      </View>
    )
  const own = eventReplyRows([info])
  const teams = (info.attendanceTeams ?? []).filter(
    team => team.isParticipant === true
  )
  return drawn(
    'info',
    <View style={styles.section} testID="event-info">
      {replying && event != null && (
        <EventRsvpModal
          client={client}
          game={event}
          teamId={info.teamId}
          onClose={() => {
            setReplying(false)
            refresh().catch(() => undefined)
          }}
          onCounts={() => undefined}
        />
      )}
      {info.canViewAttendance && (
        <View style={styles.replySection}>
          <View accessibilityRole="header" style={styles.replyHeader}>
            <SectionHeader title="Are you going?" />
            <PlayerRsvpCounts counts={playerRsvpCounts(info.attendees)} />
          </View>
          <Card style={styles.replies} testID="event-replies">
            <Pressable
              testID="event-replies-open"
              accessibilityRole="button"
              accessibilityLabel="RSVP"
              accessibilityHint={own
                .map(row => `${row.name}: ${replyLabel(row.response).label}`)
                .join(', ')}
              disabled={event == null}
              onPress={() => {
                setReplying(true)
              }}
              style={({ pressed }) => pressed && styles.pressed}
            >
              {own.map((row, index) => {
                const reply = replyLabel(row.response)
                return (
                  <View
                    key={row.userId}
                    style={[styles.replyRow, index > 0 && styles.replyDivider]}
                    testID={`event-reply-row-${row.userId}`}
                  >
                    <PersonEmblem
                      userId={row.userId}
                      name={row.name}
                      uri={row.avatarUrl}
                      size={1.5}
                    />
                    <Text
                      style={styles.replyName}
                      numberOfLines={1}
                      testID={`event-reply-name-${row.userId}`}
                    >
                      {row.name}
                    </Text>
                    <Text
                      style={[styles.replyStatus, { color: reply.color }]}
                      testID={`event-reply-status-${row.userId}`}
                    >
                      {reply.label}
                    </Text>
                  </View>
                )
              })}
            </Pressable>
          </Card>
        </View>
      )}
      {address != null && address.trim() !== '' && (
        <>
          <Card style={styles.location} testID="event-location">
            {location != null ? (
              <EventMap location={location} />
            ) : noMap ? null : mapError === '' ? (
              <ActivityIndicator accessibilityLabel="Loading map" />
            ) : (
              <>
                <Text accessibilityRole="alert" style={styles.error}>
                  {mapError}
                </Text>
                <Button
                  label="Retry map"
                  kind="secondary"
                  onPress={() => {
                    setMapRetry(value => value + 1)
                  }}
                />
              </>
            )}
            <Pressable
              testID="event-directions"
              accessibilityRole="button"
              accessibilityLabel={
                (info.address?.trim() ?? '') === '' && location == null
                  ? 'Directions unavailable'
                  : 'Open directions'
              }
              accessibilityHint="Long press to copy the address"
              onPress={directions}
              onLongPress={copy}
              delayLongPress={450}
              style={styles.addressRow}
            >
              <View style={styles.addressText}>
                {place != null && place !== address && (
                  <Text testID="event-place" style={styles.name}>
                    {place}
                  </Text>
                )}
                <View testID="event-address">
                  <Text selectable style={styles.name}>
                    {address}
                  </Text>
                </View>
              </View>
              <View style={styles.chevron} pointerEvents="none">
                <ButtonIcon
                  name="chevron_right"
                  size={1.5}
                  color={theme.primaryTextColor}
                />
              </View>
            </Pressable>
            {info.notes != null && info.notes !== '' && (
              <Text selectable testID="event-notes" style={styles.detail}>
                {info.notes}
              </Text>
            )}
            {((info.fieldWarnings?.length ?? 0) > 0 ||
              (info.practiceWarnings?.length ?? 0) > 0) && (
              <View
                testID="event-field-warnings"
                accessibilityRole="alert"
                style={styles.fieldWarnings}
              >
                {info.fieldWarnings?.map(warning => (
                  <Text
                    key={`${warning.kind}:${warning.message}`}
                    style={styles.fieldWarning}
                  >
                    {warning.message}
                  </Text>
                ))}
                {info.practiceWarnings?.map(warning => (
                  <Text key={warning.eventId} style={styles.fieldWarning}>
                    {warning.message}
                  </Text>
                ))}
              </View>
            )}
          </Card>
        </>
      )}
      {(address == null || address.trim() === '') && (
        <Card>
          <Text style={styles.detail}>Location not set</Text>
          {info.notes != null && info.notes !== '' && (
            <Text selectable testID="event-notes" style={styles.detail}>
              {info.notes}
            </Text>
          )}
        </Card>
      )}
      {info.canViewAttendance && teams.length === 2 && (
        <View style={styles.teamChoices} testID="event-attendance-teams">
          <View style={styles.teamPill}>
            <SegmentedPill
              options={[
                { id: teams[0].id, label: teams[0].name },
                { id: teams[1].id, label: teams[1].name }
              ]}
              selected={info.teamId}
              accessibilityLabel="RSVP teams"
              onSelect={setSelectedTeam}
            />
          </View>
        </View>
      )}
      {!info.canViewAttendance && (
        <Text style={styles.detail}>
          Join a participating team to see RSVPs.
        </Text>
      )}
      {error !== '' && (
        <>
          <Text accessibilityRole="alert" style={styles.error}>
            {error}
          </Text>
          <Button
            label="Retry attendance"
            kind="secondary"
            onPress={() => {
              refresh().catch(() => undefined)
            }}
          />
        </>
      )}
      <GameUmpires umpires={umpires ?? null} onOpenPerson={onOpenPerson} />
      {info.canViewAttendance &&
        attendanceSections(info.attendees)
          .filter(group => group.rows.length > 0)
          .map(group => (
            <View
              key={group.id}
              testID={`attendance-${group.id}`}
              style={styles.group}
            >
              <View accessibilityRole="header">
                <SectionHeader
                  title={group.title}
                  note={String(group.rows.length)}
                />
              </View>
              {group.rows.map(row => {
                const subtitle = attendanceSubtitle(
                  row,
                  group.id === 'staff-yes'
                )
                return (
                  <Card
                    flush
                    key={row.userId}
                    testID={`attendance-${group.id}-${row.userId}`}
                  >
                    <ListRow
                      title={row.name}
                      subtitleNumberOfLines={0}
                      subtitle={subtitle === '' ? undefined : subtitle}
                      person={{
                        userId: row.userId,
                        uri: row.avatarUrl
                      }}
                    />
                  </Card>
                )
              })}
            </View>
          ))}
    </View>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  section: {
    gap: theme.rem(1),
    width: '100%'
  },
  detail: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.875),
    color: theme.secondaryTextColor
  },
  name: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(1),
    color: theme.primaryTextColor,
    flexShrink: 1
  },
  title: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(1.25),
    color: theme.primaryTextColor
  },
  location: { padding: theme.rem(0.75), gap: theme.rem(0.75) },
  // Solid yellow with dark text in every theme, like the warning sheet.
  fieldWarnings: {
    backgroundColor: '#FFD54F',
    borderRadius: theme.rem(0.75),
    padding: theme.rem(0.75),
    gap: theme.rem(0.375)
  },
  fieldWarning: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(0.9375),
    color: '#211B00'
  },
  addressRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.rem(0.75)
  },
  addressText: { flex: 1 },
  chevron: {
    minWidth: theme.rem(2.75),
    minHeight: theme.rem(2.75),
    alignItems: 'center',
    justifyContent: 'center'
  },
  replySection: { gap: theme.rem(0.375) },
  replyHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: theme.rem(0.5)
  },
  replies: { paddingVertical: theme.rem(0.125) },
  pressed: { opacity: 0.7 },
  replyDivider: { borderTopWidth: 1, borderTopColor: theme.defaultBorderColor },
  replyRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.rem(0.5),
    paddingVertical: theme.rem(0.375)
  },
  replyName: {
    flex: 1,
    minWidth: 0,
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(0.875),
    fontWeight: '600',
    color: theme.primaryTextColor
  },
  replyStatus: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(0.875),
    fontWeight: '600',
    textAlign: 'right'
  },
  group: { gap: theme.rem(0.75) },
  teamChoices: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: theme.rem(0.75)
  },
  teamPill: { flex: 1, minWidth: theme.rem(12), maxWidth: theme.rem(27) },
  groupTitle: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(1),
    color: theme.primaryTextColor
  },
  person: { flexDirection: 'row', alignItems: 'center', gap: theme.rem(0.75) },
  error: {
    fontFamily: theme.regularTextFont,
    color: theme.dangerColor,
    fontSize: theme.rem(0.875)
  }
}))

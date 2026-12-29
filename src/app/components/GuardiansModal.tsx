import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Pressable, ScrollView, Text, View } from 'react-native'
import Animated from 'react-native-reanimated'

import type {
  Guardian,
  RelativeKind,
  RosterEntry,
  TeamStationClient
} from '../../common/api'
import { HttpError } from '../../common/errors'
import { lstrings, sprintf } from '../locales/strings'
import { madeByUserId, madeIdsOf, type PlayersMade } from '../sync/cacheStore'
import {
  isUnmade,
  playersMadeBy,
  readPlayerWithRetry,
  serverUserId,
  useOutboxSummary,
  usePlayersMade
} from '../sync/useOffline'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { Button } from './Button'
import { DialogCard } from './DialogCard'
import { DisabledFade } from './DisabledFade'
import { Modal, useHoldVisible } from './Modal'
import { Reveal, useLeaving } from './Reveal'
import { Swapped } from './Swapped'
import { TextField } from './TextField'
import { useEasedPill } from './useEased'
import { useMotionPreference } from './useMotionPreference'

const AnimatedPressable = Animated.createAnimatedComponent(Pressable)

/** No rows, as one list: `useLeaving` tells a list by its identity. */
const NO_GUARDIANS: Guardian[] = []
const NO_PEOPLE: Found[] = []
const idOf = (row: Guardian): string => row.userId
const keyOf = (found: Found): string => found.key

/** Somebody the search offers. */
interface Found {
  /** Theirs under any of their ids, so their row outlasts their landing. */
  key: string
  entry: RosterEntry
}

function foundOf(made: PlayersMade, entry: RosterEntry): Found {
  const localId =
    entry.gumboId == null ? undefined : madeIdsOf(made, entry.gumboId)[0]
  return {
    key: localId == null ? entry.userId : made.get(localId)!.cardId,
    entry
  }
}

export interface GuardiansModalProps {
  client: TeamStationClient
  /** The team the player is on, whose staff the caller is. */
  teamId: string
  playerId: string
  playerName: string
  onClose: () => void
  /** Told the list as it stands after each change. */
  onChanged?: (guardians: Guardian[]) => void
}

const KINDS: Array<{ id: RelativeKind; label: string }> = [
  { id: 'guardian', label: lstrings.guardians_kind_guardian },
  { id: 'family', label: lstrings.guardians_kind_family }
]

/**
 * A player's guardians and adult family members, for the team's
 * administrators and coaches: who they are, Remove beside each, and Add.
 *
 * Add takes an e-mail address, which links an account at once or mails an
 * invitation only that address can accept, or a name, which offers the
 * matching people on the team to pick. Either is added as the kind chosen
 * above it: a guardian, or an adult family member.
 */
export function GuardiansModal(props: GuardiansModalProps): React.ReactElement {
  const { client, teamId, playerId, playerName, onClose, onChanged } = props
  const theme = useTheme()
  const styles = getStyles(theme)
  // Held (`HeldSheet`), it shrinks as its modal fades out.
  const held = useHoldVisible()
  // Names and addresses are private: with Reduce Motion on, a fade would
  // outlast the sheet, and the viewer's right to see them.
  const reduced = useMotionPreference(true)
  /** The gap of the sheet's own column, which what comes and goes carries. */
  const gap = theme.rem(theme.spaceSmRem)

  const [guardians, setGuardians] = useState<Guardian[] | undefined>(undefined)
  const [team, setTeam] = useState<RosterEntry[]>([])
  const [text, setText] = useState('')
  const [kind, setKind] = useState<RelativeKind>('guardian')
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<string | undefined>(undefined)
  const [error, setError] = useState<string | undefined>(undefined)
  // Until the first read once this phone's player has landed.
  const [waiting, setWaiting] = useState(() => isUnmade(client, playerId))
  // The list a change made here answered with, newer than that read's.
  const changed = useRef(false)

  const shown = useCallback(
    (list: Guardian[]): void => {
      if (serverUserId(playersMadeBy(client), playerId) !== playerId)
        changed.current = true
      setGuardians(list)
      setWaiting(false)
      onChanged?.(list)
    },
    [client, onChanged, playerId]
  )

  // The server's, once a player this phone made has landed.
  const made = usePlayersMade(client)
  const serverId = serverUserId(made, playerId)
  useEffect(
    () =>
      readPlayerWithRetry(
        client,
        playerId,
        async id => await client.guardians(teamId, id),
        {
          loaded: list => {
            setWaiting(false)
            if (!changed.current) setGuardians(list)
            setError(held =>
              held === lstrings.guardians_cannot_load ? undefined : held
            )
          },
          failed: (_error, unmade) => {
            setWaiting(unmade)
            if (!unmade) setError(lstrings.guardians_cannot_load)
          }
        },
        { once: true }
      ),
    [client, playerId, teamId]
  )
  // Nobody can be linked yet to a player this phone still has to send. One the
  // server refused, or the phone gave up, is not on their way.
  const outbox = useOutboxSummary(client)
  const player = madeByUserId(made, playerId)
  const refused =
    waiting &&
    (player == null || (player.userId == null && outbox?.teams[teamId] != null))
  const known =
    guardians ??
    (waiting && !refused && outbox != null ? NO_GUARDIANS : undefined)
  const problem =
    error ?? (refused ? lstrings.guardians_cannot_load : undefined)
  // Read again as each player this phone made lands: a read between two of
  // them has only the first.
  useEffect(() => {
    let live = true
    client
      .roster(teamId)
      .then(roster => {
        if (live) setTeam(roster)
      })
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [client, made, teamId])

  const run = (work: () => Promise<void>): void => {
    // Leaving, it is still drawn, and changes nobody.
    if (!held) return
    setBusy(true)
    setError(undefined)
    setNote(undefined)
    work()
      .catch((caught: unknown) => {
        setError(messageOf(caught))
      })
      .finally(() => {
        setBusy(false)
      })
  }

  const wanted = text.trim()
  const byEmail = wanted.includes('@')
  const people = useMemo(
    () => team.map(entry => foundOf(made, entry)),
    [team, made]
  )
  const matches = useMemo(() => {
    if (byEmail || wanted.length < 2) return NO_PEOPLE
    const linked = new Set((guardians ?? []).map(guardian => guardian.userId))
    const typed = wanted.toLowerCase()
    return people
      .filter(({ entry }) => {
        if (!entry.shortName.toLowerCase().includes(typed)) return false
        // The team as read before somebody landed has the phone's id for them.
        const id = serverUserId(made, String(entry.userId))
        return id !== serverId && !linked.has(id)
      })
      .slice(0, 6)
  }, [byEmail, wanted, guardians, people, made, serverId])
  // Once somebody is offered, the same people stay, in their places, until the
  // text changes: the sheet stands centred, so one row more or less would move
  // them all under a finger. A team read since only says who they are now.
  const [offer, setOffer] = useState({ text, matches, people: matches })
  let offered = offer.people
  if (offer.text !== text || offer.matches !== matches) {
    offered = matches
    if (offer.text === text && offer.people.length > 0) {
      const now = new Map(people.map(found => [found.key, found]))
      offered = offer.people.map(found => now.get(found.key) ?? found)
    }
    setOffer({ text, matches, people: offered })
  }
  const linkedRows = useLeaving(known ?? NO_GUARDIANS, idOf)
  const foundRows = useLeaving(offered, keyOf)

  const addEmail = (): void => {
    run(async () => {
      const answer = await client.addGuardian(
        teamId,
        playerId,
        { email: wanted },
        kind
      )
      shown(answer.guardians)
      setNote(
        answer.invited != null
          ? sprintf(lstrings.guardians_invited, answer.invited.email)
          : sprintf(lstrings.guardians_added, wanted)
      )
      setText('')
    })
  }

  const addPerson = (entry: RosterEntry): void => {
    run(async () => {
      const answer = await client.addGuardian(
        teamId,
        playerId,
        // Another player this phone made, listed before they landed.
        { userId: serverUserId(playersMadeBy(client), entry.userId) },
        kind
      )
      shown(answer.guardians)
      setNote(sprintf(lstrings.guardians_added, entry.shortName))
      setText('')
    })
  }

  const remove = (guardian: Guardian): void => {
    run(async () => {
      await client.removeGuardian(teamId, playerId, guardian.userId)
      shown(await client.guardians(teamId, playerId))
    })
  }

  return (
    <Modal transparent animationType="fade" visible onRequestClose={onClose}>
      <View style={styles.scrim}>
        {/* A sibling of the sheet, never its parent: a pressable inside a
            pressable is invalid on the web build. */}
        <Pressable
          style={styles.behind}
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel={lstrings.guardians_done}
        />
        <DialogCard visible={held} style={styles.card}>
          <ScrollView
            style={styles.sheetScroll}
            contentContainerStyle={styles.sheet}
          >
            <Text style={styles.title}>
              {sprintf(lstrings.guardians_title_for, playerName)}
            </Text>
            <Text style={styles.detail}>{lstrings.guardians_detail}</Text>

            <View accessibilityLabel={lstrings.guardians_title}>
              <Reveal shown={known?.length === 0}>
                <Text style={styles.detail}>{lstrings.guardians_none}</Text>
              </Reveal>
              {linkedRows.entries.map(
                ({ key, item: guardian, shown, fresh }) => (
                  <Reveal
                    key={key}
                    shown={shown}
                    appear={fresh}
                    leavesAtOnce={reduced}
                    onGone={() => {
                      linkedRows.gone(key)
                    }}
                  >
                    <View style={styles.row}>
                      <View style={styles.rowText}>
                        <Text style={styles.name}>{guardian.name}</Text>
                        <Text style={styles.detail}>
                          {[kindLabel(guardian.kind), guardian.email]
                            .filter(item => item != null)
                            .join(' · ')}
                        </Text>
                      </View>
                      <DisabledFade disabled={busy}>
                        <Button
                          label={lstrings.guardians_remove}
                          accessibilityLabel={sprintf(
                            lstrings.guardians_remove_label,
                            guardian.name
                          )}
                          kind="text"
                          disabled={busy}
                          style={styles.lit}
                          onPress={() => {
                            remove(guardian)
                          }}
                        />
                      </DisabledFade>
                    </View>
                  </Reveal>
                )
              )}
            </View>

            <Text style={styles.heading}>{lstrings.guardians_add}</Text>
            <View
              style={styles.kinds}
              accessibilityRole="radiogroup"
              accessibilityLabel={lstrings.guardians_add}
            >
              {KINDS.map(choice => (
                <KindPill
                  key={choice.id}
                  label={choice.label}
                  on={kind === choice.id}
                  disabled={busy}
                  onPress={() => {
                    setKind(choice.id)
                  }}
                />
              ))}
            </View>
            <TextField
              label={lstrings.guardians_add_field}
              value={text}
              onChangeText={next => {
                setText(next)
                setNote(undefined)
              }}
              placeholder={lstrings.guardians_add_placeholder}
              keyboardType="email-address"
              autoComplete="off"
              onSubmitEditing={() => {
                if (byEmail && !busy) addEmail()
              }}
            />
            {foundRows.entries.map(({ key, item: { entry }, shown, fresh }) => (
              <Reveal
                key={key}
                shown={shown}
                appear={fresh}
                leavesAtOnce={reduced}
                gapBefore={gap}
                onGone={() => {
                  foundRows.gone(key)
                }}
              >
                <View style={styles.row}>
                  <Text style={[styles.name, styles.rowText]}>
                    {entry.shortName}
                  </Text>
                  <DisabledFade disabled={busy}>
                    <Button
                      label={kindLabel(kind)}
                      accessibilityLabel={sprintf(
                        lstrings.guardians_pick,
                        entry.shortName
                      )}
                      kind="text"
                      disabled={busy}
                      style={styles.lit}
                      onPress={() => {
                        addPerson(entry)
                      }}
                    />
                  </DisabledFade>
                </View>
              </Reveal>
            ))}
            <DisabledFade disabled={busy || !byEmail}>
              <Button
                label={lstrings.guardians_add_submit}
                accessibilityLabel={lstrings.guardians_add_submit}
                busy={busy}
                disabled={!byEmail}
                style={styles.lit}
                onPress={addEmail}
              />
            </DisabledFade>
            <Reveal shown={note != null} leavesAtOnce={reduced} gapBefore={gap}>
              <Swapped swapKey={note ?? ''}>
                <Text style={styles.detail}>{note}</Text>
              </Swapped>
            </Reveal>
            <Reveal shown={problem != null} gapBefore={gap}>
              <Swapped swapKey={problem ?? ''}>
                <Text style={styles.error}>{problem}</Text>
              </Swapped>
            </Reveal>
            <Button
              label={lstrings.guardians_done}
              accessibilityLabel={lstrings.guardians_done}
              kind="text"
              onPress={onClose}
            />
          </ScrollView>
        </DialogCard>
      </View>
    </Modal>
  )
}

/** Which kind the person added will be: its colours ease as it is chosen. */
function KindPill({
  label,
  on,
  disabled,
  onPress
}: {
  label: string
  on: boolean
  disabled: boolean
  onPress: () => void
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const eased = useEasedPill(
    on,
    [theme.pillBackground, theme.pillActiveBackground],
    [theme.pillTextColor, theme.pillActiveTextColor]
  )
  return (
    <AnimatedPressable
      accessibilityRole="radio"
      accessibilityLabel={label}
      accessibilityState={{ checked: on, disabled }}
      aria-checked={on}
      disabled={disabled}
      onPress={onPress}
      style={[styles.kind, eased.fill]}
    >
      <Animated.Text style={[styles.kindLabel, eased.label]}>
        {label}
      </Animated.Text>
    </AnimatedPressable>
  )
}

/** `Guardian` or `Family`, for a row. */
export function kindLabel(kind: RelativeKind): string {
  return kind === 'guardian'
    ? lstrings.guardians_kind_guardian
    : lstrings.guardians_kind_family_short
}

/** What went wrong, in words; the server's reason where it gave one. */
function messageOf(caught: unknown): string {
  if (caught instanceof HttpError) {
    const reason = (caught.details as { reason?: unknown } | undefined)?.reason
    if (reason === 'guardianNeedsAccount') {
      return lstrings.guardians_needs_account
    }
  }
  return caught instanceof Error && caught.message !== ''
    ? caught.message
    : 'Something went wrong'
}

const getStyles = cacheStyles((theme: Theme) => ({
  scrim: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: theme.rem(theme.spaceMdRem)
  },
  behind: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: theme.overlayBackgroundColor
  },
  card: {
    width: '100%',
    maxWidth: theme.rem(30),
    flexShrink: 1
  },
  sheetScroll: {
    flexGrow: 0
  },
  sheet: {
    backgroundColor: theme.cardBackgroundColor,
    borderRadius: theme.rem(theme.radiusLargeRem),
    borderWidth: 1,
    borderColor: theme.defaultBorderColor,
    padding: theme.rem(theme.spaceMdRem),
    gap: theme.rem(theme.spaceSmRem)
  },
  title: {
    fontFamily: theme.boldTextFont,
    fontSize: theme.rem(1.125),
    fontWeight: '700',
    color: theme.primaryTextColor
  },
  heading: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(0.75),
    fontWeight: '600',
    letterSpacing: theme.rem(0.04),
    textTransform: 'uppercase',
    color: theme.secondaryTextColor,
    paddingTop: theme.rem(theme.spaceSmRem)
  },
  detail: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.8125),
    color: theme.secondaryTextColor
  },
  error: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.875),
    color: theme.dangerColor
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.rem(theme.spaceSmRem),
    paddingVertical: theme.rem(theme.spaceXsRem),
    borderTopWidth: 1,
    borderTopColor: theme.defaultBorderColor
  },
  rowText: {
    flex: 1,
    gap: theme.rem(theme.spaceXsRem)
  },
  name: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(0.9375),
    fontWeight: '600',
    color: theme.primaryTextColor
  },
  kinds: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: theme.rem(theme.spaceSmRem)
  },
  kind: {
    minHeight: theme.rem(2.75),
    paddingHorizontal: theme.rem(theme.spaceMdRem),
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: theme.radiusPill
  },
  kindLabel: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(0.875),
    fontWeight: '600'
  },
  /** In a `DisabledFade`, which owns the button's opacity. */
  lit: { opacity: 1 }
}))

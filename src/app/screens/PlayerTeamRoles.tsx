import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState
} from 'react'
import { Text, View } from 'react-native'

import type { PersonProfile, TeamStationClient } from '../../common/api'
import { HttpError } from '../../common/errors'
import type { Role } from '../../common/roles'
import { Button, SectionHeader } from '../components'
import { EasedSwap } from '../components/EasedSwap'
import {
  type RoleRowKind,
  RoleRows,
  roleRowsIdentity
} from '../components/RoleRows'
import { useConfirmedAction } from '../components/useConfirmedAction'
import { useLatestRequest } from '../hooks/useLatestRequest'
import { lstrings } from '../locales/strings'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'

export interface PlayerTeamRolesProps {
  client: TeamStationClient
  teamId: string
  userId: string
  /** After a role changes, so the shell reloads the viewer's own. */
  onChanged?: () => void
  /** The gap its container puts between children, which it comes and goes with. */
  gap?: number
  /** It came, went, or a line in it did, called in the step that draws it so. */
  onArranged?: () => void
}

/**
 * A player's roles on the team their page was opened from, at the bottom of
 * its Settings, for the team's administrators, coaches and assistants: the
 * same rows as a person's profile, the team's level alone, Admin for an
 * administrator only, and Member read as Player with no switch: taking a
 * player off the team is the roster's. Nothing for a player whose account
 * cannot sign in, who can hold no role, and nothing when the server will not
 * say.
 */
export function PlayerTeamRoles(
  props: PlayerTeamRolesProps
): React.ReactElement {
  const { client, teamId, userId, onChanged, gap, onArranged } = props
  const theme = useTheme()
  const styles = getStyles(theme)
  const [profile, setProfile] = useState<PersonProfile | undefined>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>()
  const [readError, setReadError] = useState<string>()
  const [savedUnavailable, setSavedUnavailable] = useState(false)

  const begin = useLatestRequest()
  const beginWrite = useLatestRequest()
  const writing = useRef(false)
  const identity = useRef({ client, teamId, userId })
  identity.current = { client, teamId, userId }
  const load = useCallback(async (): Promise<void> => {
    const current = begin()
    const found = await client.personProfile('team', teamId, userId)
    if (current()) {
      setProfile(found)
      setReadError(undefined)
      setSavedUnavailable(false)
    }
  }, [client, teamId, userId, begin])
  useEffect(() => {
    setProfile(undefined)
    setBusy(false)
    setError(undefined)
    setReadError(undefined)
    setSavedUnavailable(false)
    writing.current = false
    beginWrite()
    load().catch(() => undefined)
  }, [load, beginWrite])

  const refreshSaved = async (current: () => boolean): Promise<void> => {
    try {
      await load()
    } catch (caught) {
      if (!current()) return
      setProfile(undefined)
      if (caught instanceof HttpError && caught.code === 'notFound')
        setSavedUnavailable(true)
      else
        setReadError(
          caught instanceof Error ? caught.message : 'Something went wrong'
        )
    }
  }
  const section = profile?.sections.find(one => one.level === 'team')
  // Asked here and not in the rows, which go as a write that takes the person
  // off the team succeeds: its sheet still leaves the way it came.
  const confirmation = useConfirmedAction(
    client,
    `team:${teamId}:${userId}:${profile == null || section == null ? '' : roleRowsIdentity(section, profile.viewer, true)}`
  )
  const unread = readError != null || savedUnavailable
  const listed =
    !unread && section != null && profile?.person.canHoldRoles === true
  const arrangement = `${unread} ${listed} ${error ?? ''}`
  const arranged = useRef(onArranged)
  arranged.current = onArranged
  const wasArranged = useRef(arrangement)
  useLayoutEffect(() => {
    if (wasArranged.current === arrangement) return
    wasArranged.current = arrangement
    arranged.current?.()
  }, [arrangement])

  const change = async (role: RoleRowKind, give: boolean): Promise<void> => {
    if (writing.current) return
    writing.current = true
    const alive = beginWrite()
    const sameOwner = (): boolean =>
      alive() &&
      identity.current.client === client &&
      identity.current.teamId === teamId &&
      identity.current.userId === userId
    setBusy(true)
    setError(undefined)
    try {
      if (give)
        await client.addRole(
          'team',
          teamId,
          userId,
          role,
          role === 'headCoach' ? section?.headCoach?.userId : undefined
        )
      else await client.removeRole('team', teamId, userId, role)
      // Whatever has become of the sheet that asked: a change to any role ends
      // that, and what is on show was read before this write.
      if (sameOwner()) {
        onChanged?.()
        await refreshSaved(sameOwner)
      }
    } catch (caught) {
      if (
        role === 'headCoach' &&
        caught instanceof HttpError &&
        caught.code === 'conflict' &&
        sameOwner()
      ) {
        await load().catch(() => undefined)
      }
      if (sameOwner())
        setError(
          caught instanceof Error ? caught.message : 'Something went wrong'
        )
      throw caught
    } finally {
      if (sameOwner()) {
        writing.current = false
        setBusy(false)
      }
    }
  }
  const resign = async (run: () => Promise<unknown>): Promise<void> => {
    if (writing.current) return
    writing.current = true
    const alive = beginWrite()
    const sameOwner = (): boolean =>
      alive() &&
      identity.current.client === client &&
      identity.current.teamId === teamId &&
      identity.current.userId === userId
    setBusy(true)
    setError(undefined)
    try {
      await run()
      if (sameOwner()) {
        onChanged?.()
        await refreshSaved(sameOwner)
      }
    } finally {
      if (sameOwner()) {
        writing.current = false
        setBusy(false)
      }
    }
  }
  return (
    <>
      {/* Roles the viewer may no longer see go in this render, never fading. */}
      <EasedSwap
        holdsEased
        key={savedUnavailable ? 'refused' : 'roles'}
        id={unread ? 'unread' : 'roles'}
        open={unread || listed}
        gap={gap}
      >
        {unread ? (
          <View style={styles.section}>
            <Text style={styles.muted}>
              Change saved.{' '}
              {savedUnavailable
                ? 'These roles are no longer available.'
                : 'These roles could not be refreshed.'}
            </Text>
            {readError != null && (
              <>
                <Text accessibilityRole="alert" style={styles.error}>
                  {readError}
                </Text>
                <Button
                  label="Retry"
                  onPress={() => {
                    const current = beginWrite()
                    setReadError(undefined)
                    refreshSaved(current).catch(() => undefined)
                  }}
                />
              </>
            )}
          </View>
        ) : listed ? (
          <View style={styles.section} testID="playerTeamRoles">
            <SectionHeader title={lstrings.player_team_roles} />
            <EasedSwap
              id={error ?? ''}
              open={error != null}
              gap={theme.rem(theme.spaceMdRem)}
            >
              <Text accessibilityRole="alert" style={styles.error}>
                {error}
              </Text>
            </EasedSwap>
            <RoleRows
              section={section}
              confirmation={confirmation}
              owner={client}
              ownerLabel={profile.person.fullName ?? profile.person.shortName}
              ownerIdentity={`team:${teamId}:${userId}`}
              canHoldRoles={profile.person.canHoldRoles}
              viewer={profile.viewer}
              player
              home
              busy={busy}
              userId={userId}
              onAdd={async role => {
                await change(role, true)
              }}
              onRemove={async role => {
                await change(role, false)
              }}
              onStepDown={async (role: Role) => {
                await resign(async () => {
                  await client.stepDown('team', teamId, role)
                })
              }}
              onLeave={async () => {
                await resign(async () => {
                  await client.leaveGroup('team', teamId)
                })
              }}
            />
          </View>
        ) : null}
      </EasedSwap>
      {confirmation.sheet}
    </>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  section: { gap: theme.rem(theme.spaceMdRem) },
  muted: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.875),
    color: theme.secondaryTextColor
  },
  error: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(0.875),
    color: theme.dangerColor
  }
}))

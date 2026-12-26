import React from 'react'
import { Text, View } from 'react-native'

import type { GroupRef } from '../../common/groupCreation'
import type { GroupDetail } from '../../common/publicGroups'
import { ListRow, SectionHeader } from '../components'
import { EasedSwap } from '../components/EasedSwap'
import { MotionListCard } from '../components/MotionListCard'
import { useTheme } from '../theme/ThemeContext'

export interface ManagementCardProps {
  detail: GroupDetail
  disabled?: boolean
  onAddPeople?: (group: GroupRef) => void
  onInvites?: (group: GroupRef) => void
  onPromote?: (group: GroupRef) => void
  /** Add Player: a team's roster manager puts an existing player on it. */
  onAddPlayer?: (teamId: string) => void
  /** Create Player: a team's roster manager makes a new player on it. */
  onCreatePlayer?: (teamId: string) => void
}

/**
 * Team management. An administrator adds people and makes invite links; a
 * team's roster manager (its administrators, coaches, assistants and
 * scorekeepers) adds and creates its players, which is all a roster
 * manager who is not an administrator sees here.
 */
export function ManagementCard({
  detail,
  disabled = false,
  onAddPeople,
  onInvites,
  onPromote,
  onAddPlayer,
  onCreatePlayer
}: ManagementCardProps): React.ReactElement | null {
  const theme = useTheme()
  const ref = { kind: detail.group.kind, id: detail.group.id }
  const players =
    ref.kind === 'team' && !detail.group.external && detail.canManageRoster
  if (!detail.canManage && !players) return null
  // Rows wait, with their chevrons, while `disabled`; one with nothing to open
  // is still.
  const playerRow = (
    title: string,
    open: ((teamId: string) => void) | undefined
  ): React.ReactElement => (
    <ListRow
      key={title}
      title={title}
      disabled={disabled}
      onPress={opening(open, ref.id)}
    />
  )
  const noun = `${ref.kind[0].toUpperCase()}${ref.kind.slice(1)}`
  const external = detail.group.external
  const manages = detail.canManage && !external
  // Each row is the card's own child: the card draws a divider between its
  // children, and would take a fragment of rows for one.
  return (
    <View style={{ gap: theme.rem(0.75) }}>
      <SectionHeader title={`${noun} management`} />
      <EasedSwap
        id={detail.custodian?.name ?? ''}
        open={detail.custodian != null}
        gap={theme.rem(0.75)}
      >
        <Text style={{ color: theme.secondaryTextColor }}>
          Managed by {detail.custodian?.name}
        </Text>
      </EasedSwap>
      <EasedSwap id={external ? 'placeholder' : 'full'} holdsEased>
        <MotionListCard quiet>
          {external && (
            <ListRow
              key="promote"
              title="Invite team administrator"
              disabled={disabled}
              onPress={opening(onPromote, ref)}
            />
          )}
          {manages && (
            <ListRow
              key="people"
              title={`Add Person to ${noun}`}
              disabled={disabled}
              onPress={opening(onAddPeople, ref)}
            />
          )}
          {manages && (
            <ListRow
              key="invites"
              title="Create Invite Link"
              disabled={disabled}
              onPress={opening(onInvites, ref)}
            />
          )}
          {players && playerRow('Add Player', onAddPlayer)}
          {players && playerRow('Create Player', onCreatePlayer)}
        </MotionListCard>
      </EasedSwap>
    </View>
  )
}

/** A row's press, which opens `target`; none where the screen gave no handler. */
function opening<T>(
  open: ((target: T) => void) | undefined,
  target: T
): (() => void) | undefined {
  return open == null
    ? undefined
    : () => {
        open(target)
      }
}

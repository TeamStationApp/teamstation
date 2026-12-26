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
  const playerRow = (
    title: string,
    open: ((teamId: string) => void) | undefined
  ): React.ReactElement => (
    <ListRow
      key={title}
      title={title}
      disabled={disabled}
      onPress={
        open == null
          ? undefined
          : () => {
              open(ref.id)
            }
      }
    />
  )
  const noun = `${ref.kind[0].toUpperCase()}${ref.kind.slice(1)}`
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
      <EasedSwap id={detail.group.external ? 'placeholder' : 'full'}>
        <MotionListCard quiet>
          {detail.group.external ? (
            <ListRow
              key="promote"
              title="Invite team administrator"
              disabled={disabled}
              onPress={
                onPromote == null
                  ? undefined
                  : () => {
                      onPromote(ref)
                    }
              }
            />
          ) : (
            [
              ...(detail.canManage
                ? [
                    <ListRow
                      key="people"
                      title={`Add Person to ${noun}`}
                      disabled={disabled}
                      onPress={
                        onAddPeople == null
                          ? undefined
                          : () => {
                              onAddPeople(ref)
                            }
                      }
                    />,
                    <ListRow
                      key="invites"
                      title="Create Invite Link"
                      disabled={disabled}
                      onPress={
                        onInvites == null
                          ? undefined
                          : () => {
                              onInvites(ref)
                            }
                      }
                    />
                  ]
                : []),
              ...(players
                ? [
                    playerRow('Add Player', onAddPlayer),
                    playerRow('Create Player', onCreatePlayer)
                  ]
                : [])
            ]
          )}
        </MotionListCard>
      </EasedSwap>
    </View>
  )
}

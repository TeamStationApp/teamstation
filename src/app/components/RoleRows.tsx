import React from 'react'
import { Pressable, Text, View } from 'react-native'
import Animated, {
  interpolateColor,
  useAnimatedStyle
} from 'react-native-reanimated'

import type { ProfileSection } from '../../common/api'
import { impliedRoles, type Role, ROLES } from '../../common/roles'
import { lstrings, sprintf } from '../locales/strings'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { EasedSwap } from './EasedSwap'
import { useEasedToggle } from './easedToggle'
import { ListCard } from './ListCard'
import { flagLabel } from './RolesModal'
import { useConfirmedAction } from './useConfirmedAction'
import { useMotionPreference } from './useMotionPreference'

/** What a row of a person's roles can be given or lose. */
export type RoleRowKind = Role | 'member' | 'headCoach'

export interface RoleRowsProps {
  section: ProfileSection
  /** Whether they can hold a role at all: an account that signs in. */
  canHoldRoles: boolean
  viewer: { manages: boolean; admin: boolean; self?: boolean }
  /**
   * A player's own rows, on their Settings: while they are on the team, the
   * Member row reads Player with no toggle, as a player's place on the team
   * is the roster's to change.
   */
  player?: boolean
  /**
   * This section is the level the profile was opened from. Step Down is only
   * offered here; a division or league named on a team profile stays a status.
   */
  home?: boolean
  busy?: boolean
  onAdd: (role: RoleRowKind) => Promise<void> | void
  onRemove: (role: RoleRowKind) => Promise<void> | void
  /** Steps down from one role of your own. A refusal stays in the sheet. */
  onStepDown?: (role: Role) => Promise<void>
  /** Leaves the level: the membership and every role held directly there. */
  onLeave?: () => Promise<void>
  userId?: string
  ownerLabel?: string
  ownerIdentity?: string
  owner?: unknown
  /**
   * The host's own confirmation, whose sheet the host draws: for one whose
   * rows go as the write they asked for succeeds, as when a person leaves, so
   * the sheet can still leave the way it came. `roleRowsIdentity` names it.
   */
  confirmation?: ReturnType<typeof useConfirmedAction>
}

/** What a confirmation asked in a level's rows stands on: any change ends it. */
export function roleRowsIdentity(
  section: ProfileSection,
  viewer: RoleRowsProps['viewer'],
  home: boolean
): string {
  return `${section.editable}:${viewer.manages}:${viewer.admin}:${viewer.self === true}:${home}:${section.player}:${section.roles.join(',')}:${section.member}:${section.headCoach?.userId ?? ''}`
}

/** `Admin`, `Coach`, … `Member`, `Follower`: one row each, in this order. */
const ROWS: ReadonlyArray<RoleRowKind | 'follower'> = [
  'admin',
  'headCoach',
  ...ROLES.filter(role => role !== 'admin'),
  'member',
  'follower'
]

/**
 * One level of what a person holds: Admin, the five staff roles, Member and
 * Follower, a row each.
 *
 * On the level being managed, each role has a toggle, on (green) for one they
 * hold and off (red) for one they lack, for a viewer who manages its people;
 * the Admin row only for an administrator, and turning off Member (which takes
 * every role here with it) not for an administrator's membership unless the
 * viewer is one. Follower is only ever a status: following is the person's
 * own. Editable toggles reflect explicit assignments, even when Admin or
 * Scorekeeper already grants the permission. Read-only rows still explain
 * implied permissions. Other levels and viewers who do not manage stay
 * read-only.
 */
export function RoleRows(props: RoleRowsProps): React.ReactElement {
  const {
    section,
    canHoldRoles,
    viewer,
    player = false,
    busy = false,
    onAdd,
    onRemove,
    home = false,
    onStepDown,
    onLeave
  } = props
  const theme = useTheme()
  const styles = getStyles(theme)
  const own = useConfirmedAction(
    props.owner ?? props.section.level,
    `${props.ownerIdentity ?? section.groups.map(g => g.id).join(',')}:${roleRowsIdentity(section, viewer, home)}`
  )
  const confirmation = props.confirmation ?? own
  const holdsAdmin = section.roles.includes('admin')
  const implied = impliedRoles(section.roles)
  return (
    <>
      <ListCard>
        {ROWS.map(row => {
          if (row === 'headCoach' && section.level !== 'team') return null
          const held =
            row === 'headCoach'
              ? section.headCoach != null &&
                section.headCoach.userId === props.userId
              : row === 'follower'
                ? section.follower
                : row === 'member'
                  ? section.member
                  : section.roles.includes(row)
          const impliedBy =
            row === 'follower' ||
            row === 'member' ||
            row === 'admin' ||
            row === 'headCoach'
              ? undefined
              : implied.get(row)
          // Read as Player only while they are on the team; anybody else's
          // Member row is the usual one.
          const playerRow = player && row === 'member' && section.member
          const direct =
            row === 'member'
              ? section.member
              : row === 'coach' ||
                  row === 'videographer' ||
                  row === 'scorekeeper' ||
                  row === 'songkeeper'
                ? section.roles.includes(row)
                : false
          // Your own row, on the level you opened, and only a role you hold
          // yourself. A manager keeps the switches. Admin, Assistant, Head
          // coach and Follower stay a status, and so does a role you hold
          // only because another one grants it.
          const canStepDown =
            home &&
            viewer.self === true &&
            !viewer.manages &&
            !playerRow &&
            direct
          const changeable =
            section.editable &&
            viewer.manages &&
            !playerRow &&
            (row !== 'admin' || viewer.admin) &&
            (row !== 'member' || !held || !holdsAdmin || viewer.admin) &&
            (row === 'member' || held || canHoldRoles)
          const label = labelOf(row)
          const status =
            impliedBy != null
              ? sprintf(lstrings.profile_with, labelOf(impliedBy))
              : playerRow
                ? lstrings.profile_player
                : row === 'follower'
                  ? held
                    ? lstrings.profile_following
                    : lstrings.profile_not_following
                  : held
                    ? lstrings.profile_held
                    : lstrings.profile_not_held
          return (
            <View
              key={row}
              testID={`role-${section.level}-${row}`}
              style={styles.row}
            >
              <Text style={styles.label}>{label}</Text>
              {/* A switch is taller than words: the row's height eases, and
                  the rows below follow. */}
              <EasedSwap
                id={
                  changeable && row !== 'follower'
                    ? 'switch'
                    : canStepDown
                      ? 'step down'
                      : status
                }
                sequential
                style={styles.right}
              >
                {changeable && row !== 'follower' ? (
                  <RoleToggle
                    testID={`role-${section.level}-${row}-switch`}
                    on={held}
                    label={label}
                    disabled={busy || confirmation.busy}
                    onPress={() => {
                      if (held)
                        confirmation.open({
                          title: `Remove ${label} from ${props.ownerLabel ?? 'this person'}?`,
                          detail:
                            row === 'member'
                              ? `They leave ${section.groups.map(g => g.name).join(', ')} and lose every role held directly there. Roles inherited elsewhere remain.`
                              : `Their ${label} role on ${section.groups.map(g => g.name).join(', ')} will be removed. Other memberships remain.`,
                          label: 'Remove',
                          accessibilityLabel: 'Confirm removal',
                          run: async () => {
                            await onRemove(row)
                          }
                        })
                      else if (row === 'headCoach' && section.headCoach != null)
                        confirmation.open({
                          title: 'Replace Manager/Head Coach?',
                          detail: `${props.ownerLabel ?? 'This person'} will replace ${section.headCoach.name}, who will remain a Coach.`,
                          label: 'Replace',
                          accessibilityLabel: 'Confirm replacement',
                          run: async () => {
                            await onAdd(row)
                          }
                        })
                      else Promise.resolve(onAdd(row)).catch(() => undefined)
                    }}
                  />
                ) : canStepDown ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`Step down as ${label}`}
                    disabled={busy || confirmation.busy}
                    onPress={() => {
                      const names = section.groups
                        .map(group => group.name)
                        .join(', ')
                      confirmation.open({
                        title:
                          row === 'member'
                            ? `Leave ${names}?`
                            : `Step down as ${label}?`,
                        detail:
                          row === 'member'
                            ? `You leave ${names} and lose every role held directly there. An administrator, a coach, or an assistant has to give this back.`
                            : 'An administrator, a coach, or an assistant has to give this back.',
                        label: 'Step Down',
                        accessibilityLabel: 'Step Down',
                        run: async () => {
                          if (row === 'member') await onLeave?.()
                          else if (
                            row === 'coach' ||
                            row === 'videographer' ||
                            row === 'scorekeeper' ||
                            row === 'songkeeper'
                          )
                            await onStepDown?.(row)
                        }
                      })
                    }}
                  >
                    <Text style={styles.stepDown}>Step Down</Text>
                  </Pressable>
                ) : (
                  <Text
                    style={
                      held || impliedBy != null || playerRow
                        ? styles.held
                        : styles.notHeld
                    }
                  >
                    {status}
                  </Text>
                )}
              </EasedSwap>
            </View>
          )
        })}
      </ListCard>
      {own.sheet}
    </>
  )
}

/**
 * An iOS-style switch: a cream thumb inside a track of constant height, green
 * with the thumb to the right, red with it to the left. The pressable area
 * reaches past the track, which `hitSlop` does not do on the web.
 */
function RoleToggle(props: {
  testID: string
  on: boolean
  label: string
  disabled: boolean
  onPress: () => void
}): React.ReactElement {
  const { testID, on, label, disabled, onPress } = props
  const theme = useTheme()
  const styles = getStyles(theme)
  // The thumb and the track go by one value. With Reduce Motion on, the thumb
  // fades out at one end and in at the other as the colour changes.
  const flipped = useEasedToggle(on)
  const reduced = useMotionPreference(true)
  const { dangerColor: off, successColor: lit } = theme
  const track = useAnimatedStyle(
    () => ({
      backgroundColor: interpolateColor(flipped.value, [0, 1], [off, lit])
    }),
    [off, lit]
  )
  const thumb = useAnimatedStyle(
    () => ({
      opacity: reduced ? Math.abs(1 - 2 * flipped.value) : 1,
      transform: [
        {
          translateX:
            (reduced ? Math.round(flipped.value) : flipped.value) *
            (TRACK_WIDTH - THUMB_SIZE - 2 * THUMB_INSET)
        }
      ]
    }),
    [reduced]
  )
  return (
    <Pressable
      testID={testID}
      accessibilityRole="switch"
      accessibilityLabel={label}
      accessibilityState={{ checked: on, disabled }}
      // react-native-web does not render `aria-checked` from the state above.
      aria-checked={on}
      disabled={disabled}
      onPress={onPress}
      style={[styles.toggle, disabled && styles.disabled]}
    >
      <Animated.View style={[styles.track, track]}>
        <Animated.View style={[styles.thumb, thumb]} />
      </Animated.View>
    </Pressable>
  )
}

const TRACK_WIDTH = 51
const TRACK_HEIGHT = 31
const THUMB_INSET = 2
const THUMB_SIZE = TRACK_HEIGHT - 2 * THUMB_INSET
const THUMB_CREAM = '#FBF6E9'
/** How far the pressable area reaches past the track on every side. */
const TOGGLE_SLOP = 8

function labelOf(row: RoleRowKind | 'follower'): string {
  if (row === 'headCoach') return lstrings.role_head_coach
  if (row === 'admin') return lstrings.profile_admin
  if (row === 'member') return lstrings.profile_member
  if (row === 'follower') return lstrings.profile_follower
  return flagLabel(row)
}

const getStyles = cacheStyles((theme: Theme) => ({
  right: { alignItems: 'flex-end', marginLeft: 'auto' },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: theme.rem(theme.spaceSmRem),
    padding: theme.rem(theme.cardContentInsetRem)
  },
  label: {
    // As wide as its words: what changes beside it moves nothing.
    flexShrink: 1,
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(1),
    fontWeight: '600',
    color: theme.primaryTextColor
  },
  held: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(0.875),
    fontWeight: '600',
    color: theme.successColor
  },
  toggle: { padding: TOGGLE_SLOP, margin: -TOGGLE_SLOP, minHeight: 48 },
  track: {
    width: TRACK_WIDTH,
    height: TRACK_HEIGHT,
    borderRadius: TRACK_HEIGHT / 2,
    padding: THUMB_INSET,
    justifyContent: 'center'
  },
  thumb: {
    width: THUMB_SIZE,
    height: THUMB_SIZE,
    borderRadius: THUMB_SIZE / 2,
    backgroundColor: THUMB_CREAM,
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.25,
    shadowRadius: 2,
    elevation: 2
  },
  disabled: { opacity: 0.5 },
  notHeld: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.875),
    color: theme.secondaryTextColor
  },
  stepDown: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(0.875),
    fontWeight: '600',
    color: theme.dangerColor
  }
}))

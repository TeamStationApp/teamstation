import React, {
  useEffect,
  useInsertionEffect,
  useLayoutEffect,
  useMemo,
  useRef
} from 'react'
import { Platform, View } from 'react-native'
import Animated from 'react-native-reanimated'

import type { RosterEntry, RosterSection } from '../../common/api'
import type { StringKey } from '../locales/en_US'
import { lstrings, sprintf } from '../locales/strings'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { ActionButton } from './ActionButton'
import { InPlaceFade } from './InPlaceFade'
import { ListCard } from './ListCard'
import { ListRow } from './ListRow'
import { PersonAffiliationLine } from './PersonAffiliationLine'
import { useMovedTransition, useReorderedRows } from './presenceMotion'
import { Reveal, useLeaving } from './Reveal'
import { positionLabel } from './roleLabels'
import { SectionHeader } from './SectionHeader'
import {
  SharedMotionPreference,
  useMotionPreference
} from './useMotionPreference'

/** The sections of a people list, in order, each with its heading. */
export const PEOPLE_SECTIONS: ReadonlyArray<
  readonly [RosterSection, StringKey]
> = [
  ['admin', 'roster_admins'],
  ['staff', 'roster_staff'],
  ['player', 'roster_players'],
  ['family', 'roster_family'],
  ['spectator', 'roster_spectators'],
  ['follower', 'roster_followers']
]

export interface PeopleListProps {
  /** The same array while nothing was read again. */
  people: RosterEntry[]
  /**
   * What tapping a person opens, or nothing for a row that opens nothing.
   * The caller decides: a player opens their page for whoever may see it,
   * and anybody else opens their profile for whoever manages the level.
   */
  onOpen?: (person: RosterEntry) => (() => void) | undefined
  /**
   * Sections drawn even with nobody in them: the header and a `0` count,
   * and no empty card.
   */
  kept?: readonly RosterSection[]
  /**
   * What adds somebody to a section: a pill left of its count, or under an
   * empty section's header a blue button the size of Add Game.
   */
  adds?: Partial<Record<RosterSection, PeopleAdd>>
}

/** An add on a people section, opening wherever people are added to it. */
export interface PeopleAdd {
  label: string
  /** Names the group, since several sections carry an add. */
  accessibilityLabel: string
  onPress: () => void
}

/**
 * A team's roster, or a division's or league's people: Admins, Staff, Players,
 * Family members, Spectators and Followers. The server decides who is in
 * which section; this draws them in order and leaves out an empty one,
 * unless it is `kept`. Read again while it shows, each section's rows ease to
 * what changed (`PeopleCard`).
 */
export function PeopleList({
  people,
  onOpen,
  kept = [],
  adds = {}
}: PeopleListProps): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const sections = useMemo(() => {
    const found = new Map<RosterSection, RosterEntry[]>()
    for (const person of people) {
      const listed = found.get(person.section)
      if (listed == null) found.set(person.section, [person])
      else listed.push(person)
    }
    return found
  }, [people])
  return (
    <>
      {PEOPLE_SECTIONS.map(([section, heading]) => {
        const listed = sections.get(section) ?? NOBODY
        if (listed.length === 0 && !kept.includes(section)) return null
        const add = adds[section]
        const testID = `people-add-${section}`
        return (
          <View key={section} style={styles.section}>
            <SectionHeader
              title={lstrings[heading]}
              note={String(listed.length)}
              noteActions={
                add == null || listed.length === 0
                  ? undefined
                  : [{ ...add, testID }]
              }
            />
            {listed.length === 0 ? (
              add == null ? null : (
                <ActionButton
                  label={add.label}
                  accessibilityLabel={add.accessibilityLabel}
                  testID={testID}
                  style={styles.emptyAdd}
                  onPress={() => {
                    add.onPress()
                  }}
                />
              )
            ) : (
              <PeopleCard people={listed} keyOf={userIdOf} onOpen={onOpen} />
            )}
          </View>
        )
      })}
    </>
  )
}

const NOBODY: RosterEntry[] = []
const userIdOf = (person: RosterEntry): string => person.userId

/** Add Staff and Add Spectator, each opening the group's Add People screen. */
export function peopleAdds(
  name: string,
  onAddPeople: (role?: 'admin') => void
): Partial<Record<RosterSection, PeopleAdd>> {
  return {
    admin: {
      label: lstrings.people_add_admin,
      accessibilityLabel: sprintf(lstrings.people_add_admin_to, name),
      onPress: () => {
        onAddPeople('admin')
      }
    },
    staff: {
      label: lstrings.people_add_staff,
      accessibilityLabel: sprintf(lstrings.people_add_staff_to, name),
      onPress: () => {
        onAddPeople()
      }
    },
    spectator: {
      label: lstrings.people_add_spectator,
      accessibilityLabel: sprintf(lstrings.people_add_spectator_to, name),
      onPress: () => {
        onAddPeople()
      }
    }
  }
}

export interface PeopleCardProps<P extends PersonPresentation> {
  /** The same array while nothing was read again. */
  people: readonly P[]
  /** Names each person's row, with no space in it (`useReorderedRows`). */
  keyOf: (person: P) => string
  /** As a `PeopleList`'s. */
  onOpen?: (person: P) => (() => void) | undefined
}

/**
 * The card of one section's people. When `people` are read again while it
 * shows, a row whose person changed fades to its new self as its height eases,
 * one whose place changed slides there, and people who join or leave grow in
 * or collapse. What is drawn first stands at once.
 */
export function PeopleCard<P extends PersonPresentation>(
  props: PeopleCardProps<P>
): React.ReactElement {
  const reduced = useMotionPreference(true)
  const slides = Platform.OS === 'web' && !reduced
  return (
    // The rows take the setting from here, not one listener each.
    <SharedMotionPreference.Provider value={reduced}>
      {/* A row has a view more while it slides in a browser: when the viewer
          changes the setting the rows are made again, standing. */}
      <PeopleRows key={String(slides)} {...props} slides={slides} />
    </SharedMotionPreference.Provider>
  )
}

function PeopleRows<P extends PersonPresentation>({
  people,
  keyOf,
  onOpen,
  slides
}: PeopleCardProps<P> & {
  /** In a browser, with motion on. */
  slides: boolean
}): React.ReactElement {
  const { entries, gone } = useLeaving(people, keyOf)
  const order = entries
    .filter(entry => entry.shown)
    .map(entry => entry.key)
    .join(' ')
  const moved = useMovedTransition(order)
  // Nothing is dragged here: every new order is the server's own.
  const dropped = useRef(false)
  const { rows, layout } = useReorderedRows(entries, dropped)
  const move = moved ?? layout
  const card = useHeldHeight(people, slides)
  // What each row showed at the last commit.
  const looks = useRef<ReadonlyMap<string, string>>(new Map())
  const drawn = new Map<string, string>()
  useEffect(() => {
    looks.current = drawn
  })
  const list = (
    <ListCard>
      {rows.map(({ key, item, shown, fresh }) => {
        const onPress = onOpen?.(item)
        const look = personLook(item, onPress != null)
        drawn.set(key, look)
        // In a browser with Reduce Motion on, the cross-fade to a new place
        // would draw a row squashed whose height changes too: one that shows
        // something new takes its place at once, and only fades to it.
        const squashes =
          Platform.OS === 'web' && !slides && looks.current.get(key) !== look
        const row = (
          <Reveal
            key={key}
            shown={shown}
            appear={fresh}
            resizes
            layout={slides || squashes ? undefined : move}
            onGone={() => {
              gone(key)
            }}
          >
            <InPlaceFade id={look}>
              <PersonRow person={item} onPress={onPress} />
            </InPlaceFade>
          </Reveal>
        )
        if (!slides) return row
        // A browser's slide also scales a view from its old height to its new
        // one, as measured once what is in it has had its layout effects. The
        // `Reveal` in it stands at the old height by then, so nothing is
        // drawn squashed; on the `Reveal` itself it would be measured before.
        return (
          <Animated.View key={key} layout={move}>
            {row}
          </Animated.View>
        )
      })}
    </ListCard>
  )
  return slides ? <View ref={card}>{list}</View> : list
}

/**
 * For the view around a card's rows in a browser: keeps it as tall as it was
 * while a render that changes `people` is measured. The rows are measured one
 * by one, each put back at its old height as its turn comes, and until the
 * last of them a page at its end would be pulled back by what the card lost.
 */
function useHeldHeight(
  people: unknown,
  holds: boolean
): React.RefObject<React.ComponentRef<typeof View> | null> {
  const view = useRef<React.ComponentRef<typeof View>>(null)
  const last = useRef(people)
  const height = useRef<number | undefined>(undefined)
  // Read before the render is drawn; every row's own effects come first.
  if (holds && last.current !== people)
    height.current = nodeOf(view.current)?.getBoundingClientRect().height
  useInsertionEffect(() => {
    const node = nodeOf(view.current)
    if (node != null && height.current != null)
      node.style.minHeight = `${height.current}px`
  })
  // Runs after the effects of every row in it, which stand at their old
  // heights by now.
  useLayoutEffect(() => {
    last.current = people
    if (height.current == null) return
    height.current = undefined
    const node = nodeOf(view.current)
    if (node != null) node.style.minHeight = ''
  })
  return view
}

/** The element a view is in a browser. */
const nodeOf = (
  view: React.ComponentRef<typeof View> | null
): HTMLElement | null => view as unknown as HTMLElement | null

/**
 * Everything a person's row shows, by which it fades to its new self. Not
 * the picture's address, which is signed anew on every read.
 */
const personLook = (person: PersonPresentation, opens: boolean): string =>
  [
    person.shortName,
    peopleSubtitle(person),
    person.affiliations,
    inheritedPill(person),
    jerseyLabel(person),
    opens,
    person.avatarUrl == null
  ].join('\n')

const jerseyLabel = ({ jersey }: PersonPresentation): string | undefined =>
  jersey == null || jersey.trim() === '' ? undefined : `#${jersey.trim()}`

/** Shared member/public presentation; callers alone supply navigation. */
export type PersonPresentation = Pick<
  RosterEntry,
  | 'userId'
  | 'shortName'
  | 'section'
  | 'staffRoles'
  | 'isHeadCoach'
  | 'positions'
  | 'avatarUrl'
  | 'inheritedFrom'
  | 'jersey'
> & {
  /** The affiliation line under the name; none on a public page. */
  affiliations?: string
}
export function PersonRow({
  person,
  onPress
}: {
  person: PersonPresentation
  onPress?: () => void
}): React.ReactElement {
  const subtitle = peopleSubtitle(person)
  return (
    <ListRow
      title={person.shortName}
      subtitle={subtitle}
      accessibilityLabel={[person.shortName, subtitle, person.affiliations]
        .filter(part => part != null && part !== '')
        .join(', ')}
      person={{
        userId: person.userId,
        uri: person.avatarUrl
      }}
      badgeLabel={inheritedPill(person)}
      badgeTone="neutral"
      trailing={jerseyLabel(person)}
      // None when there is nothing to say: the badge of a row with no second
      // line may go under the name.
      detailContent={
        person.affiliations == null ||
        person.affiliations === '' ? undefined : (
          <PersonAffiliationLine affiliations={person.affiliations} />
        )
      }
      onPress={onPress}
    />
  )
}

/**
 * What somebody does here, on the line under their name and above their
 * affiliation line: a player's positions, and for an admin or staff the
 * roles they hold, `Coach · Scorekeeper`. Their teams and the players or
 * guardians they are tied to are the affiliation line's.
 */
export function peopleSubtitle<T extends PersonPresentation>(
  person: T
): string | undefined {
  const parts =
    person.section === 'admin' || person.section === 'staff'
      ? person.staffRoles.map(flag => positionLabel(flag, person.isHeadCoach))
      : person.section === 'family'
        ? []
        : person.positions
  return parts.length > 0 ? parts.join(' · ') : undefined
}

/**
 * The pill on somebody given their place by a level above, naming the
 * highest one: `Division coach`, `League admin`, and for a member of a division
 * or league above `Division spectator`.
 */
export function inheritedPill(
  person: Pick<RosterEntry, 'inheritedFrom'>
): string | undefined {
  const from = person.inheritedFrom
  if (from == null) return undefined
  return sprintf(
    lstrings.roster_inherited_pill,
    from.level === 'league'
      ? lstrings.roster_level_league
      : lstrings.roster_level_division,
    lstrings[`roster_role_${from.role}`]
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  section: {
    gap: theme.rem(theme.spaceMdRem)
  },
  emptyAdd: { alignSelf: 'center' as const }
}))

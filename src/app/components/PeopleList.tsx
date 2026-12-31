import React, {
  memo,
  useCallback,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef
} from 'react'
import { Platform, type View } from 'react-native'
import Animated, { type BaseAnimationBuilder } from 'react-native-reanimated'
import { scheduleOnRN, scheduleOnUI } from 'react-native-worklets'

import type { RosterEntry, RosterSection } from '../../common/api'
import { useStableCallback } from '../hooks/useStableCallback'
import type { StringKey } from '../locales/en_US'
import { lstrings, sprintf } from '../locales/strings'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { ActionButton } from './ActionButton'
import { Card } from './Card'
import { useDrawnStart } from './drawnStart'
import { COPY_FRAMES, EasedRow, type RowWait } from './EasedRow'
import { ListRow } from './ListRow'
import { PersonAffiliationLine } from './PersonAffiliationLine'
import { useReorderedRows } from './presenceMotion'
import { Reveal, useLeaving } from './Reveal'
import { positionLabel } from './roleLabels'
import { SectionHeader } from './SectionHeader'
import { rowsInSight, type Sighted, slidesInSight } from './slidesInSight'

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
 * what changed (`PeopleCard`), a section grows in with its first person and
 * collapses with its last, and one that is kept exchanges its card for its
 * add. What is drawn first stands at once.
 *
 * For a page that spaces its parts `spaceLgRem` apart, as every group's does.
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
  // Whether any section has been drawn, for one to join.
  const started = useRef(false)
  const joins = started.current
  useLayoutEffect(() => {
    started.current ||= people.length > 0 || kept.length > 0
  })
  const gap = theme.rem(theme.spaceMdRem)
  return (
    <>
      {PEOPLE_SECTIONS.map(([section, heading]) => {
        const listed = sections.get(section) ?? NOBODY
        const shown = listed.length > 0 || kept.includes(section)
        if (!shown && !joins) return null
        const add = adds[section]
        const testID = `people-add-${section}`
        return (
          <Reveal
            key={section}
            shown={shown}
            appear={joins}
            // On show it has no fade to play if the whole list is taken away,
            // as one the reader may no longer see is: no name stays behind. A
            // section that empties still goes as any `Reveal` does.
            leavesAtOnce={shown}
            gapBefore={theme.rem(theme.spaceLgRem)}
            followsWidth
            style={styles.section}
          >
            <SectionHeader
              easesHeight
              title={lstrings[heading]}
              note={String(listed.length)}
              noteActions={
                add == null || listed.length === 0
                  ? undefined
                  : [{ ...add, testID }]
              }
            />
            <Reveal
              shown={listed.length > 0}
              leavesAtOnce={listed.length > 0}
              gapBefore={gap}
              followsWidth
            >
              <PeopleCard people={listed} keyOf={userIdOf} onOpen={onOpen} />
            </Reveal>
            <Reveal
              shown={listed.length === 0 && add != null}
              leavesAtOnce={listed.length === 0 && add != null}
              gapBefore={gap}
            >
              {add != null && (
                <ActionButton
                  label={add.label}
                  accessibilityLabel={add.accessibilityLabel}
                  testID={testID}
                  style={styles.emptyAdd}
                  onPress={() => {
                    add.onPress()
                  }}
                />
              )}
            </Reveal>
          </Reveal>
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

/** A person's row, as it is drawn. */
interface PersonRowDrawn<P> {
  key: string
  item: P
  opens: boolean
  look: string
  shown: boolean
  fresh: boolean
}

/** How long a slide stays given on the phones: twice what it plays, in ms. */
const SLIDE_KEPT = 400

/** The frames a row takes to grow in, and a few more. */
const GROWN_FRAMES = 20

/** What a card last drew. */
interface CardDrawn<P> {
  people: readonly P[]
  rows: ReadonlyArray<PersonRowDrawn<P>>
}

/**
 * The card of one section's people. When `people` are read again while it
 * shows, a row whose person changed fades to its new self as its height eases,
 * one whose place changed slides there, and people who join or leave grow in
 * or collapse. What is drawn first stands at once.
 *
 * A new read is drawn a few frames late where it changes a row's look: until
 * then a copy of that row's old look, which will fade out over the new one,
 * is drawn faintly for its picture to load. Everything the read changes is
 * then drawn in one render, and a read that comes meanwhile replaces it. A row
 * out of sight takes its new look at once, with no copy, and below what is in
 * sight rows come, go and change their height at once too.
 */
export function PeopleCard<P extends PersonPresentation>({
  people,
  keyOf,
  onOpen
}: PeopleCardProps<P>): React.ReactElement {
  const start = useDrawnStart()
  const rest = useDrawnStart()
  const [, drawAgain] = useReducer((count: number) => count + 1, 0)
  const last = useRef<CardDrawn<P> | undefined>(undefined)
  const wait = useRef<RowWait | 'over' | undefined>(undefined)
  const view = useRef<React.ComponentRef<typeof View>>(null)
  const drawn = useRef<readonly string[]>([])
  const sighted = useRef<
    { people: readonly P[]; sight: Sighted | undefined } | undefined
  >(undefined)
  /** Whose copies have had their frames: a row that changes later has not. */
  const readied = useRef<ReadonlySet<string>>(new Set())
  /** Whether the last render drew the old order, for Android. */
  const held = useRef(false)
  const lowest = useRef<number>(undefined)
  /** When all that the last change had play is over. */
  const stands = useRef(0)
  /** Whether rows still grow in, and whether others wait for that to be drawn. */
  const growing = useRef(false)
  const awaited = useRef(false)
  const was = last.current
  const wasRows = new Map(was?.rows.map(row => [row.key, row]))

  const asked = new Map<string, PersonRowDrawn<P>>()
  for (const item of people) {
    const key = keyOf(item)
    const opens = onOpen?.(item) != null
    const look = personLook(item, opens)
    asked.set(key, { key, item, opens, look, shown: true, fresh: false })
  }
  const changed = new Set<string>()
  for (const { key, look, shown } of was?.rows ?? [])
    if (shown && asked.has(key) && asked.get(key)!.look !== look)
      changed.add(key)
  // Who of them can be seen, asked once for a read: the rest wait for nothing.
  const differs =
    changed.size > 0 ||
    (was != null &&
      (was.rows.some(({ key, shown }) => shown && !asked.has(key)) ||
        [...asked.keys()].some(key => !wasRows.has(key))))
  if (differs && sighted.current?.people !== people)
    sighted.current = {
      people,
      sight: rowsInSight(
        view.current as unknown as Element | null,
        drawn.current
      )
    }
  const sight = sighted.current?.sight
  const eased = new Set(
    [...changed].filter(key => sight == null || sight.rows.has(key))
  )
  // Once its copies have had their frames a read is drawn, unless another that
  // changes a row with no copy yet comes as Android draws the old order again.
  const waits =
    eased.size > 0 &&
    (wait.current !== 'over' ||
      (held.current && [...eased].some(key => !readied.current.has(key))))

  const { entries, gone: drop } = useLeaving(
    waits && was != null ? was.people : people,
    keyOf
  )
  // A row that has gone is no longer drawn: back before the next read is, it
  // comes as anybody new does.
  const gone = useCallback(
    (key: string) => {
      drop(key)
      if (last.current != null)
        last.current = {
          ...last.current,
          rows: last.current.rows.filter(row => row.shown || row.key !== key)
        }
    },
    [drop]
  )
  // Nothing is dragged here: every new order is the server's own.
  const dropped = useRef(false)
  const { rows: ordered, layout } = useReorderedRows(entries, dropped, true)
  // Android draws the old order once more, and with it the old looks.
  const holds = ordered !== entries && was != null
  const listed = new Set(entries.map(({ key }) => key))
  // No row is taken for lower than the lowest was as all last stood: one that
  // grows or collapses as it is measured would say that hundreds fit.
  if (
    sight != null &&
    (lowest.current == null || performance.now() > stands.current)
  )
    lowest.current = sight.least
  const least = lowest.current ?? 0
  // Where the next who joins would stand once all before them have grown in.
  let foot = sight?.top
  /** Whether somebody grows in from now, and whether who joins further down waits for it. */
  let grows = false
  let later = false
  const rows: ReadonlyArray<PersonRowDrawn<P>> = holds
    ? // Not one who has gone since. Who looks the same is given as the newest
      // read has them, as in the render before, so that no row is drawn anew.
      was.rows.flatMap(row => {
        if (!listed.has(row.key)) return []
        const next = asked.get(row.key)
        return [next?.look === row.look ? { ...row, item: next.item } : row]
      })
    : entries.flatMap(({ key, item, shown }) => {
        if (!shown && sight?.below.has(key) === true) return []
        // Who was never drawn comes, unless it is below what can be seen. Under
        // rows that still grow it would be in sight until they have, so it is
        // drawn after that.
        const joins = was != null && !wasRows.has(key)
        const unseen = joins && sight != null && foot != null && foot > sight.to
        if (foot != null)
          foot += Math.max(shown ? least : 0, sight?.heights.get(key) ?? 0)
        if (unseen && (grows || growing.current)) {
          later = true
          return []
        }
        const fresh = joins && !unseen
        grows ||= fresh
        const stays = !shown || (waits && (changed.has(key) || !asked.has(key)))
        const row = (stays ? wasRows : asked).get(key) ?? asked.get(key)
        const { opens, look } = row ?? { opens: false, look: '' }
        return [{ key, item: row?.item ?? item, opens, look, shown, fresh }]
      })

  const order = rows.map(row => row.key)
  // Only what can be seen slides. Android is told who will in the render
  // before, which draws the old order: it goes by the one to come.
  const sliding =
    layout != null
      ? slidesInSight(
          view.current as unknown as Element | null,
          drawn.current,
          holds ? entries.map(({ key }) => key) : order
        )
      : undefined
  // The phones start a slide on another thread, and hold its row where it was
  // until then: a render that took the slide away first left the row there for
  // good. So one that comes while it plays still gives it.
  const slid = useRef<
    { layout: typeof layout; seen: typeof sliding; until: number } | undefined
  >(undefined)
  const plays =
    layout != null
      ? { layout, seen: sliding }
      : slid.current != null && performance.now() < slid.current.until
        ? slid.current
        : undefined
  const seen = plays?.seen
  // A browser's slide scales a row by its old height over its new one, so
  // there one that slides still eases.
  const farChange = (key: string): 'eases' | 'stands' => {
    if (layout != null && Platform.OS !== 'web') return 'stands'
    const slides = layout != null && (sliding == null || sliding.rows.has(key))
    return !slides && sight?.below.has(key) === true ? 'stands' : 'eases'
  }
  // Asks for what a press does as it comes, so that no row is drawn anew for
  // a new `onOpen` that opens the same people.
  const open = useStableCallback((person: PersonPresentation) => {
    onOpen?.(person as P)?.()
  })

  const draw = (next: RowWait | 'over'): void => {
    wait.current = next
    drawAgain()
  }
  // Set as the copies are to take their rows' places, until that is drawn.
  const leads = useRef(false)
  /** Counts the waits, so that one that is over draws nothing. */
  const turn = useRef(0)
  /**
   * Has the thread that draws say when the copies stand there, before the new
   * looks are drawn: a frame counted here can pass before it has them, and a
   * row then stood at its end for a frame, before it eased.
   */
  const awaitCopies = (): void => {
    const mine = turn.current
    const over = (): void => {
      if (turn.current === mine) draw('over')
    }
    scheduleOnUI(() => {
      'worklet'
      requestAnimationFrame(() => {
        scheduleOnRN(over)
      })
    })
  }
  useLayoutEffect(() => {
    drawn.current = order
    held.current = holds
    if (layout != null && Platform.OS !== 'web')
      slid.current = {
        layout,
        seen: sliding,
        until: performance.now() + SLIDE_KEPT
      }
    if (waits && leads.current) {
      leads.current = false
      awaitCopies()
    }
    if (waits || holds) return
    for (const { key, shown } of entries)
      if (!shown && sight?.below.has(key) === true) gone(key)
    last.current = { people, rows }
    wait.current = undefined
    sighted.current = undefined
    awaited.current = later
    if (differs) stands.current = performance.now() + SLIDE_KEPT
    if (grows) {
      growing.current = true
      rest.begin(GROWN_FRAMES, () => {
        growing.current = false
        if (awaited.current) drawAgain()
      })
    }
    turn.current++
    start.drop()
  })
  const readies = waits ? [...eased].join(' ') : undefined
  useLayoutEffect(() => {
    if (readies == null) return
    turn.current++
    leads.current = false
    wait.current = 'copy'
    readied.current = new Set(readies.split(' '))
    start.begin(COPY_FRAMES, () => {
      if (Platform.OS === 'web') {
        draw('over')
        return
      }
      leads.current = true
      draw('whole')
    })
  }, [readies, start])

  return (
    <Card flush ref={view}>
      {rows.flatMap(({ key, item, opens, look, shown, fresh }, index) => {
        const row = (
          <CardRow
            key={`row ${key}`}
            id={key}
            person={item}
            look={look}
            opens={opens}
            shown={shown}
            fresh={fresh}
            waits={
              (waits || holds) && eased.has(key)
                ? (wait.current === 'whole' || holds) &&
                  readied.current.has(key)
                  ? 'whole'
                  : 'copy'
                : undefined
            }
            atOnce={
              changed.has(key) && !eased.has(key) ? farChange(key) : undefined
            }
            layout={seen?.rows.has(key) === false ? undefined : plays?.layout}
            onOpen={open}
            onGone={gone}
          />
        )
        // Named by its place: between two rows that change places it slides
        // along with them. The look is `CardDivider`'s.
        return index === 0
          ? [row]
          : [
              <CardLine
                key={`line ${index}`}
                layout={
                  seen?.lines.has(index) === false ? undefined : plays?.layout
                }
              />,
              row
            ]
      })}
    </Card>
  )
}

interface CardRowProps {
  id: string
  person: PersonPresentation
  look: string
  opens: boolean
  shown: boolean
  fresh: boolean
  waits: RowWait | undefined
  atOnce: 'eases' | 'stands' | undefined
  layout: BaseAnimationBuilder | undefined
  onOpen: (person: PersonPresentation) => void
  onGone: (id: string) => void
}

/**
 * One person's row in a card, drawn again only as something of its own
 * changes: a card is drawn several times for each read it eases to.
 */
const CardRow = memo(function CardRow({
  id,
  person,
  look,
  opens,
  shown,
  fresh,
  waits,
  atOnce,
  layout,
  onOpen,
  onGone
}: CardRowProps): React.ReactElement {
  const press = useCallback(() => {
    onOpen(person)
  }, [onOpen, person])
  // Kept while the row waits or slides, which its box alone is drawn for.
  const content = useMemo(
    () => <PersonRow person={person} onPress={opens ? press : undefined} />,
    [person, opens, press]
  )
  return (
    <EasedRow
      testID="person-row"
      look={look}
      opens={opens}
      shown={shown}
      appear={fresh}
      waits={waits}
      atOnce={atOnce}
      layout={layout}
      onGone={() => {
        onGone(id)
      }}
    >
      {content}
    </EasedRow>
  )
})

/** The line between two rows, which slides along with them. */
const CardLine = memo(function CardLine({
  layout
}: {
  layout: BaseAnimationBuilder | undefined
}): React.ReactElement {
  const styles = getStyles(useTheme())
  return (
    <Animated.View testID="person-line" layout={layout} style={styles.line} />
  )
})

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
  emptyAdd: { alignSelf: 'center' as const },
  line: {
    height: 1,
    marginHorizontal: theme.rem(theme.cardContentInsetRem),
    backgroundColor: theme.defaultBorderColor
  }
}))

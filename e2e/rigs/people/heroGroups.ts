import {
  answered,
  FAILED,
  type HeroChange,
  type HeroChanges,
  type HeroStage,
  inSheet,
  named,
  pressed
} from './heroMotion'
import { TAB_BAR } from './slugMotion'

/**
 * What the Division and League pages, and the group links' extra parent
 * change, change once they are on show.
 */

/** A list read for the first time as its page of pills slides in. */
const FIRST_VISIT = ['Loading', 'Loading games']
/** What a schedule's page holds beside its games: `TabPages` slides it in. */
const SLID_IN = [
  'SCHEDULE',
  'settings-pill-count',
  'settings-pill-button',
  'Create Game',
  / games?$/
]
/** Its glass moves to a pill once that has been measured. */
const PILL_GLASS = /^glass-tab-pill/
/**
 * The administrator's team under their name in the People tab: too long for
 * its row on a phone, it pans sideways by itself (`TickerText`), and starts
 * over when the page reads again.
 */
const PANNING = /^Mudcats [0-9a-f]+$/

/**
 * A failed read's own control, pressed as soon as the reads are let go: the
 * page may read again by itself.
 */
const readAgain = (
  label: string,
  kind: string,
  retry: string,
  shows: string
): HeroChange => ({
  label,
  before: async on => {
    await on.near(retry)
  },
  act: async on => {
    await on.release(kind)
    await on.tapUnless(retry, shows)
    await on.sees(shows)
  },
  dips: true
})
/** A read held from the page's opening: it comes, fails, and is read again. */
const comesAndFails = (
  what: string,
  {
    kind,
    path,
    waiting,
    shows,
    retry
  }: {
    kind: string
    path: string
    /** What the page says while it waits. */
    waiting: string
    shows: string
    /** The control that reads it again, or none where only a visit does. */
    retry?: string
  }
): HeroChange[] => [
  {
    ...answered(`${what} come`, kind, shows, async on => {
      await on.hold(kind)
      await on.open(path, 'manager')
      await on.sees(waiting)
    }),
    repeats: true
  },
  {
    ...answered(`${what} fail`, kind, FAILED, async on => {
      await on.hold(kind, 'fail')
      await on.open(path, 'manager')
      await on.sees(waiting)
    }),
    repeats: true
  },
  ...(retry === undefined
    ? []
    : [readAgain(`${what} are read again`, kind, retry, shows)])
]

/** The People tab, whose team lines pan. */
const peopleCome = (path: string, shows: string): HeroChange[] =>
  comesAndFails('the people', {
    kind: 'level-people',
    path,
    waiting: 'Loading…',
    shows
  }).map(change => ({ ...change, ignore: [PANNING] }))

/** A row's Leave, answered in its sheet, which closes in one frame (#686). */
const leaves = (
  label: string,
  { leave, name, then }: { leave: string; name: string; then?: string },
  before?: HeroChange['before']
): HeroChange =>
  inSheet({
    label,
    before: async on => {
      await before?.(on)
      await on.near(leave)
      await on.tap(leave)
      await on.sees('Break relationship')
    },
    act: async on => {
      await on.tap('Break relationship')
      await on.gone(name)
      if (then !== undefined) await on.sees(then)
    }
  })

/** A step whose list is read once it has come. */
const listed = (change: HeroChange): HeroChange => ({ ...change, dips: true })

/** Rows below it take their new places at once with Reduce Motion on. */
const moves = (change: HeroChange): HeroChange => ({
  ...change,
  cuts: 'Reveal'
})

export const divisionPage: HeroChanges = ({
  division,
  opponent,
  people,
  groups
}) => {
  const path = `/groups/division/${division.id}`
  const teams = `/groups/division/${groups.morning.id}?tab=teams`
  const staff = `/groups/division/${groups.morning.id}?tab=people`
  const leaveOf = (team: { name: string }): string =>
    `Leave ${team.name} from ${groups.morning.name}`
  return named('Division page', [
    answered(
      'the gear comes to its administrator, in the app',
      'scope-invites',
      'settings',
      async on => {
        await on.hold('scope-invites')
        // The app's own page of a division its reader is in, not the group's.
        await on.open(`/divisions/${division.id}`, 'manager')
        await on.sees(division.name)
      }
    ),
    answered(
      'Follow comes to somebody outside the division',
      'follows',
      'Follow',
      async on => {
        await on.hold('follows')
        await on.open(path, 'outsider')
        await on.sees(division.name)
      }
    ),
    answered(
      'the public schedule comes in place of its spinner',
      'division-games',
      opponent.name,
      async on => {
        await on.hold('division-games')
        await on.open(path, 'outsider')
        await on.sees('Follow')
        await on.waits('division-games')
      }
    ),
    {
      ...answered(
        'the schedule comes in place of Loading',
        'division-games',
        'Demo Park',
        async on => {
          await on.hold('division-games')
          await on.open(`${path}?tab=schedule`, 'manager')
          await on.sees('Loading…')
        }
      ),
      ignore: [PILL_GLASS]
    },
    {
      label: 'Upcoming opens, its games still to be read',
      cuts: 'TabPages',
      before: async on => {
        await on.hold('division-games')
      },
      act: async on => {
        await on.tap('Upcoming', 'tab')
        await on.waits('division-games')
      },
      ignore: [...FIRST_VISIT, ...SLID_IN]
    },
    answered('its games come', 'division-games', 'Demo Park'),
    {
      // On a page of their own: the app gives a read ten seconds before it
      // takes itself to be offline.
      ...answered(
        'the sponsored rows come',
        'sponsor-rows',
        'Demo Outfitters',
        async on => {
          await on.hold('sponsor-rows')
          await on.open(`${path}?tab=schedule`, 'manager')
          await on.sees('Demo Park')
          await on.tap('Upcoming', 'tab')
          await on.waits('sponsor-rows')
        }
      ),
      ignore: TAB_BAR
    },
    answered(
      'a schedule that cannot be read opens its line',
      'division-games',
      'Retry division',
      async on => {
        await on.hold('division-games', 'fail')
        await on.open(`${path}?tab=schedule`, 'manager')
        await on.sees('Loading…')
      }
    ),
    readAgain(
      'and is read again',
      'division-games',
      'Retry division',
      'Demo Park'
    ),
    ...comesAndFails('the standings', {
      kind: 'standings',
      path: `${path}?tab=standings`,
      waiting: 'Loading standings…',
      shows: opponent.name,
      retry: 'Retry standings'
    }),
    ...comesAndFails('the statistics', {
      kind: 'division-stats',
      path: `${path}?tab=stats`,
      waiting: 'Loading statistics…',
      shows: 'Pitching',
      retry: 'Retry stats'
    }),
    ...peopleCome(staff, people.coach.name),
    {
      ...answered(
        'somebody who has left the staff goes',
        'level-people',
        people.coach.name,
        async on => {
          await on.release('level-people')
          await on.open(staff, 'manager')
          // To their page, where their membership and its role are taken away,
          // and back. Without the role alone they would be a spectator.
          await on.near(people.assistant.name)
          await on.tap(people.assistant.name)
          await on.near('Member', 'switch')
          await on.tap('Member', 'switch')
          await on.sees('Remove Member from')
          await on.tap('Confirm removal')
          await on.gone('Remove Member from')
          await on.hold('level-people')
          await on.tap('Back')
          await on.sees(people.assistant.name)
          // From its top: a page at its end moves back as it becomes shorter.
          await on.near('Division')
        },
        people.assistant.name
      ),
      ignore: [PANNING]
    },
    ...comesAndFails('the teams', {
      kind: 'division-teams',
      path: teams,
      waiting: 'Loading…',
      shows: groups.gulls.name,
      retry: 'Retry division'
    }),
    pressed('a Leave is refused', leaveOf(groups.gulls), FAILED, async on => {
      await on.refuse('parent-preview')
    }),
    leaves(
      'a team leaves',
      { leave: leaveOf(groups.gulls), name: groups.gulls.name },
      async on => {
        await on.release('parent-preview')
      }
    ),
    leaves('and the last one', {
      leave: leaveOf(groups.terns),
      name: groups.terns.name,
      then: 'No teams in this division yet.'
    })
  ])
}

export const leaguePage: HeroChanges = ({
  league,
  people,
  groups,
  firstSeason
}) => {
  const { harbor, morning, evening, cove, lone } = groups
  const path = `/groups/league/${harbor.id}`
  const leaveOf = (from: string, division: { name: string }): string =>
    `Leave ${division.name} from ${from}`
  return named('League page', [
    answered(
      'Follow comes to somebody outside the league',
      'follows',
      'Follow',
      async on => {
        await on.hold('follows')
        await on.open(`/groups/league/${league.id}`, 'outsider')
        await on.sees(league.name)
      }
    ),
    {
      label: 'more seasons are asked for',
      before: async on => {
        await on.near('See more seasons')
        await on.hold('league-seasons')
      },
      act: async on => {
        await on.tap('See more seasons')
        await on.waits('league-seasons')
      }
    },
    moves(answered('and come', 'league-seasons', firstSeason)),
    ...peopleCome(`${path}?tab=people`, people.coach.name),
    leaves(
      'a division leaves its season',
      { leave: leaveOf(harbor.name, morning), name: morning.name },
      async on => {
        await on.release('level-people')
        await on.open(`${path}?tab=divisions`, 'manager')
      }
    ),
    leaves('and the last one', {
      leave: leaveOf(harbor.name, evening),
      name: evening.name,
      then: 'No divisions yet'
    }),
    leaves(
      'the only division of a league without seasons leaves',
      {
        leave: leaveOf(cove.name, lone),
        name: lone.name,
        then: 'No divisions in this league yet.'
      },
      async on => {
        await on.open(`/groups/league/${cove.id}?tab=divisions`, 'manager')
      }
    )
  ])
}

/** The card a second parent change is made in, opened from a link's review. */
export const extraChange: HeroChanges = ({ opponent, league, groups }) => {
  const { harbor, morning, evening, cove } = groups
  const field = 'Search additional group'
  const searched = (label: string, text: string, gone: string): HeroChange => ({
    label,
    before: async on => {
      await on.hold('group-search')
      await on.near(field)
      await on.fill(field, text)
      await on.waits('group-search')
      // From its top: a page at its end moves back as it becomes shorter.
      await on.near('Add a management relationship')
    },
    act: async (on: HeroStage) => {
      await on.release('group-search')
      await on.gone(gone)
    }
  })
  return named('Extra parent change', [
    moves(
      answered(
        'the preview says who approves',
        'parent-preview',
        'You can approve every affected group.',
        async on => {
          await on.hold('parent-preview')
          await on.open(
            `/groups/league/${harbor.id}/link?target=team&relationship=parent&direction=children`,
            'manager'
          )
          // A team with no league, which may join one.
          await on.fill('Search by name or city', opponent.name)
          await on.near(`Choose ${opponent.name}`)
          await on.tap(`Choose ${opponent.name}`)
          await on.sees('Sending approves for the group you represent.')
        }
      )
    ),
    {
      label: 'it is being saved',
      before: async on => {
        await on.hold('relationship-request', 'fail')
        await on.near('Save')
      },
      act: async on => {
        await on.tap('Save')
        await on.waits('relationship-request')
      }
    },
    answered('and is refused', 'relationship-request', FAILED),
    listed(
      moves(
        pressed(
          'another change opens in the review’s place',
          'Add another parent change',
          'Add an explicit parent change',
          async on => {
            await on.release('relationship-request')
          }
        )
      )
    ),
    pressed('removing is chosen', 'Remove parent', 'Remove parent selected'),
    pressed('and attaching again', 'Attach parent', 'Attach parent selected'),
    moves(pressed('divisions are looked for', 'Find a division', evening.name)),
    moves(searched('a search leaves one of them', evening.name, morning.name)),
    // The search field's Clear goes in one frame (#686).
    inSheet(
      listed(
        moves(
          pressed(
            'one is chosen, and its parent’s step comes',
            `Choose change ${evening.name}`,
            `Choose the parent for ${evening.name}`
          )
        )
      )
    ),
    moves(searched('its parents are looked for', cove.name, league.name))
  ])
}

/** Every screen here, by the name a run of some of them asks for it by. */
export const HERO_GROUPS: Record<string, HeroChanges> = {
  division: divisionPage,
  'extra-change': extraChange,
  // Its divisions leave their league, and its administrator them.
  league: leaguePage
}

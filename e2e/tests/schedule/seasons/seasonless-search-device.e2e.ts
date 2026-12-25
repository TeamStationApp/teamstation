import type { HarnessContext } from '../../../core/spec'
import { defineHarness } from '../../../core/spec'
import { typeIntoField } from '../../../core/typeInto'
import { type Box, measure } from '../../../rigs/app/keyboardDock'
import {
  type Bounds,
  byId,
  type ViewNode
} from '../../../rigs/app-shell/longListsLogic'
import { settled, tapAt } from '../../../rigs/app-shell/longListsPhone'
import {
  bottomOf,
  bringClear,
  check,
  fieldText,
  footOf,
  keyboardUp,
  named,
  onPhone,
  open,
  picture,
  press,
  pressUntil,
  type SeasonsPhone,
  see,
  shownNow,
  stroke,
  toEnd,
  unseen,
  until,
  wordsOf
} from '../../../rigs/schedule/seasonsPhone'
import { apiAs } from '../divisions/divisionWeb'

/**
 * The group link screen's docked search on the phone app over the
 * `seasonless-league` world, whose web half, with the field at the top, is
 * `schedule/seasons/seasonless-divisions`: Add existing division, Join a
 * division, and the review card's Add another parent change. On each the
 * field stands clear of the tab bar, rides the keyboard up and back down
 * through the frames between, keeps what is typed as its answer arrives and
 * as a drag puts the keyboard away, and the page's last card and what is
 * under it scroll clear of it; choosing a card takes the field and the
 * keyboard away, and going back to the search brings the field back.
 *
 * A drag always puts the keyboard away, so with it up the check is that the
 * card found stands above the raised field.
 *
 * `refused-card`: 10U cannot join Spring 2027, where its Owls play in 12U.
 * Tapped with the keyboard up, its card puts the keyboard away with the
 * field, and the refusal is read clear of it.
 */

const FIELD = 'Group search field'
const INPUT = 'search-field-input'
const SEE_MORE = 'See more of the league’s divisions'
const CHOOSE_ANOTHER = 'Choose another group'
const ANOTHER_CHANGE = 'Add another parent change'
/** A search that finds nothing, for a page with nothing behind the field. */
const NOTHING = 'zzqx'

const fieldBox = (nodes: ViewNode[]): Bounds | undefined =>
  byId(nodes, FIELD)?.bounds

/** Where the page must stay above: the docked field's top. */
const fieldTop = (nodes: ViewNode[]): number =>
  fieldBox(nodes)?.y ?? footOf(nodes)

/** The field where it rests, once the screen is still. */
async function atRest(run: SeasonsPhone): Promise<Bounds> {
  await until(run, 'the search field is on screen', fieldBox)
  const nodes = await settled(run.phone.m)
  const box = fieldBox(nodes)
  check(
    run,
    box != null && bottomOf(box) <= footOf(nodes),
    'the search field floats clear of the tab bar'
  )
  return box!
}

/** Waits until the field stands well above its rest: a keyboard is under it. */
async function raised(run: SeasonsPhone, rest: Bounds): Promise<Bounds> {
  return await until(run, 'the field rides up with the keyboard', nodes => {
    const box = fieldBox(nodes)
    return box != null && box.y < rest.y - 2 * rest.height ? box : undefined
  })
}

/** Waits until the field is back where it rested, the keyboard gone. */
async function lowered(run: SeasonsPhone, rest: Bounds): Promise<void> {
  await until(run, 'the field is back at its rest', nodes => {
    const box = fieldBox(nodes)
    return box != null && Math.abs(box.y - rest.y) < rest.height / 4
  })
  await until(
    run,
    'the keyboard is away',
    async () => (await keyboardUp(run)) !== true || undefined
  )
}

/** The field's label, its placeholder too: the search's, or the added change's. */
const LABEL = /^Search (by name or city|additional group)$/

/** Types a search in place of what the field holds; the keyboard stays up. */
async function search(run: SeasonsPhone, text: string): Promise<void> {
  const { m } = run.phone
  const input = byId(await settled(m), INPUT)
  const label = input == null ? '' : wordsOf(input)
  const name = LABEL.test(label) ? label : 'Search by name or city'
  await typeIntoField(m, { id: INPUT, name }, text)
  await holds(run, text, 'typed')
}

/** The field still reads `text`. A phone that reports no value says nothing. */
async function holds(
  run: SeasonsPhone,
  text: string,
  when: string
): Promise<void> {
  const read = await fieldText(run, INPUT)
  if (read == null) {
    run.lines.push(`the phone reports no text in the field (${when})`)
    return
  }
  // An empty field can report its placeholder.
  check(
    run,
    read === text || (text === '' && LABEL.test(read)),
    text === ''
      ? `${when}, the field is empty`
      : `${when}, the field reads what was typed`
  )
}

interface Searched {
  /** The screen, in an artifact's name. */
  name: string
  /** What its cards' names start with. */
  card: string
  /** A search that finds more cards than a screen holds. */
  many: string
  /** What stands over the cards leaves them under the raised keyboard. */
  low?: boolean
}

/** The field through a search: up, typed in, dragged away, scrolled past. */
async function dockedSearch(
  run: SeasonsPhone,
  { name, card, many, low = false }: Searched
): Promise<Bounds> {
  const { ctx, phone } = run
  const { m, platform } = phone
  const rest = await atRest(run)

  // The ride, over a page a search has emptied: the field's own edge is the
  // only one there to follow.
  await search(run, NOTHING)
  await raised(run, rest)
  await m.hideKeyboard()
  await lowered(run, rest)
  const ride = await measure(
    ctx,
    m,
    `${name}-${platform}`,
    async () => {
      await m.tapOn({ id: INPUT })
      await raised(run, rest)
      await m.hideKeyboard()
      await lowered(run, rest)
    },
    async (): Promise<Box> => fieldBox(await settled(m)) ?? rest,
    true
  )
  if (ride != null) {
    check(run, ride.up, 'the field rises over frames, never in one')
    check(run, ride.down, 'the field goes back down over frames')
  }

  // Typed: the text stands as the cards it finds arrive above the keyboard.
  await search(run, many)
  const found = new RegExp(`^${card} ${many} `)
  const up = await raised(run, rest)
  if (!low) {
    // Most of the first card: on a short phone its foot is under the field,
    // which it scrolls clear of below.
    await until(run, `${many} finds its cards`, nodes => {
      const first = shownNow(nodes, found)
      return first != null && first.y + first.height / 2 <= up.y
    })
    await holds(run, many, 'answered')
  }
  await picture(run, `${name}-keyboard`)

  // A drag up the page puts the keyboard away and leaves the text.
  await stroke(run, 42, 25)
  await lowered(run, rest)
  await bringClear(run, found, fieldTop)
  await holds(run, many, 'after the drag')

  // The page's end: its last card and its Cancel, clear of the field.
  const end = await toEnd(run)
  const top = fieldTop(end)
  const last = named(end, found).at(-1)
  check(
    run,
    last != null && bottomOf(last.bounds!) <= top,
    `the last card${last == null ? '' : `, ${wordsOf(last)},`} scrolls clear of the field`
  )
  const cancel = named(end, /^Cancel( additional change)?$/).at(-1)
  check(
    run,
    cancel != null && bottomOf(cancel.bounds!) <= top,
    'Cancel, under it, scrolls clear too'
  )
  await picture(run, `${name}-end`)
  return rest
}

/**
 * Searches for one group and taps its card: field and keyboard leave
 * together. The keyboard is still up at the tap wherever the card stands
 * above it; a card under it is dragged clear first.
 */
async function chooseCard(
  run: SeasonsPhone,
  query: string,
  card: string
): Promise<void> {
  await search(run, query)
  await tapAt(run.phone.m, await bringClear(run, card, fieldTop))
  await until(run, 'the field has faded out', nodes => fieldBox(nodes) == null)
  await until(
    run,
    'the keyboard left with it',
    async () => (await keyboardUp(run)) !== true || undefined
  )
}

/** Choose another group: the search again, its field back where it rested. */
async function searchAgain(
  run: SeasonsPhone,
  card: string,
  rest: Bounds
): Promise<void> {
  await pressUntil(run, CHOOSE_ANOTHER, 'the field fades back in', fieldBox)
  await lowered(run, rest)
  await bringClear(run, card, fieldTop)
}

const linkPath = (
  kind: string,
  id: string,
  target: string,
  relationship: string
): string =>
  `groups/${kind}/${id}/link?target=${target}&relationship=${relationship}&direction=children`

async function addExistingDivision(ctx: HarnessContext): Promise<void> {
  let season = ''
  await onPhone(
    ctx,
    'search-add-existing',
    'lakesideAdmin',
    async run => {
      const { ids, n, phone } = run
      await open(
        run,
        `${linkPath('league', ids.lakeside, 'division', 'parent')}&seasonId=${season}`,
        `In ${n('Lakeside LL')}`
      )
      await atRest(run)
      // Twenty of the league's divisions, then See more, over the field; it
      // brings the last of them, the oldest clinic.
      const more = await bringClear(run, SEE_MORE, fieldTop)
      await tapAt(phone.m, more)
      await bringClear(run, `Add ${n('Lakeside Clinic 01')}`, fieldTop)
      await unseen(run, SEE_MORE)
      await picture(run, 'search-add-existing-more')

      const rest = await dockedSearch(run, {
        name: 'search-add-existing',
        // Another world's clinics are other divisions, to be invited.
        card: '(Add|Choose)',
        many: 'Lakeside Clinic'
      })
      const classic = n('Labor Day Classic')
      await chooseCard(run, classic, `Choose ${classic}`)
      await searchAgain(run, `Choose ${classic}`, rest)
    },
    async ({ ids, world }) => {
      // A season with none of Lakeside LL's twenty-two divisions in it.
      const made = await apiAs(
        ctx,
        world,
        'lakesideAdmin',
        'POST',
        '/seasons',
        {
          leagueId: ids.lakeside,
          name: 'Fall 2027',
          startsOn: '2027-09-01',
          endsOn: '2027-11-30',
          timezone: 'UTC',
          idempotencyKey: `${world.nonce}-search-fall-2027`
        }
      )
      if (made.status !== 201)
        throw new Error(`the season was not made: ${JSON.stringify(made.body)}`)
      season = (made.body as { id: string }).id
    }
  )
}

async function joinDivision(ctx: HarnessContext): Promise<void> {
  await onPhone(ctx, 'search-join-division', 'leagueAdmin', async run => {
    const { ids, n } = run
    await open(
      run,
      linkPath('division', ids.majors, 'team', 'participation'),
      'Join a division'
    )
    const rest = await dockedSearch(run, {
      name: 'search-join-division',
      card: 'Choose',
      many: 'Lakeside Reserves'
    })
    const team = n('Lakeside Comets')
    await chooseCard(run, team, `Choose ${team}`)
    await searchAgain(run, `Choose ${team}`, rest)
  })
}

async function anotherParentChange(ctx: HarnessContext): Promise<void> {
  await onPhone(ctx, 'search-another-change', 'leagueAdmin', async run => {
    const { ids, n, phone } = run
    const classic = n('Labor Day Classic')
    await open(
      run,
      `${linkPath('league', ids.riverside, 'division', 'parent')}&seasonId=${ids.spring2027}`,
      `In ${n('Riverside LL')}`
    )
    await atRest(run)
    await chooseCard(run, classic, `Choose ${classic}`)
    const another = async (): Promise<void> => {
      await pressUntil(run, ANOTHER_CHANGE, 'the field fades back in', fieldBox)
      await see(
        run,
        /^(Choose the child group\.|Find a team|Cancel additional change)$/
      )
    }
    await another()
    await dockedSearch(run, {
      name: 'search-another-change',
      card: 'Choose change',
      many: 'Lakeside Reserves',
      low: true
    })
    // The child, then its parent: the field stays for the second search, and
    // starts it empty.
    const tigers = n('Tigers')
    await search(run, tigers)
    await tapAt(
      phone.m,
      await bringClear(run, `Choose change ${tigers}`, fieldTop)
    )
    await see(
      run,
      /^(Choose the parent for .*|Find a (league|division) parent)$/
    )
    await holds(run, '', 'for the parent')
    const league = n('Riverside LL')
    await chooseCard(run, league, `Choose change ${league}`)
    await bringClear(run, 'Remove change 2')
    await another()
    await atRest(run)
  })
}

async function refusedCard(ctx: HarnessContext): Promise<void> {
  await onPhone(ctx, 'search-refused-card', 'leagueAdmin', async run => {
    const { ids, n, world } = run
    await open(
      run,
      `${linkPath('league', ids.riverside, 'division', 'parent')}&seasonId=${ids.spring2027}`,
      `In ${n('Riverside LL')}`
    )
    const rest = await atRest(run)
    await search(run, n('10U'))
    await raised(run, rest)
    await press(run, `Add ${n('10U')}`)
    const refusal = `${n('Owls')} already plays in ${n('12U')} this season`
    await lowered(run, rest)
    await bringClear(run, refusal, fieldTop)
    await picture(run, 'search-refused-card')
    await ctx.checkpoint(
      'refusal-read',
      {
        expect: [{ text: refusal }],
        readBack: async () => {
          const read = await apiAs(
            ctx,
            world,
            'leagueAdmin',
            'GET',
            `/divisions/${ids.tenU}`
          )
          const { group } = read.body as { group: { season: unknown } }
          check(run, group.season == null, '10U is still in no season')
        }
      },
      run.phone.m
    )
  })
}

export default defineHarness({
  id: 'schedule/seasons/seasonless-search-device',
  title:
    'The docked search of Add existing division, Join a division and Add another parent change rides the keyboard on the phone app, and a refused division says why',
  kind: 'e2e',
  covers: [
    'src/app/screens/GroupLinkScreen.tsx',
    'src/app/screens/SearchFieldDock.tsx',
    'src/app/components/SearchField.tsx',
    'src/app/components/GroupSearchCard.tsx',
    'src/app/screens/existingDivisions.ts',
    'src/server/dev/fixtures/seasonlessLeague.ts'
  ],
  stack: 'isolated',
  fixtures: ['seasonless-league'],
  exclusive: false,
  surfaces: {
    'ios-app': {
      devices: [{ role: 'phone', needs: ['ios-phone'], simulator: 'allowed' }]
    },
    'android-app': {
      devices: [
        { role: 'phone', needs: ['android-phone'], simulator: 'allowed' }
      ]
    }
  },
  services: [],
  apps: ['teamstation-ios', 'teamstation-android'],
  secrets: [],
  costUsd: 0,
  minutes: 8,
  guards: [],
  faults: ['api-500', 'wrong-data', 'app-crash'],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'add-existing-division': addExistingDivision,
    'join-a-division': joinDivision,
    'another-parent-change': anotherParentChange,
    'refused-card': refusedCard
  }
})

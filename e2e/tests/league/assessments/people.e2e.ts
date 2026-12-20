import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import {
  add,
  addedIs,
  assessorIds,
  at,
  buttonColour,
  createBesideField,
  gapBetween,
  isRed,
  oneLineRows,
  onTop,
  playerNumbers,
  proof,
  remove,
  removeOf,
  saveIs,
  search,
  seedPeople,
  still,
  textColour,
  unlisted
} from '../../../rigs/league/assessmentPeople'
import { stackSql } from '../../../rigs/umpires/seed'
import { NARROW, openPath, signedIn, WIDE } from '../../../rigs/umpires/session'
import { fill, fitsWidth, until } from '../../../rigs/umpires/web'

/** The round Create player button, in the scene on top. */
const CREATE =
  '[data-scene-role="top"] [role="button"][aria-label="Create player"]'

/**
 * Checks the round Create player button is green, right of the search
 * field, and as tall as it, its top and bottom on the field's (±1 px).
 */
async function createBeside(web: WebSession): Promise<void> {
  const create = await createBesideField(web)
  expect(create.gap, 'right of the field').gte(0)
  expect(create.gap, 'right beside it').lte(16)
  expect(Math.abs(create.top), 'its top on the field’s').lte(1)
  expect(Math.abs(create.bottom), 'its bottom on the field’s').lte(1)
  expect(Math.abs(create.width - create.height), 'round').lte(1)
  const parts = /rgba?\((\d+), (\d+), (\d+)/.exec(create.fill)
  expect(parts, 'a fill').not.eq(null)
  const [r, g, b] = [1, 2, 3].map(at => Number(parts![at]))
  expect(g - Math.max(r, b), 'green').gte(40)
}

/** The Players and Assessors screens, their Add screens and their routes. */
async function screensAndSearch(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('umpire-league')
  const people = await seedPeople(ctx, world)
  const { path, id, ids } = people
  const sql = stackSql(ctx)
  const ada = await signedIn(ctx, world, 'ada', WIDE, { clock: false, path })
  const tap = async (web: WebSession, text: string): Promise<void> =>
    await web.m.tapOn({ text, timeout: 15000 })

  // The overview links to the two screens in place of its inline lists.
  await ctx.checkpoint(
    'overview-rows',
    {
      expect: [
        { text: '^Players · 2$', timeout: 20000 },
        { text: '^Assessors · 1$' },
        { text: '^Automatic numbering$', absent: true },
        { text: '^Add players$', absent: true },
        { text: '^Add assessors$', absent: true }
      ]
    },
    ada.m
  )
  await proof(ctx, ada, 'assessment-overview-1440.png')

  // Players: the numbering row, both of its messages, and the numbers.
  await tap(ada, '^Players · 2$')
  await at(ada, '/assessments/' + id + '/players')
  await onTop(ada, 'Number unnumbered players')
  await tap(ada, '^Number unnumbered players.*')
  await ctx.checkpoint(
    'numbered-one',
    {
      expect: [{ text: '.*Numbered 1 player$', timeout: 15000 }],
      readBack: async () => {
        expect(await playerNumbers(ctx, id)).deep.eq({
          [ids.billy]: 10,
          [ids.banks]: 1
        })
      }
    },
    ada.m
  )
  await onTop(ada, '#1')
  await proof(ctx, ada, 'players-screen-numbered-1440.png')
  await tap(ada, '^Number unnumbered players.*')
  await ctx.checkpoint(
    'all-numbered',
    {
      expect: [
        { text: '.*All players already have numbers\\.$', timeout: 15000 }
      ],
      readBack: async () => {
        expect(await playerNumbers(ctx, id)).deep.eq({
          [ids.billy]: 10,
          [ids.banks]: 1
        })
      }
    },
    ada.m
  )
  await proof(ctx, ada, 'players-screen-all-numbered-1440.png')

  // A player's dialog: tryout number, birth date, the gap above Save and a
  // red Remove player. The birth date saves to the league registration.
  // Each member row reads the name with its tryout number.
  await tap(ada, '^Billy Lee #10$')
  await ada.m.assertVisible({ id: 'registration-save', timeout: 15000 })
  await ada.m.assertVisible({ text: 'Tryout number' })
  await ada.m.assertVisible({ text: '^Remove player$' })
  const registration = await sql(
    'select coalesce(max(version), 0) as v from league_player_registrations where league_id=$1 and user_id=$2',
    [world.ids.league, ids.billy]
  )
  await ada.m.tapOn({ id: 'registration-birth-date' })
  await fill(ada, 'Year', '2014')
  await ada.m.tapOn({ css: '[aria-label^="Choose month:"]' })
  await ada.m.tapOn({ css: '[aria-label="August"]' })
  await ada.m.tapOn({ css: '[aria-label="Choose 2014-08-16"]' })
  await ada.m.tapOn({ text: '^Use date$' })
  await ctx.checkpoint(
    'player-dialog',
    {
      expect: [
        { text: '.*Birth date \\(optional\\).*' },
        { text: '.*2014-08-16.*' },
        { text: '^Remove player$' },
        { id: 'registration-save' }
      ],
      readBack: async () => {
        const gap = await gapBetween(
          ada,
          '[data-testid="registration-birth-date"]',
          '[data-testid="registration-save"]'
        )
        expect(gap, 'the gap above Save').to.be.at.least(15)
        expect(
          isRed(await textColour(ada, 'Remove player')),
          'Remove player is red'
        ).eq(true)
      }
    },
    ada.m
  )
  await proof(ctx, ada, 'player-dialog-birth-date-1440.png')
  await ada.m.tapOn({ id: 'registration-save' })
  await until(
    ada,
    () => document.querySelector('[data-testid="registration-save"]') === null
  )
  await ctx.checkpoint(
    'birth-date-saved',
    {
      readBack: async () => {
        const { rows } = await sql(
          'select birth_date::text as d, version from league_player_registrations where league_id=$1 and user_id=$2',
          [world.ids.league, ids.billy]
        )
        expect(rows.map(row => row.d)).deep.eq(['2014-08-16'])
        expect(Number(rows[0].version)).gt(Number(registration.rows[0].v))
      }
    },
    ada.m
  )

  // Add players: Search person rows, a switch on beside those added, adds staged
  // until Save, and the round Create player button beside the field.
  await tap(ada, '^Add players$')
  await at(ada, '/assessments/' + id + '/players/add')
  await addedIs(ada, 'Billy Lee', true)
  await addedIs(ada, 'Ernie Banks', true)
  await ada.m.assertVisible({ text: '^Cancel$' })
  await ada.m.assertVisible({ text: '^Save$' })
  // Nothing staged yet: Save is grey and disabled.
  await saveIs(ada, false)
  const header = await ada.web.evaluate(() => {
    const box = (label: string): DOMRect | null => {
      const scene = document.querySelector('[data-scene-role="top"]')
      if (scene === null) return null
      const leaf = [...scene.querySelectorAll('div, span')].find(
        n =>
          n.children.length === 0 &&
          String(n.textContent).trim() === label &&
          n.getBoundingClientRect().width > 0
      )
      if (leaf === undefined) return null
      const button = leaf.closest('[role="button"]')
      if (button !== null) return button.getBoundingClientRect()
      return leaf.getBoundingClientRect()
    }
    const cancel = box('Cancel')
    const save = box('Save')
    return cancel === null || save === null
      ? null
      : {
          cancelRight: cancel.right,
          saveLeft: save.left,
          saveRight: save.right,
          top: Math.max(cancel.top, save.top),
          width: innerWidth
        }
  })
  expect(header, 'Cancel and Save in the header').not.eq(null)
  expect(header!.saveLeft, 'Save to the right of Cancel').gte(
    header!.cancelRight
  )
  expect(header!.saveRight, 'Save at the upper right').gt(header!.width * 0.6)
  expect(header!.top, 'in the header').lt(200)
  await ctx.checkpoint(
    'added-rows',
    {
      readBack: async () => {
        const rows = await oneLineRows(ada)
        expect(
          rows.every(row => row.remove),
          'a switch, on, beside every added row'
        ).eq(true)
        await createBeside(ada)
      }
    },
    ada.m
  )
  // The plus opens Create player; closing it changes nothing.
  await ada.m.tapOn({ css: CREATE, timeout: 15000 })
  await ada.m.assertVisible({ id: 'registration-birth-date', timeout: 15000 })
  // The dialog's own Cancel, at its place once the dialog has scaled in: the
  // header's, under the dialog, reads the same.
  await still(ada)
  const dialogCancel = await ada.web.evaluate(() => {
    const leaves = [...document.querySelectorAll('div, span')].filter(
      node =>
        node.children.length === 0 &&
        String(node.textContent).trim() === 'Cancel' &&
        node.getBoundingClientRect().width > 0
    )
    const last = leaves[leaves.length - 1]
    if (last === undefined) return null
    const box = last.getBoundingClientRect()
    return `${Math.round(box.x + box.width / 2)},${Math.round(box.y + box.height / 2)}`
  })
  expect(dialogCancel, "the dialog's Cancel").not.eq(null)
  await ada.m.tapOn({ point: dialogCancel! })
  await until(
    ada,
    () =>
      document.querySelector('[data-testid="registration-birth-date"]') === null
  )
  await saveIs(ada, false)
  await search(ada, 'Search players', 'willie')
  await addedIs(ada, 'Willie Mays', false)
  await addedIs(ada, 'Willie McCovey', false)
  await ctx.checkpoint(
    'league-players-only',
    {
      expect: [
        { text: '^Willie Mays.*' },
        { text: '^Willie McCovey.*' },
        { text: '.*Willie Randolph.*', absent: true }
      ],
      readBack: async () => {
        // Each is the Search screen's person row, with no kind pill and no
        // switch inside it, and its switch beside it off before it is added.
        const rows = await oneLineRows(ada)
        const labels = rows.map(row => row.label)
        expect(
          rows.every(row => !row.remove && row.addSwitch),
          'a switch, off, beside every row not added'
        ).eq(true)
        expect(labels.some(label => label.startsWith('Willie Mays'))).eq(true)
        expect(labels.some(label => label.startsWith('Willie McCovey'))).eq(
          true
        )
        expect(labels.some(label => label.includes('Randolph'))).eq(false)
      }
    },
    ada.m
  )
  // A tap adds and clears the field, ready for the next name.
  await add(ada, 'Willie Mays')
  await saveIs(ada, true)
  await search(ada, 'Search players', 'willie')
  await add(ada, 'Willie McCovey')
  await proof(ctx, ada, 'add-players-rows-1440.png')
  // A removal staged under one search holds under the next.
  await search(ada, 'Search players', 'banks')
  await remove(ada, 'Ernie Banks')
  await addedIs(ada, 'Ernie Banks', false)
  await search(ada, 'Search players', '')
  for (const name of ['Billy Lee', 'Willie Mays', 'Willie McCovey'])
    await addedIs(ada, name, true)
  await unlisted(ada, 'Ernie Banks')
  await ctx.checkpoint(
    'staged-rows',
    {
      readBack: async () => {
        const rows = await oneLineRows(ada)
        expect(rows.map(row => row.label.split(',')[0]).sort()).deep.eq([
          'Billy Lee',
          'Willie Mays',
          'Willie McCovey'
        ])
        expect(rows.every(row => row.remove)).eq(true)
      }
    },
    ada.m
  )
  expect(await playerNumbers(ctx, id)).deep.eq({
    [ids.billy]: 10,
    [ids.banks]: 1
  })
  await tap(ada, '^Save$')
  await at(ada, '/assessments/' + id + '/players')
  await ctx.checkpoint(
    'staged-saved',
    {
      expect: [{ text: '^Willie McCovey( #\\d+)?$', timeout: 15000 }],
      readBack: async () => {
        expect(await playerNumbers(ctx, id)).deep.eq({
          [ids.billy]: 10,
          [ids.mays]: null,
          [ids.mccovey]: null
        })
      }
    },
    ada.m
  )
  await onTop(ada, 'Willie Mays')
  await tap(ada, '^Number unnumbered players.*')
  await ctx.checkpoint(
    'numbered-two',
    {
      expect: [{ text: '.*Numbered 2 players$', timeout: 15000 }],
      readBack: async () => {
        // The lowest free numbers, by last name: Mays before McCovey.
        expect(await playerNumbers(ctx, id)).deep.eq({
          [ids.billy]: 10,
          [ids.mays]: 1,
          [ids.mccovey]: 2
        })
      }
    },
    ada.m
  )

  // Cancel writes nothing.
  await tap(ada, '^Add players$')
  await at(ada, '/players/add')
  await remove(ada, 'Willie McCovey')
  await search(ada, 'Search players', 'banks')
  await add(ada, 'Ernie Banks')
  await tap(ada, '^Cancel$')
  await at(ada, '/assessments/' + id + '/players')
  await ctx.checkpoint(
    'cancel-writes-nothing',
    {
      expect: [{ text: '^Willie McCovey( #\\d+)?$', timeout: 15000 }],
      readBack: async () => {
        expect(await playerNumbers(ctx, id)).deep.eq({
          [ids.billy]: 10,
          [ids.mays]: 1,
          [ids.mccovey]: 2
        })
      }
    },
    ada.m
  )

  // Removing a player with ratings asks first, in red.
  await tap(ada, '^Add players$')
  await at(ada, '/players/add')
  await remove(ada, 'Billy Lee')
  await saveIs(ada, true)
  await tap(ada, '^Save$')
  await ctx.checkpoint(
    'rated-removal-confirmation',
    {
      expect: [
        { text: '^Remove Billy Lee\\?$', timeout: 15000 },
        {
          text: '^Their ratings and notes on this assessment will be deleted\\.$'
        },
        { text: '^Remove$' }
      ],
      readBack: async () => {
        expect(isRed(await buttonColour(ada, 'Remove')), 'Remove is red').eq(
          true
        )
        expect(Object.keys(await playerNumbers(ctx, id))).to.include(ids.billy)
      }
    },
    ada.m
  )
  await proof(ctx, ada, 'rated-removal-confirmation-1440.png')
  await tap(ada, '^Remove$')
  await at(ada, '/assessments/' + id + '/players')
  await ctx.checkpoint(
    'rated-player-removed',
    {
      expect: [{ text: '^Billy Lee( #\\d+)?$', absent: true, timeout: 15000 }],
      readBack: async () => {
        expect(await playerNumbers(ctx, id)).deep.eq({
          [ids.mays]: 1,
          [ids.mccovey]: 2
        })
        const { rows } = await sql(
          'select count(*) as n from assessment_entries where assessment_id=$1 and player_id=$2',
          [id, ids.billy]
        )
        expect(Number(rows[0].n)).eq(0)
      }
    },
    ada.m
  )

  // Assessors: only those of the league who can sign in, and no create
  // button beside the full-width field.
  await openPath(ctx, ada, path)
  await tap(ada, '^Assessors · 1$')
  await at(ada, '/assessments/' + id + '/assessors')
  await onTop(ada, 'Uma Lee')
  await ada.m.assertVisible({ text: '^Add assessors$' })
  await proof(ctx, ada, 'assessors-screen-1440.png')
  await tap(ada, '^Add assessors$')
  await at(ada, '/assessors/add')
  await addedIs(ada, 'Uma Lee', true)
  await search(ada, 'Search assessors', 'lee')
  await addedIs(ada, 'Ada Lee', false)
  await addedIs(ada, 'Uma Lee', true)
  await ctx.checkpoint(
    'assessors-league-only',
    {
      expect: [
        { text: '^Ada Lee.*' },
        // Bobby is only Uma's ward: nothing ties Bobby to the league.
        { text: '.*Bobby Lee.*', absent: true }
      ],
      readBack: async () => {
        await oneLineRows(ada)
        expect(
          await ada.web.evaluate(
            (selector: string) => document.querySelector(selector) === null,
            CREATE
          ),
          'no create button for assessors'
        ).eq(true)
      }
    },
    ada.m
  )
  await proof(ctx, ada, 'assessor-search-1440.png')
  await search(ada, 'Search assessors', 'willie')
  await ctx.checkpoint(
    'assessors-sign-in-only',
    {
      // The league's Willies play but cannot sign in; Randolph is not the
      // league's at all.
      expect: [
        { text: '^Nothing matches\\.$', timeout: 15000 },
        { text: '.*Willie Mays.*', absent: true },
        { text: '.*Willie McCovey.*', absent: true }
      ]
    },
    ada.m
  )
  await search(ada, 'Search assessors', 'ada')
  await add(ada, 'Ada Lee')
  await tap(ada, '^Save$')
  await at(ada, '/assessments/' + id + '/assessors')
  await ctx.checkpoint(
    'assessor-added',
    {
      expect: [{ text: '^Ada Lee$', timeout: 15000 }],
      readBack: async () => {
        expect(await assessorIds(ctx, id)).deep.eq(
          [world.accounts.ada.userId, world.accounts.uma.userId].sort()
        )
      }
    },
    ada.m
  )

  // Each new address opens its own screen when loaded afresh.
  for (const [suffix, shown] of [
    ['/players', 'Number unnumbered players'],
    ['/assessors', 'Add assessors'],
    ['/players/add', 'Search players'],
    ['/assessors/add', 'Search assessors']
  ] as const) {
    await openPath(ctx, ada, path + suffix)
    await at(ada, path + suffix)
    await ctx.checkpoint(
      'reload-' + suffix.slice(1).replace('/', '-'),
      {
        readBack: async () => {
          if (suffix.endsWith('/add'))
            await until(
              ada,
              (selector: string) =>
                document.querySelector(
                  '[data-scene-role="top"] input[aria-label="' + selector + '"]'
                ) !== null,
              shown
            )
          else await onTop(ada, shown)
          await at(ada, path + suffix)
        }
      },
      ada.m
    )
  }

  // At phone width: the overview rows, the Players screen and the search rows.
  const phone = await signedIn(ctx, world, 'ada', NARROW, {
    clock: false,
    path
  })
  await ctx.checkpoint(
    'phone-overview-rows',
    {
      expect: [
        { text: '^Players · 2$', timeout: 20000 },
        { text: '^Assessors · 2$' }
      ],
      readBack: async () => {
        expect(await fitsWidth(phone)).eq(true)
      }
    },
    phone.m
  )
  await proof(ctx, phone, 'assessment-overview-390.png')
  await tap(phone, '^Players · 2$')
  await at(phone, '/players')
  await onTop(phone, 'Willie McCovey')
  await tap(phone, '^Number unnumbered players.*')
  await ctx.checkpoint(
    'phone-players-screen',
    {
      expect: [
        { text: '.*All players already have numbers\\.$', timeout: 15000 }
      ],
      readBack: async () => {
        expect(await fitsWidth(phone)).eq(true)
      }
    },
    phone.m
  )
  await proof(ctx, phone, 'players-screen-390.png')
  await tap(phone, '^Add players$')
  await at(phone, '/players/add')
  await saveIs(phone, false)
  await search(phone, 'Search players', 'willie')
  await addedIs(phone, 'Willie Mays', true)
  await addedIs(phone, 'Willie McCovey', true)
  await ctx.checkpoint(
    'phone-search-rows',
    {
      expect: [
        { text: '^Cancel$' },
        { text: '^Save$' },
        { text: '.*Willie Randolph.*', absent: true }
      ],
      readBack: async () => {
        expect(await fitsWidth(phone)).eq(true)
        await oneLineRows(phone)
        const inside = await phone.web.evaluate((selector: string) => {
          const node = document.querySelector(selector)
          if (node === null) return false
          const box = node.getBoundingClientRect()
          return box.width > 0 && box.right <= innerWidth
        }, removeOf('Willie Mays'))
        expect(inside, 'the switch is inside the phone-width page').eq(true)
        await createBeside(phone)
      }
    },
    phone.m
  )
  await proof(ctx, phone, 'add-players-rows-390.png')
  await tap(phone, '^Cancel$')
  await at(phone, '/players')
  expect(await playerNumbers(ctx, id)).deep.eq({
    [ids.mays]: 1,
    [ids.mccovey]: 2
  })
}

/** The row the arrow keys picked, by its label, or null. */
async function pickedRow(web: WebSession): Promise<string | null> {
  // Run in the page: no `?.` or `??`.
  return await web.web.evaluate(() => {
    const picked = document.querySelector(
      '[data-scene-role="top"] [data-testid="search-result-row"] [role="button"][aria-selected="true"]'
    )
    return picked === null ? null : picked.getAttribute('aria-label')
  })
}

/** The Add players field's text. */
async function fieldText(web: WebSession): Promise<string> {
  return await web.web.evaluate(() => {
    const input = document.querySelector<HTMLInputElement>(
      '[data-scene-role="top"] input[aria-label="Search players"]'
    )
    return input === null ? '' : input.value
  })
}

/**
 * Adds two players from the keyboard alone: a name, Arrow Down and Enter;
 * then a second name typed at once, Arrow Down twice and Enter. Writes
 * `add-players-keyboard.log`.
 */
async function keyboardFastEntry(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('umpire-league')
  const { path, id, ids } = await seedPeople(ctx, world)
  const ada = await signedIn(ctx, world, 'ada', WIDE, {
    clock: false,
    path: path + '/players/add'
  })
  const log: string[] = []
  const field = async (wanted: string): Promise<void> => {
    await until(
      ada,
      (text: string) => {
        const input = document.querySelector<HTMLInputElement>(
          '[data-scene-role="top"] input[aria-label="Search players"]'
        )
        return input !== null && input.value === text
      },
      wanted
    )
  }
  const press = async (key: 'ArrowDown' | 'Enter'): Promise<void> => {
    log.push(`$ key ${key}`)
    await ada.m.pressKey({ key: key === 'Enter' ? 'enter' : 'down' })
  }
  const type = async (text: string): Promise<void> => {
    log.push(`$ key type ${JSON.stringify(text)}`)
    // No field named: the text goes where the focus stayed.
    await ada.m.inputText({ text })
    await field(text)
  }
  await at(ada, '/players/add')
  await addedIs(ada, 'Billy Lee', true)
  await saveIs(ada, false)

  // The first name: the field takes focus once, then only keys.
  await search(ada, 'Search players', 'willie')
  log.push('$ key type "willie" (the field focused once)')
  await onTop(ada, 'Willie Mays')
  await onTop(ada, 'Willie McCovey')
  await press('ArrowDown')
  await until(
    ada,
    () =>
      document.querySelector(
        '[data-scene-role="top"] [data-testid="search-result-row"] [role="button"][aria-selected="true"]'
      ) !== null
  )
  await still(ada)
  const first = await pickedRow(ada)
  log.push(`picked: ${first}`)
  expect(first, 'Arrow Down picks a result').not.eq(null)
  const firstName = first!.split(',')[0]
  await press('Enter')
  await field('')
  await addedIs(ada, firstName, true)
  log.push(
    `added: ${firstName}; field: ${JSON.stringify(await fieldText(ada))}`
  )

  // The second name at once, with no click: the field kept its focus.
  await type('willie')
  await onTop(ada, 'Willie McCovey')
  await press('ArrowDown')
  await press('ArrowDown')
  await still(ada)
  const second = await pickedRow(ada)
  log.push(`picked: ${second}`)
  expect(second, 'Arrow Down twice picks the second result').not.eq(null)
  const secondName = second!.split(',')[0]
  expect(secondName, 'a second person').not.eq(firstName)
  await press('Enter')
  await field('')
  await addedIs(ada, secondName, true)
  log.push(
    `added: ${secondName}; field: ${JSON.stringify(await fieldText(ada))}`
  )

  await ctx.checkpoint(
    'keyboard-added',
    {
      readBack: async () => {
        const rows = await oneLineRows(ada)
        const names = rows.map(row => row.label.split(',')[0]).sort()
        log.push(`staged: ${names.join(', ')}`)
        expect(names).deep.eq(
          ['Billy Lee', 'Ernie Banks', 'Willie Mays', 'Willie McCovey'].sort()
        )
        expect(
          rows.every(row => row.remove),
          'a switch, on, beside every added row'
        ).eq(true)
        expect(
          [firstName, secondName].sort(),
          'both Willies, one by each Enter'
        ).deep.eq(['Willie Mays', 'Willie McCovey'])
        await saveIs(ada, true)
      }
    },
    ada.m
  )
  await proof(ctx, ada, 'add-players-keyboard-1440.png')
  writeFileSync(ctx.artifact('add-players-keyboard.log'), log.join('\n') + '\n')
  await ada.m.tapOn({ text: '^Save$', timeout: 15000 })
  await at(ada, '/assessments/' + id + '/players')
  await ctx.checkpoint(
    'keyboard-saved',
    {
      expect: [{ text: '^Willie McCovey( #\\d+)?$', timeout: 15000 }],
      readBack: async () => {
        expect(await playerNumbers(ctx, id)).deep.eq({
          [ids.billy]: 10,
          [ids.banks]: null,
          [ids.mays]: null,
          [ids.mccovey]: null
        })
      }
    },
    ada.m
  )
}

export default defineHarness({
  id: 'league/assessments/people',
  title:
    "An administrator numbers, edits and stages an assessment's players and assessors from their own screens, finding only the league's people, and adds players from the keyboard alone",
  kind: 'e2e',
  covers: [
    'src/app/assessments/LeagueAssessmentsScreen.tsx',
    'src/app/assessments/PoolSearch.tsx',
    'src/app/assessments/PlayerRegistrationDialog.tsx',
    'src/app/components/SearchResultRow.tsx',
    'src/server/assessments/access.ts',
    'src/server/assessments/people.ts',
    'src/server/assessments/service.ts',
    'src/server/search/gather.ts'
  ],
  stack: 'isolated',
  fixtures: ['umpire-league'],
  exclusive: false,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 8,
  guards: [],
  faults: ['api-500', 'not-saved', 'wrong-data'],
  manual: false,
  scenarios: {
    'screens-and-search': screensAndSearch,
    'keyboard-fast-entry': keyboardFastEntry
  }
})

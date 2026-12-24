import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import {
  holdRequests,
  motionRoster
} from '../../../rigs/league/assessmentMotion'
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
  peopleDrawn,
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
import {
  bothModes,
  dialogClosing,
  eased,
  type MotionRun
} from '../../../rigs/league/draftMotion'
import { stackSql } from '../../../rigs/umpires/seed'
import { NARROW, openPath, signedIn, WIDE } from '../../../rigs/umpires/session'
import {
  api,
  contains,
  element,
  fill,
  fitsWidth,
  until
} from '../../../rigs/umpires/web'

/** A busy `Button`'s parts, which swap in one frame: tracked in #686. */
const BUSY = ['settings-pill-button', '[progressbar]']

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
  await peopleDrawn(ada)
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
        { text: '^Willie Randolph.*' },
        { text: '.*Willie Keeler.*', absent: true }
      ],
      readBack: async () => {
        // Each is the Search screen's person row, with no kind pill and one
        // switch, off before it is added.
        const rows = await oneLineRows(ada)
        const labels = rows.map(row => row.label)
        expect(
          rows.every(row => !row.remove && row.addSwitch),
          'a switch, off, on every row not added'
        ).eq(true)
        expect(labels.some(label => label.startsWith('Willie Mays'))).eq(true)
        expect(labels.some(label => label.startsWith('Willie McCovey'))).eq(
          true
        )
        // Of a visiting team, in the league's divisions; and of none there.
        expect(labels.some(label => label.startsWith('Willie Randolph'))).eq(
          true
        )
        expect(labels.some(label => label.includes('Keeler'))).eq(false)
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
  await peopleDrawn(ada)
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
      // The league's Willies play but cannot sign in; Randolph and Keeler
      // play for another league's teams.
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
  await peopleDrawn(phone)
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
        { text: '.*Willie Keeler.*', absent: true }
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

/**
 * The Players and Assessors lists: the rows' pictures and lines cross-fade
 * in when they are read, tryout numbers cross-fade in with the numbering
 * row's message, a removed person's row collapses, and the last assessor's
 * card with it, as "No assessors yet." grows in. A read of the assessment
 * that fails grows the page's error, which Refresh collapses.
 */
async function listMotion(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('umpire-league')
  const spec = 'e2e/tests/league/assessments/people.e2e.ts'
  await bothModes(
    ctx,
    spec,
    'list-motion',
    'people-lists',
    async (reduced, log, file) => {
      const roster = await motionRoster(
        ctx,
        world,
        reduced ? 'Quiet people' : 'Moving people',
        6,
        false
      )
      const sql = stackSql(ctx)
      // Two players without a number, for the numbering row.
      await sql(
        'update assessment_players set number=null where assessment_id=$1 and number>4',
        [roster.id]
      )
      const web = await signedIn(ctx, world, 'ada', NARROW, {
        clock: false,
        path: roster.path,
        reducedMotion: reduced
      })
      const run: MotionRun = { ctx, web, reduced, log, file, sweep: null }
      const card = '[data-testid="assessment-people"]'
      const none = '[data-testid="assessment-people-none"]'
      const error = '[data-testid="assessment-error"]'
      const gone = async (text: string): Promise<void> => {
        await until(
          web,
          (wanted: string) => !document.body.innerText.includes(wanted),
          text
        )
      }
      const settle = async (): Promise<void> => {
        await new Promise(resolve => setTimeout(resolve, 700))
      }

      // The pictures and lines, held back until the names are drawn.
      const people = await holdRequests(web, '*/people?*')
      try {
        await web.m.tapOn({ text: '^Players · 6$', timeout: 20000 })
        await contains(web, 'Number unnumbered players')
        await people.caught()
        // Slow to come: the names are drawn alone after a second.
        await contains(web, roster.players[0].name.split(' ')[0])
        await settle()
        await eased(
          run,
          'the players’ pictures and lines come',
          async () => {
            await people.release()
            await settle()
          },
          { pushedBy: [card] }
        )
      } finally {
        await people.stop()
      }
      await eased(
        run,
        'the players are numbered',
        async () => {
          await web.m.tapOn({ text: '^Number unnumbered players.*' })
          await contains(web, 'Numbered 2 players')
        },
        { pushedBy: [card] }
      )
      const [first] = roster.players
      await web.m.tapOn({ text: `^${first.name.split(' ')[0]} .*#1$` })
      await web.m.tapOn({ text: '^Remove player$', timeout: 15000 })
      await web.m.assertVisible({ text: '^Remove$', timeout: 15000 })
      await settle()
      await eased(
        run,
        'a removed player’s row collapses',
        async () => {
          await web.m.tapOn({ text: '^Remove$' })
          await until(
            web,
            (name: string) => {
              const rows = document.querySelector<HTMLElement>(
                '[data-testid="assessment-people-rows"]'
              )
              return rows !== null && !rows.innerText.includes(name)
            },
            first.name.split(' ')[0]
          )
        },
        { ignore: dialogClosing('Remove'), pushedBy: [card] }
      )

      // The assessors, down to none.
      await openPath(ctx, web, roster.path + '/assessors')
      await contains(web, 'Uma Lee')
      await settle()
      for (const [at, name] of ['Uma Lee', 'Ada'].entries()) {
        await web.m.tapOn({ text: `^${name}.*`, timeout: 15000 })
        await web.m.assertVisible({ text: '^Remove$', timeout: 15000 })
        await settle()
        await eased(
          run,
          at === 0
            ? 'a removed assessor’s row collapses'
            : 'the last assessor’s card collapses for the line',
          async () => {
            await web.m.tapOn({ text: '^Remove$' })
            if (at === 0) await gone('Uma Lee')
            else {
              await element(web, none)
              await element(web, card, true)
            }
          },
          { ignore: dialogClosing('Remove'), pushedBy: [card, none] }
        )
      }

      // The page's error line: a numbering that fails.
      await openPath(ctx, web, roster.path + '/players')
      await contains(web, 'Number unnumbered players')
      await settle()
      const writes = await holdRequests(web, '*' + roster.id + '*', 'POST')
      try {
        await web.m.tapOn({ text: '^Number unnumbered players.*' })
        await writes.caught()
        await eased(
          run,
          'the page’s error grows in',
          async () => {
            await writes.fail('The players were not numbered.')
            await element(web, error)
          },
          { pushedBy: [error] }
        )
      } finally {
        await writes.stop()
      }
      await eased(
        run,
        'Refresh collapses it',
        async () => {
          await web.m.tapOn({ text: '^Refresh$' })
          await element(web, error, true)
        },
        // As the draft's: `Expanding`'s height ease under Reduce Motion can
        // clip Refresh out in one slow frame (tracked in #686).
        { pushedBy: [error], ignore: reduced ? ['Refresh'] : [] }
      )
      await web.close()
    }
  )
}

/**
 * A failed save's error grows in its dialog, which moves with it, and the
 * next press collapses it: the pool's removal of a rated player, the player
 * dialog and an assessor's removal. The player dialog's pages (its form, the
 * calendar and another administrator's change) cross-fade as its height
 * eases, and a cleared birth date takes its Clear row along.
 */
async function dialogErrors(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('umpire-league')
  await bothModes(
    ctx,
    'e2e/tests/league/assessments/people.e2e.ts',
    'dialog-errors',
    'assessment-dialog-errors',
    async (reduced, log, file) => {
      const roster = await motionRoster(
        ctx,
        world,
        reduced ? 'Quiet dialogs' : 'Moving dialogs',
        6
      )
      const web = await signedIn(ctx, world, 'ada', NARROW, {
        clock: false,
        path: roster.path + '/players/add',
        reducedMotion: reduced
      })
      const run: MotionRun = { ctx, web, reduced, log, file, sweep: null }
      const error = '[data-testid="assessment-dialog-error"]'
      // The page behind the dialog shows the same error over its list.
      const lines = [
        error,
        '[data-testid="assessment-error"]',
        '[data-testid="pool-search-error"]'
      ]
      const settle = async (): Promise<void> => {
        await new Promise(resolve => setTimeout(resolve, 700))
      }
      /** Presses `label` twice, its first save failing, checking both. */
      const failing = async (
        what: string,
        writes: string,
        label: string,
        page: string[] = []
      ): Promise<void> => {
        // A pressed button swaps its label for its spinner in one frame:
        // older than this branch, tracked in #686.
        const ignore = [...BUSY, label, ...page]
        const held = await holdRequests(web, writes)
        try {
          await web.m.tapOn({ text: `^${label}$`, timeout: 15000 })
          await held.caught()
          await settle()
          await eased(
            run,
            what + ' fails, its error growing in',
            async () => {
              await held.fail('The change was not saved.')
              await element(web, error)
            },
            { ignore, pushedBy: lines }
          )
          await eased(
            run,
            what + ' again collapses it',
            async () => {
              await web.m.tapOn({ text: `^${label}$`, timeout: 15000 })
              await held.caught()
              await element(web, error, true)
            },
            {
              ignore: [...ignore, ...(reduced ? ['Refresh'] : [])],
              pushedBy: lines
            }
          )
          await held.release()
        } finally {
          await held.stop()
        }
      }
      const [rated, other] = roster.players.map(p => p.name.split(' ')[0])

      // The pool: a rated player's removal asks first.
      const off = `[data-scene-role="top"] [aria-label^="Remove ${rated}"]`
      await element(web, off)
      await still(web)
      await web.m.tapOn({ css: off, timeout: 15000 })
      await saveIs(web, true)
      await still(web)
      await web.m.tapOn({ text: '^Save$', timeout: 15000 })
      await web.m.assertVisible({ text: '^Remove$', timeout: 15000 })
      await settle()
      // The header's Save is busy with the same write.
      await failing('the pool’s removal', `*${roster.id}/players/*`, 'Remove', [
        'Save'
      ])
      // The save done, the page goes back to the players: leaving it before
      // then would ask about unsaved changes.
      await at(web, roster.path + '/players')

      // The player dialog.
      await openPath(ctx, web, roster.path + '/players')
      await contains(web, 'Number unnumbered players')
      await peopleDrawn(web)
      await web.m.tapOn({ text: `^${other} .*#2$`, timeout: 20000 })
      await web.m.assertVisible({ id: 'registration-save', timeout: 15000 })
      await settle()
      // Its pages: the form, its calendar and the calendar's months, each
      // for the last, the dialog easing to the new one's height.
      const page = (name: string): string =>
        `[data-testid^="registration-page-${name}"]`
      const pages = async (
        what: string,
        tap: string,
        from: string,
        to: string,
        ignore: string[] = []
      ): Promise<void> => {
        await eased(
          run,
          what,
          async () => {
            await web.m.tapOn({ css: tap, timeout: 15000 })
            await element(web, to)
            await element(web, from, true)
          },
          { ignore }
        )
        await settle()
      }
      const born = '[data-testid="registration-birth-date"]'
      const month = '[aria-label^="Choose month:"]'
      await pages('the calendar opens', born, page('form'), page('calendar'))
      await pages(
        'the calendar is left',
        '[aria-label="Cancel date picker"]',
        page('calendar'),
        page('form')
      )
      await pages(
        'the calendar opens again',
        born,
        page('form'),
        page('calendar')
      )
      const august = '[aria-label="August"]'
      const day = '[aria-label$="-08-16"]'
      // The months are shorter than the days: under Reduce Motion the page's
      // short height ease moves the rest of the centred dialog.
      const pushedBy = [page('calendar')]
      await eased(
        run,
        'the months open',
        async () => {
          await web.m.tapOn({ css: month })
          await element(web, august)
          await element(web, '[aria-label^="Choose 2"]', true)
        },
        { pushedBy }
      )
      await settle()
      await eased(
        run,
        'a month is chosen',
        async () => {
          await web.m.tapOn({ css: august })
          await element(web, day)
          await element(web, august, true)
        },
        { pushedBy }
      )
      await settle()
      await fill(web, 'Year', '2014')
      await settle()
      await web.m.tapOn({ css: day })
      const clear = '[data-testid="registration-birth-date-clear"]'
      await eased(run, 'the date is used', async () => {
        await web.m.tapOn({ text: '^Use date$' })
        await element(web, clear)
        await element(web, page('calendar'), true)
      })
      await settle()
      await eased(run, 'a cleared birth date takes its row', async () => {
        await web.m.tapOn({ css: clear })
        await element(web, clear, true)
      })
      await fill(web, 'Tryout number', '44')
      await settle()
      await failing('the player’s save', `*${roster.id}/players/*`, 'Save')
      await element(web, '[data-testid="registration-save"]', true)

      // A save over another administrator's change offers the date again,
      // and once more when they change it again.
      const third = roster.players[2]
      const registration = `/leagues/${world.ids.league}/player-registrations/${third.id}`
      const changedTo = async (birthDate: string): Promise<void> => {
        const { version } = (await api(web, 'GET', registration)).body
        const put = await api(web, 'PUT', registration, { birthDate, version })
        expect(put.status, 'the other administrator’s change').eq(200)
      }
      await openPath(ctx, web, roster.path + '/players')
      await contains(web, 'Number unnumbered players')
      await peopleDrawn(web)
      await web.m.tapOn({
        text: `^${third.name.split(' ')[0]} .*#3$`,
        timeout: 20000
      })
      await element(web, born)
      await settle()
      await web.m.tapOn({ css: born })
      await web.m.tapOn({ text: '^Use date$', timeout: 15000 })
      await element(web, page('calendar'), true)
      await settle()
      await changedTo('2014-05-05')
      await pages(
        'another administrator’s change',
        '[data-testid="registration-save"]',
        page('form'),
        page('conflict:2014-05-05'),
        // The pressed Save swaps its label for its spinner, as in `failing`,
        // and Apply my change for its own until the page has read again.
        [...BUSY, 'Save', 'Apply my change']
      )
      await changedTo('2014-05-06')
      await eased(
        run,
        'and their next one',
        async () => {
          await web.m.tapOn({ text: '^Apply my change$' })
          await element(web, page('conflict:2014-05-06'))
          await element(web, page('conflict:2014-05-05'), true)
        },
        { ignore: [...BUSY, 'Apply my change'] }
      )
      await settle()
      await web.m.tapOn({ text: '^Keep saved date$' })
      await element(web, page('conflict'), true)
      expect(
        (await api(web, 'GET', registration)).body.birthDate,
        'the saved date stays'
      ).eq('2014-05-06')

      // An assessor's removal: one of the page's own dialogs.
      await openPath(ctx, web, roster.path + '/assessors')
      await contains(web, 'Uma Lee')
      await peopleDrawn(web)
      await web.m.tapOn({ text: '^Uma Lee.*', timeout: 20000 })
      await web.m.assertVisible({ text: '^Remove$', timeout: 15000 })
      await settle()
      await failing(
        'the assessor’s removal',
        `*${roster.id}/assessors/*`,
        'Remove'
      )
      await web.close()
    }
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
    'keyboard-fast-entry': keyboardFastEntry,
    'list-motion': listMotion,
    'dialog-errors': dialogErrors
  }
})

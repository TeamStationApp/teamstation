import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import type { FixtureManifest } from '../../../core/fixtures'
import { keyboardShowing } from '../../../core/keyboard'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { appLink, openInApp } from '../../../rigs/app/pointAtStack'
import { personApi } from '../../../rigs/app-shell/personApi'
import {
  addedNotice,
  centre,
  findById,
  flatten,
  missingPeople,
  noticeIn,
  resultRows,
  rowInside,
  rowToSwipe,
  secondLinePoint,
  swipeUpFromRow,
  textFields,
  type ViewNode
} from '../../../rigs/people/addPeopleLogic'

/**
 * Add People's account search on a phone, as Demo Hawks' administrator
 * (`add-people`'s `leagueAdmin`) meets it with the keyboard up: the results
 * sit between the field and the keyboard, scroll to their fifth row and
 * take a tap there; selections, removal, the empty answer and Close behave
 * as on the web, and the accounts chosen are added, read back through the
 * API as him. A tap on the second line of a result, the person's guardians,
 * family and teams, chooses them as a tap on their name does. The app comes
 * from the runner pointed at the stack; the scenario signs in over whoever it
 * holds and opens the team's Add People by the develop build's own link.
 *
 * This file and what it imports call no step a cloud phone refuses, so
 * that it may run on one.
 */

interface Phone {
  m: any
  ios: boolean
  appId: string
}

const RESULTS = 'account-search-results'

async function pause(ms: number): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, ms))
}

async function openPhone(ctx: HarnessContext): Promise<Phone> {
  const ios = ctx.surface === 'ios-app'
  const appId = ctx.app(ios ? 'teamstation-ios' : 'teamstation-android')
  const m = await ctx.attach('phone', {
    platform: ios ? 'ios' : 'android',
    appId
  })
  await m.launchApp({ appId })
  return { m, ios, appId }
}

/**
 * Focuses the field labelled `label`: by its label on iOS, and on Android,
 * whose tree names no field, by its place among the screen's text fields.
 */
async function focus(
  phone: Phone,
  label: string,
  index: number
): Promise<void> {
  if (phone.ios) {
    await phone.m.tapOn({ id: label })
    return
  }
  const field = textFields(flatten((await phone.m.hierarchy()) as ViewNode))[
    index
  ]?.bounds
  if (field == null) throw new Error(`${label} is not on screen`)
  const point = centre(field)
  await phone.m.tapOn({ point: `${point.x},${point.y}` })
  await pause(400)
}

/** Types `text` where the focus is; one key at a time on iOS, which drops keys otherwise. */
async function type(phone: Phone, text: string): Promise<void> {
  if (!phone.ios) {
    await phone.m.inputText({ text })
    return
  }
  for (const character of text) {
    await phone.m.inputText({ text: character })
    await pause(80)
  }
}

/** Types `text` into the account search, the screen's first field. */
async function search(phone: Phone, text: string): Promise<void> {
  await focus(phone, 'Search users', 0)
  await type(phone, text)
}

/** The results panel, or undefined once it has left the tree. */
async function results(phone: Phone): Promise<ViewNode | undefined> {
  return findById((await phone.m.hierarchy()) as ViewNode, RESULTS)
}

/** Whether the results have left the tree, read afresh until they have. */
async function resultsGone(phone: Phone): Promise<boolean> {
  // The Android driver can keep a removed portal node in one read.
  const until = Date.now() + 15000
  let left = await results(phone)
  while (left != null && Date.now() < until) {
    await pause(250)
    left = await results(phone)
  }
  return left == null
}

/** Signs in as Demo Hawks' administrator and opens the team's Add People. */
async function openAddPeople(
  ctx: HarnessContext,
  world: FixtureManifest
): Promise<Phone> {
  const phone = await openPhone(ctx)
  await ctx.signIn('leagueAdmin', phone.m)
  await openInApp(
    phone.m,
    phone.appId,
    appLink(`groups/team/${world.ids.teamA}/settings/people`)
  )
  await phone.m.assertVisible({ text: 'Add People', timeout: 30000 })
  return phone
}

/** Adds the two people chosen, `member0` and `member1`, and reads them back. */
async function addBoth(
  ctx: HarnessContext,
  world: FixtureManifest,
  { m }: Phone
): Promise<void> {
  await m.scrollUntilVisible({
    element: { id: 'add-people-submit' },
    centerElement: true,
    timeout: 15000
  })
  await m.tapOn({ id: 'add-people-submit' })
  // The notice leaves by itself after five seconds, and an assertion that
  // starts once the tap has settled can miss all of it on an iPhone. So the
  // tree is read as soon as the tap has answered, and again until the notice
  // shows; the checkpoint, whose own reads can outlast the notice, does not
  // look for it.
  const noticeBy = Date.now() + 20000
  let noticed = false
  while (!noticed && Date.now() < noticeBy) {
    noticed = noticeIn((await m.hierarchy()) as ViewNode, 2, 0)
    if (!noticed) await pause(250)
  }
  expect(noticed, `the notice "${addedNotice(2, 0)}" after Add`).equals(true)
  await ctx.checkpoint('accounts-added', {
    expect: [{ id: 'add-people-submit', absent: true }],
    readBack: async () => {
      const api = await personApi(
        ctx.stack.origin.replace(/\/+$/, ''),
        world.accounts.leagueAdmin
      )
      const answer = await api.get(
        `/manage/team/${encodeURIComponent(world.ids.teamA)}`
      )
      expect(answer.status).equals(200)
      expect(
        missingPeople(JSON.parse(answer.text), [
          world.accounts.member0.userId,
          world.accounts.member1.userId
        ]),
        'added to Demo Hawks'
      ).deep.equals([])
    }
  })
}

/**
 * With the keyboard up, a tap on the second line of `member1`, Cal Ripken's
 * guardian, chooses them; so does one on the name of `member0`.
 */
async function secondLineTap(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('add-people')
  const phone = await openAddPeople(ctx, world)
  const { m } = phone
  const name = (n: number): string => world.ids[`member${n}Name`]
  expect(world.ids.member1Line, 'the line to touch').equals(
    'Guardian of Cal Ripken · Demo Owls'
  )
  await search(phone, `${world.ids.memberSearch}1`)
  await m.assertVisible({ text: `Select ${name(1)}`, timeout: 15000 })
  // The panel eases in: the row is read once it stands still.
  await pause(1500)
  const row = resultRows(await results(phone))[0]?.bounds
  if (row == null) throw new Error('No result row on screen')
  expect(await keyboardShowing(m), 'the keyboard is up').equals(true)
  writeFileSync(ctx.artifact('second-line-before.png'), await m.screenshot())
  const point = secondLinePoint(row)
  await m.tapOn({ point: `${point.x},${point.y}` })
  await m.assertVisible({ text: `Remove ${name(1)}`, timeout: 10000 })
  expect(await resultsGone(phone), 'the results leave').equals(true)
  await pause(1000)
  writeFileSync(ctx.artifact('second-line-after.png'), await m.screenshot())

  // A tap on a name does the same.
  await search(phone, `${world.ids.memberSearch}0`)
  await m.tapOn({ text: `Select ${name(0)}`, timeout: 15000 })
  await m.hideKeyboard()
  await m.waitForAnimationToEnd()
  await ctx.checkpoint('selections', {
    expect: [
      { text: `Remove ${name(0)}` },
      { text: `Remove ${name(1)}` },
      { id: RESULTS, absent: true }
    ]
  })
  await addBoth(ctx, world, phone)
}

export default defineHarness({
  id: 'people/add-people/sheet-device',
  title:
    'Add People’s account results stay above the keyboard on a phone, scroll to their fifth row, take a tap on either of a person’s lines, and add the accounts chosen',
  kind: 'e2e',
  covers: [
    'src/app/screens/AddPeopleScreen.tsx',
    'src/app/screens/PeopleAccountSearch.tsx',
    'src/app/chat/ChatOverlayHost.tsx',
    'src/app/scoring/UndoTicker.tsx',
    'src/server/users/peopleCandidates.ts'
  ],
  stack: 'isolated',
  fixtures: ['add-people'],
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
  minutes: 6,
  guards: [],
  faults: ['api-500', 'api-hang', 'not-saved', 'wrong-data', 'app-crash'],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'select-above-keyboard': async ctx => {
      const world = await ctx.fixture('add-people')
      const prefix = world.ids.memberSearch
      const name = (n: number): string => world.ids[`member${n}Name`]
      const phone = await openAddPeople(ctx, world)
      const { m } = phone

      // Five results between the field and the keyboard; the fifth is
      // reached by scrolling the panel itself.
      await search(phone, prefix)
      await m.assertVisible({ text: `Select ${name(0)}`, timeout: 15000 })
      // Short, slow swipes from a row near the field with a run above it
      // (`rowToSwipe`), until the fifth row is inside the panel. The legacy swiped
      // from the panel's foot; on a cloud Pixel the panel was gone after
      // that swipe, and again after one from the second row whose panel
      // stood clear of the keyboard. A cloud phone's driver lets go while
      // moving and its waitForAnimationToEnd waits for nothing, so each pass
      // waits out the scroll itself and reads twice, since the Android
      // driver can keep a removed portal node in one read. Each pass notes
      // the panel's and the search field's boxes: a field that moved means
      // the page scrolled, and took the panel along. Once the scroll has
      // settled, the panel closes only if the field is out of sight or has
      // lost the focus.
      const seen: string[] = []
      // Milliseconds since the search showed its first row, so the notes
      // say when the panel was last read open.
      const began = Date.now()
      const at = (): string => `t+${Date.now() - began}`
      const fieldBox = async (): Promise<string> =>
        JSON.stringify(
          textFields(flatten((await phone.m.hierarchy()) as ViewNode))[0]
            ?.bounds
        )
      const settledPanel = async (): Promise<ViewNode | undefined> => {
        await pause(1500)
        await results(phone)
        return await results(phone)
      }
      let panel = await results(phone)
      for (
        let pass = 0;
        pass < 4 && !rowInside(panel, `Select ${name(4)}`);
        pass++
      ) {
        const rows = resultRows(panel)
        const row = rowToSwipe(panel)
        if (panel?.bounds == null || row == null) break
        const swipe = swipeUpFromRow(row, panel.bounds)
        seen.push(
          `${at()} pass ${pass}: panel ${JSON.stringify(panel.bounds)}, ${rows.length} rows at ${rows.map(each => each.bounds!.y).join(' ')}, field ${await fieldBox()}, swipe ${JSON.stringify(swipe)}`
        )
        await m.swipe({ ...swipe, duration: 1500 })
        await m.waitForAnimationToEnd()
        panel = await settledPanel()
        seen.push(
          `${at()}   then: panel ${JSON.stringify(panel?.bounds)}, ${resultRows(panel).length} rows, field ${await fieldBox()}`
        )
      }
      seen.push(`${at()} after: panel ${JSON.stringify(panel?.bounds)}`)
      const notes = (): void => {
        writeFileSync(
          ctx.artifact('results-swipes.txt'),
          seen.join('\n') + '\n'
        )
      }
      notes()
      expect(panel, 'the results panel is still open').not.equals(undefined)
      // The panel has been seen to close by itself a few seconds after its
      // own scroll, with no touch, the field unmoved and the query kept (an
      // app-bug candidate, see the lane's P5 report). When it does, the
      // notes say when it was last read open and when it was found gone.
      try {
        await m.assertVisible({ text: `Select ${name(4)}`, timeout: 15000 })
        seen.push(`${at()} fifth row visible`)
        await ctx.checkpoint('fifth-result-above-keyboard', {
          expect: [{ text: `Select ${name(4)}` }, { id: RESULTS }]
        })
      } catch (error) {
        const gone = await results(phone)
        seen.push(
          `${at()} failed: panel ${JSON.stringify(gone?.bounds)}, field ${await fieldBox()}`
        )
        notes()
        throw error
      }
      await m.tapOn({ text: `Select ${name(4)}`, timeout: 15000 })
      await m.hideKeyboard()
      await m.tapOn({ text: `Remove ${name(4)}`, timeout: 15000 })

      for (const n of [0, 1]) {
        await search(phone, `${prefix}${n}`)
        await m.tapOn({ text: `Select ${name(n)}`, timeout: 15000 })
      }
      await search(phone, 'Nobody')
      await m.assertVisible({ text: 'No accounts match', timeout: 15000 })
      await m.tapOn({ text: 'Close account results' })
      expect(
        await resultsGone(phone),
        'dismissed results leave the tree'
      ).equals(true)
      await m.tapOn({ text: 'Clear Search users' })
      await m.hideKeyboard()
      await m.tapOn({ text: `Remove ${name(0)}` })
      await search(phone, `${prefix}0`)
      await m.tapOn({ text: `Select ${name(0)}`, timeout: 15000 })
      await m.hideKeyboard()
      await m.waitForAnimationToEnd()
      await ctx.checkpoint('selections', {
        expect: [
          { text: `Remove ${name(0)}` },
          { text: `Remove ${name(1)}` },
          { text: `Remove ${name(4)}`, absent: true },
          { id: RESULTS, absent: true }
        ]
      })

      await addBoth(ctx, world, phone)
    },
    'second-line-tap': secondLineTap
  }
})

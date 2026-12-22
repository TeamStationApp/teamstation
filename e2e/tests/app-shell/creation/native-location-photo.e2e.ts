import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { expect } from 'chai'

import { lstrings } from '../../../../src/app/locales/strings'
import { ROOT } from '../../../core/manifest'
import { masonCommand } from '../../../core/masonGap'
import { eventually } from '../../../core/readback'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { typeIntoField } from '../../../core/typeInto'
import { appLink, openInApp } from '../../../rigs/app/pointAtStack'
import {
  containing,
  escaped,
  FAR_FROM_STAND_IN,
  LOCATION_PROMPT,
  type PublicExpectation,
  publicLocalityProblems,
  STAND_IN_CITY
} from '../../../rigs/app-shell/creationLogic'
import {
  flatten,
  isButton,
  middleOf,
  named
} from '../../../rigs/people/restoredDeviceLogic'

/**
 * The creation module's OS-only vectors on a phone, written out from its N1
 * and N2 flows, which were private inputs before:
 *
 * - N1 (`location`): the app's location permission back to not yet asked,
 *   and the device placed in Lower Manhattan; a league is then created with
 *   a city confirmed by name from the stack's Places stand-in. Creation
 *   takes no device position since 879311d2a (the city search replaced the
 *   rough-location suggestion), so no system location prompt may appear, the
 *   league is public with the chosen city and no coordinates, and it is
 *   still there after the app is relaunched.
 * - N2 (`bell-photo`): a participation request waiting on Demo Hawks shows
 *   on the account button ("notifications waiting", its pending dot); the
 *   notification opens and Back keeps the dot while the request waits. Then
 *   a team is created with a photo from the system picker: cancelled once,
 *   then chosen from a picture `addMedia` put in the library, saved, and
 *   public with that picture after a relaunch.
 *
 * These steps (`setPermissions`, `setLocation`, `addMedia`) are why this file
 * stands apart: a cloud phone refuses them.
 */

interface Phone {
  m: any
  ios: boolean
  appId: string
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

/** Stops and starts the app, as a person reopening it would. */
async function relaunch(phone: Phone): Promise<void> {
  await phone.m.launchApp({ appId: phone.appId, stopApp: true })
}

/** What each field typed into here shows while it is empty. */
const PLACEHOLDERS: Record<string, string> = {
  City: 'Start typing a city',
  'League name': lstrings.create_league_name_placeholder,
  'Team name': 'Hawks'
}

/**
 * Types into the field `label`. Android's tree lists an empty field by its
 * placeholder and leaves out its label, so there it is found by that.
 */
async function typeIn(
  phone: Phone,
  label: string,
  text: string
): Promise<void> {
  const name = phone.ios ? label : PLACEHOLDERS[label]
  await typeIntoField(phone.m, { id: label, name }, text)
}

/** Presses the page's button, not the page title, which reads the same. */
async function pressButton(phone: Phone, label: string): Promise<void> {
  let point = ''
  await eventually(async () => {
    const button = flatten(await phone.m.hierarchy()).find(
      node => isButton(node) && named(node, label) && node.bounds != null
    )
    expect(button, `the ${label} button`).not.equals(undefined)
    point = middleOf(button!.bounds!)
  }, 15000)
  await phone.m.tapOn({ point })
}

/**
 * Picks the stand-in's city on the location page the row opened, and saves
 * it. The row reads `now`: a group made under another starts with its city.
 */
async function chooseCity(
  phone: Phone,
  now = 'Location not set'
): Promise<void> {
  await phone.m.tapOn({ text: `${now}.*`, timeout: 15000 })
  await typeIn(phone, 'City', STAND_IN_CITY.slice(0, 3).toLowerCase())
  await phone.m.tapOn({
    text: `^Choose ${STAND_IN_CITY}.*`,
    timeout: 15000
  })
  await phone.m.hideKeyboard().catch(() => undefined)
  await phone.m.tapOn({ text: '^Save$', timeout: 15000 })
}

/** Fails when the system's location prompt is on screen. */
async function noLocationPrompt(phone: Phone): Promise<void> {
  await phone.m.assertNotVisible({ text: LOCATION_PROMPT, timeout: 3000 })
}

/** The public listing of `kind` for `expected.name`, signed out. */
async function expectPublic(
  ctx: HarnessContext,
  kind: 'league' | 'team',
  expected: PublicExpectation
): Promise<void> {
  const origin = ctx.stack.origin.replace(/\/+$/, '')
  const answer = await fetch(
    `${origin}/api/v1/${kind}s?view=public&query=${encodeURIComponent(expected.name)}`
  )
  expect(answer.status, 'the public listing').equals(200)
  expect(publicLocalityProblems(await answer.json(), expected)).deep.equals([])
}

/** The library photo's tile in the system picker, taking the one tapped, and its way out. */
function picker(phone: Phone): {
  photo: string
  take: () => Promise<void>
  cancel: () => Promise<void>
} {
  return phone.ios
    ? {
        photo: '^Photo, .*',
        take: async () => undefined,
        cancel: async () => {
          await phone.m.tapOn({ text: '^Cancel$', timeout: 15000 })
        }
      }
    : {
        photo: '^Photo taken.*',
        // Newer Android pickers only check the tile and wait for Done; older
        // ones are back in the app already. What is taken is asserted next.
        take: async () => {
          await phone.m
            .tapOn({ text: '^Done$', timeout: 5000 })
            .catch(() => undefined)
        },
        cancel: async () => {
          await phone.m.back()
        }
      }
}

/** A participation request from Demo Tournament to Demo Hawks, sent by its host, waiting. */
async function pendingParticipation(
  ctx: HarnessContext,
  world: Awaited<ReturnType<HarnessContext['fixture']>>
): Promise<string> {
  const { signInTestAccount } =
    await import('../../../../src/test/passwordFixtures')
  const api = `${ctx.stack.origin.replace(/\/+$/, '')}/api/v1`
  const token = await signInTestAccount(api, world.accounts.hostAdmin)
  const answer = await fetch(`${api}/relationship-requests`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      kind: 'participation',
      sender: { kind: 'division', id: world.ids.divisionB },
      divisionId: world.ids.divisionB,
      teamId: world.ids.teamA,
      idempotencyKey: `native-pending-${world.nonce}`
    })
  })
  expect(answer.status, 'the waiting request').equals(201)
  return ((await answer.json()) as { id: string }).id
}

export default defineHarness({
  id: 'app-shell/creation/native-location-photo',
  title:
    'On a phone, creation never asks for the device’s position, and a group’s photo comes from the system picker',
  kind: 'e2e',
  covers: [
    'src/app/screens/CreateGroupScreen.tsx',
    'src/app/screens/LocationScreen.tsx',
    'src/app/components/GroupPictureChooser.tsx',
    'src/app/platform/pickAccountPhoto.native.ts',
    'src/app/platform/accountPhotoNative.ts',
    'src/app/components/AppHeader.tsx',
    'src/app/screens/NotificationsScreen.tsx'
  ],
  stack: 'isolated',
  fixtures: ['league-pair'],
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
  faults: ['api-500', 'not-saved', 'wrong-data', 'app-crash'],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    location: async ctx => {
      const world = await ctx.fixture('league-pair')
      const league = `Demo Native League ${world.nonce}`
      const phone = await openPhone(ctx)
      // N1: the app's own location permission back to not yet asked, and
      // the device somewhere a city taken from it would give away.
      await phone.m.setPermissions({
        appId: phone.appId,
        permissions: { location: 'unset' }
      })
      // A physical iPhone has no location to set: Mason refuses it there,
      // and only there is the row Blocked. Any other error fails it.
      await masonCommand(
        'set-location-ios',
        {
          commands: ['setLocation'],
          also:
            ctx.surface === 'ios-app'
              ? [/isn't supported on iOS real devices/]
              : []
        },
        async () => await phone.m.setLocation(FAR_FROM_STAND_IN)
      )
      await relaunch(phone)
      await ctx.signIn('emptyHome', phone.m)
      await phone.m.tapOn({ text: '^Create League$', timeout: 30000 })
      await typeIn(phone, 'League name', league)
      await phone.m.hideKeyboard().catch(() => undefined)
      await phone.m.tapOn({ text: '^Continue$', timeout: 15000 })
      await chooseCity(phone)
      await noLocationPrompt(phone)
      await ctx.checkpoint('city-confirmed', {
        expect: [{ text: containing(STAND_IN_CITY) }]
      })
      await phone.m.tapOn({ text: '^Continue$', timeout: 15000 })
      await phone.m.tapOn({ text: '^Use initials$', timeout: 15000 })
      await phone.m.tapOn({ text: '^Create League$', timeout: 15000 })
      await phone.m.assertVisible({ text: 'League settings', timeout: 30000 })
      await noLocationPrompt(phone)
      await ctx.checkpoint('league-created', {
        expect: [{ text: containing(league) }],
        readBack: async () => {
          await expectPublic(ctx, 'league', {
            name: league,
            city: STAND_IN_CITY,
            hasImage: false
          })
        }
      })
      // Reopened, Home still lists it, and still nothing asked for a position.
      await relaunch(phone)
      await phone.m.scrollUntilVisible({
        element: { text: containing(league) },
        timeout: 30000
      })
      await noLocationPrompt(phone)
      await ctx.checkpoint('league-after-relaunch', {
        expect: [{ text: containing(league) }]
      })
    },

    'bell-photo': async ctx => {
      const world = await ctx.fixture('league-pair')
      const team = `Demo Photo Team ${world.nonce}`
      const request = await pendingParticipation(ctx, world)
      const phone = await openPhone(ctx)
      // The newest picture in the library, so the picker's first tile.
      const file = join(ctx.runDir, 'group-photo.png')
      writeFileSync(
        file,
        readFileSync(
          join(ROOT, 'src', 'app', 'assets', 'sports', 'baseball-192.png')
        )
      )
      await phone.m.addMedia({ files: [file] })

      // N2b: the waiting request marks the account button, and survives a
      // look at it and Back.
      const account = await ctx.signIn('leagueAdmin', phone.m)
      const waiting = `^Account, ${escaped(account.displayName)}, notifications waiting$`
      await phone.m.assertVisible({ text: waiting, timeout: 30000 })
      await ctx.checkpoint('pending-dot', {
        expect: [{ text: waiting }, { id: 'notification-pending-dot' }]
      })
      await phone.m.tapOn({ text: waiting })
      await phone.m.tapOn({ text: '^Notifications$', timeout: 15000 })
      await phone.m.assertVisible({
        id: `notification-row-${request}`,
        timeout: 30000
      })
      await ctx.checkpoint('pending-request', {
        expect: [{ id: `notification-row-${request}` }]
      })
      if (phone.ios) await phone.m.tapOn({ text: '^Back$', timeout: 15000 })
      else await phone.m.back()
      await phone.m.assertVisible({ text: waiting, timeout: 30000 })
      await ctx.checkpoint('pending-dot-kept', {
        expect: [{ text: waiting }, { id: 'notification-pending-dot' }]
      })

      // N2a: a team in Demo Regular, its photo from the system picker.
      await openInApp(
        phone.m,
        phone.appId,
        appLink(
          `create/team?parentKind=division&parentId=${encodeURIComponent(world.ids.divisionA)}`
        )
      )
      await typeIn(phone, 'Team name', team)
      await phone.m.hideKeyboard().catch(() => undefined)
      await phone.m.tapOn({ text: '^Continue$', timeout: 30000 })
      await chooseCity(phone, 'Demo City, Demo Region')
      await phone.m.tapOn({ text: '^Continue$', timeout: 15000 })
      const system = picker(phone)
      await phone.m.tapOn({ text: '^Add Photo$', timeout: 15000 })
      await phone.m.assertVisible({ text: system.photo, timeout: 30000 })
      await system.cancel()
      // Cancelled, the step is as it was: nothing chosen.
      await phone.m.assertVisible({ text: '^Add Photo$', timeout: 15000 })
      await phone.m.assertNotVisible({ text: 'Your selected photo' })
      await phone.m.tapOn({ text: '^Add Photo$', timeout: 15000 })
      await phone.m.tapOn({ text: system.photo, index: 0, timeout: 30000 })
      await system.take()
      await phone.m.assertVisible({
        text: 'Your selected photo',
        timeout: 30000
      })
      await ctx.checkpoint('photo-chosen', {
        expect: [{ text: 'Your selected photo' }]
      })
      await pressButton(phone, 'Create Team')
      await phone.m.assertVisible({ text: 'Team sections', timeout: 30000 })
      await relaunch(phone)
      await phone.m.scrollUntilVisible({
        element: { text: containing(team) },
        timeout: 30000
      })
      await ctx.checkpoint('team-after-relaunch', {
        expect: [{ text: containing(team) }],
        readBack: async () => {
          await expectPublic(ctx, 'team', {
            name: team,
            city: STAND_IN_CITY,
            hasImage: true
          })
        }
      })
    }
  }
})

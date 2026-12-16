import { expect } from 'chai'

import type { FixtureManifest } from '../../core/fixtures'
import type { HarnessContext, WebSession } from '../../core/spec'
import { insert, stackSql } from '../umpires/seed'
import { NARROW, openPath, signedIn } from '../umpires/session'
import { api, fill, until } from '../umpires/web'
import { assessmentDay } from './assessmentDay'
import { seedRoom } from './draftRoom'

async function screenshot(
  ctx: HarnessContext,
  admin: WebSession,
  name: string
): Promise<void> {
  // Wait for the modal backdrop and dialog fade to finish on the rendered page.
  await admin.page.evaluate(async () => {
    await Promise.allSettled(
      document
        .getAnimations()
        .filter(
          a =>
            a.effect !== null &&
            a.effect.getComputedTiming().endTime !== Infinity
        )
        .map(async a => await a.finished)
    )
    await new Promise(resolve => setTimeout(resolve, 700))
  })
  await admin.m.takeScreenshot({ path: ctx.artifact(name) })
}

/**
 * Create a player in a separate draft so registration never changes the sort
 * fixture, then edit their league registration where an administrator edits
 * one: the player dialog of an assessment's Players screen.
 */
export async function registerPlayer(
  ctx: HarnessContext,
  world: FixtureManifest,
  admin: WebSession,
  year: number
): Promise<{ path: string; registration: string; userId: string }> {
  const { draft, path } = await seedRoom(ctx, world, 'Registration draft')
  const league = '/leagues/' + world.ids.league
  const route = league + '/drafts/' + draft
  const tap = async (id: string): Promise<void> =>
    admin.m.tapOn({ id, timeout: 15000 })
  const enterDate = async (day: string, first = false): Promise<void> => {
    await tap('registration-birth-date')
    if (first) {
      await fill(admin, 'Year', String(year - 12))
      await admin.m.tapOn({ css: '[aria-label^="Choose month:"]' })
      await admin.m.tapOn({ css: '[aria-label="August"]' })
    }
    await admin.m.tapOn({
      css: '[aria-label="Choose ' + (year - 12) + '-08-' + day + '"]'
    })
    await admin.m.tapOn({ text: '^Use date$' })
  }
  await openPath(ctx, admin, path)
  await admin.m.tapOn({ text: '^Add player manually$' })
  await admin.m.tapOn({
    css: '[data-scene-role="top"] [role="button"][aria-label="Create player"]',
    timeout: 15000
  })
  await admin.m.assertVisible({ id: 'registration-birth-date', timeout: 15000 })
  await screenshot(ctx, admin, 'league-registration-birth-date-after.png')
  await fill(admin, 'First name', 'Ozzie')
  await fill(admin, 'Last name', 'Smith')
  await enterDate('16', true)
  await tap('registration-save')
  await until(
    admin,
    () => document.querySelector('[data-testid="registration-save"]') === null
  )
  const board = await api(admin, 'GET', route)
  expect(board.status).eq(200)
  expect(board.body.players).to.have.length(1)
  const userId = String(board.body.players[0].userId)
  const registration = league + '/player-registrations/' + userId
  const read = async (): Promise<{
    birthDate: string | null
    version: number
  }> => {
    const res = await api(admin, 'GET', registration)
    expect(res.status).eq(200)
    return res.body
  }
  const initial = await read()
  expect(initial.birthDate).eq(`${year - 12}-08-16`)
  // The registration is the league's: an assessment holding the created
  // player edits it from its Players screen.
  const review = await assessmentDay(ctx, world, 'Registration check')
  await insert(stackSql(ctx), 'assessment_players', {
    assessment_id: review,
    user_id: userId,
    number: null
  })
  await openPath(
    ctx,
    admin,
    '/groups/league/' + world.ids.league + '/assessments/' + review + '/players'
  )
  const edit = async (): Promise<void> => {
    await admin.m.tapOn({ css: '[aria-label^="Ozzie "]', timeout: 15000 })
    await admin.m.assertVisible({ id: 'registration-save', timeout: 15000 })
  }
  const save = async (): Promise<void> => {
    await tap('registration-save')
    await until(
      admin,
      () => document.querySelector('[data-testid="registration-save"]') === null
    )
  }
  await edit()
  await screenshot(ctx, admin, 'league-registration-edit-after.png')
  await tap('registration-birth-date-clear')
  await admin.m.tapOn({ text: '^Cancel$' })
  expect(await read()).deep.eq(initial)
  await edit()
  await tap('registration-birth-date-clear')
  await save()
  const cleared = await read()
  expect(cleared.birthDate).eq(null)
  expect(cleared.version).gt(initial.version)
  await edit()
  await enterDate('15', true)
  await save()
  const corrected = await read()
  expect(corrected.birthDate).eq(`${year - 12}-08-15`)
  expect(corrected.version).gt(cleared.version)
  const replay = await api(admin, 'PUT', registration, {
    birthDate: corrected.birthDate,
    version: cleared.version
  })
  expect([200, 409]).to.contain(replay.status)
  const stale = await api(admin, 'PUT', registration, {
    birthDate: initial.birthDate,
    version: cleared.version
  })
  expect(stale.status).eq(409)
  expect(await read()).deep.eq(corrected)
  return { path: route, registration, userId }
}

/** The same registration form still admits a player with no supplied birth date on a phone. */
export async function registerWithoutDate(
  ctx: HarnessContext,
  world: FixtureManifest
): Promise<void> {
  const source = await assessmentDay(ctx, world, 'Registration review')
  const route = '/leagues/' + world.ids.league + '/assessments/' + source
  const admin = await signedIn(ctx, world, 'ada', NARROW, {
    clock: false,
    path: '/groups/league/' + world.ids.league + '/assessments/' + source
  })
  await admin.m.tapOn({ text: '^Players · 1$' })
  await admin.m.tapOn({ text: '^Add players$' })
  await admin.m.tapOn({
    css: '[data-scene-role="top"] [role="button"][aria-label="Create player"]',
    timeout: 15000
  })
  await admin.m.assertVisible({ id: 'registration-birth-date' })
  await screenshot(ctx, admin, 'league-registration-birth-date-phone-after.png')
  await fill(admin, 'First name', 'Tony')
  await fill(admin, 'Last name', 'Gwynn')
  await admin.m.tapOn({ id: 'registration-save' })
  await until(
    admin,
    () => document.querySelector('[data-testid="registration-save"]') === null
  )
  const assessment = await api(admin, 'GET', route)
  expect(assessment.status).eq(200)
  const added = assessment.body.players.filter(
    (p: { userId: string }) => p.userId !== world.accounts.billy.userId
  )
  expect(added).to.have.length(1)
  const response = await api(
    admin,
    'GET',
    '/leagues/' +
      world.ids.league +
      '/player-registrations/' +
      String(added[0].userId)
  )
  expect(response.status).eq(200)
  expect(response.body).deep.eq({ birthDate: null, version: 0 })
}

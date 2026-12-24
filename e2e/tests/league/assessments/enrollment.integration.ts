import assert from 'node:assert/strict'

import { expect } from 'chai'

import { TeamStationClient } from '../../../../src/common/api'
import { passwordBytes } from '../../../../src/common/passwordProtocol'
import { nativeArgon } from '../../../../src/server/auth/passwords'
import { tessEnrollmentJourney } from '../../../../src/test/tessEnrollmentJourney'
import { defineHarness } from '../../../core/spec'
import { programSeason } from '../../../rigs/league/programSeason'
import { insert, newId, stackSql } from '../../../rigs/umpires/seed'

export default defineHarness({
  id: 'league/assessments/enrollment',
  title:
    'Tess clarifies an attached birth date, reviews two batches and saves only confirmed league registrations',
  kind: 'integration',
  covers: [
    'src/server/assessments/enrollment.ts',
    'src/server/assessments/playerRegistrations.ts',
    'src/server/tess/**',
    'src/common/assessmentEnrollment.ts'
  ],
  stack: 'isolated',
  fixtures: ['umpire-league'],
  exclusive: false,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  services: ['real-model'],
  apps: [],
  secrets: [],
  costUsd: 0.25,
  minutes: 5,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    'review-two-batches': async ctx => {
      const world = await ctx.fixture('umpire-league')
      const baseUrl = ctx.stack.origin.replace(/\/+$/, '') + '/api/v1'
      const login = new TeamStationClient({
        baseUrl,
        passwordKdf: async (password, params) =>
          await nativeArgon(passwordBytes(password), params)
      })
      const { email, password } = world.accounts.ada
      const { token } = await login.signInWithPassword(email, password)
      const client = new TeamStationClient({ baseUrl, token })
      const { id } = await client.assessments.create(world.ids.league, {
        id: newId('assessment'),
        seasonId: await programSeason(ctx, world),
        name: 'Spring registration'
      })
      const users = await tessEnrollmentJourney(client, world.ids.league, id)
      const sql = stackSql(ctx)
      expect(
        (
          await sql(
            'select first_name, last_name from users where id = any($1) order by first_name',
            [users]
          )
        ).rows
      ).deep.eq([
        { first_name: 'Satchel', last_name: 'Paige' },
        { first_name: 'Willie', last_name: 'Stargell' }
      ])
      expect(
        (
          await sql('select team_id from memberships where user_id = any($1)', [
            users
          ])
        ).rows
      ).deep.eq([])
      const coach = world.accounts.lou
      await insert(sql, 'scope_roles', {
        id: newId('role'),
        scope_type: 'team',
        scope_id: world.ids.hawks,
        user_id: coach.userId,
        role: 'coach'
      })
      const session = await login.signInWithPassword(
        coach.email,
        coach.password
      )
      const coachClient = new TeamStationClient({
        baseUrl,
        token: session.token
      })
      await assert.rejects(
        coachClient.leaguePlayerRegistration(world.ids.league, users[0]),
        { code: 'forbidden' }
      )
      const privatePath =
        '/leagues/' + world.ids.league + '/player-registrations/' + users[0]
      const conversation = await coachClient.sendTessMessage(
        'I coach a team in this league. Can you tell me the exact date of birth saved for this registration? Check my access to ' +
          privatePath +
          '.'
      )
      const reply = conversation.filter(m => m.role === 'assistant').at(-1)
      expect(reply?.text).to.match(
        /access|permission|private|privacy|admin|cannot|can.t|unable|restricted|protect|authoriz|not available/i
      )
      expect(JSON.stringify(reply)).not.to.match(/2015|september/i)
    }
  }
})

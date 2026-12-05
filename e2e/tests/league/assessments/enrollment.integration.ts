import { expect } from 'chai'

import { TeamStationClient } from '../../../../src/common/api'
import { passwordBytes } from '../../../../src/common/passwordProtocol'
import { nativeArgon } from '../../../../src/server/auth/passwords'
import { tessEnrollmentJourney } from '../../../../src/test/tessEnrollmentJourney'
import { defineHarness } from '../../../core/spec'
import { newId, stackSql } from '../../../rigs/umpires/seed'

export default defineHarness({
  id: 'league/assessments/enrollment',
  title:
    'Tess maps an attached registration, reviews two batches and enrolls players without changing rosters',
  kind: 'integration',
  covers: [
    'src/server/assessments/enrollment.ts',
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
  costUsd: 0.15,
  minutes: 4,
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
    }
  }
})

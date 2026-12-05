import { mock } from 'node:test'

import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'

import { withQueryReplies } from '../../../test/queryReplies'
import * as dms from '../../chat/dms'
import * as reconciler from '../../chat/reconciler'
import * as teams from '../../teams/createTeam'
import * as accounts from './accounts'
import { runMessaging } from './messaging'

describe('the group chat messaging world', () => {
  afterEach(() => {
    mock.restoreAll()
  })
  it('puts three distinct adults on one team and keeps the original observer-sender DM', async () => {
    mock.method(
      accounts,
      'createAccount',
      async (
        _ctx: unknown,
        _world: string,
        role: string,
        person: accounts.Person
      ) => ({
        userId: 'usr_' + role,
        role,
        displayName: person.first + ' ' + person.last,
        email: role + '@example.test',
        password: ''
      })
    )
    mock.method(
      teams,
      'createTeam',
      async (_db: unknown, _body: unknown, actor: { userId: string }) => {
        expect(actor.userId).to.equal('usr_sender')
        return { id: 'tem_practice' }
      }
    )
    const roster = mock.method(
      reconciler,
      'reconcileScope',
      async () => undefined
    )
    mock.method(
      dms,
      'createDm',
      async (_db: unknown, creator: string, recipients: string[]) => {
        expect(creator).to.equal('usr_sender')
        expect(recipients).to.deep.equal(['usr_observer'])
        expect(roster.mock.calls[0].arguments.slice(1)).to.deep.equal([
          'teamMembers',
          'tem_practice'
        ])
        return { conversationId: 'con_practice' }
      }
    )
    const adults = new Set<unknown>()
    await withQueryReplies(
      ({ sql, parameters }) => {
        if (sql.startsWith('update "users"')) adults.add(parameters.at(-1))
        else {
          expect(sql).to.include('insert into "memberships"')
          expect(parameters)
            .to.include('usr_observer')
            .and.to.include('usr_teammate')
        }
        return []
      },
      async db => {
        const world = await runMessaging({
          db,
          nonce: 'practice',
          mailbox: 'coach@example.test'
        })
        expect([...adults]).to.have.members([
          'usr_observer',
          'usr_sender',
          'usr_teammate'
        ])
        expect(Object.keys(world.accounts)).to.have.members([
          'observer',
          'sender',
          'teammate'
        ])
        expect(world.ids).to.deep.equal({
          team: 'tem_practice',
          conversation: 'con_practice'
        })
      }
    )
  })
})

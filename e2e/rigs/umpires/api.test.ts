import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  addType,
  divisionPriority,
  leaderboard,
  noteTypes,
  requirements,
  saveNote,
  schedule,
  scheduledGame,
  types
} from './api'
import { fakeWeb } from './web.test'

/** A page whose API answers each path from `answers`, and records each call. */
function apiPage(answers: Record<string, unknown>): {
  web: ReturnType<typeof fakeWeb>
  sent: Array<[string, string, unknown]>
} {
  const web = fakeWeb('')
  const sent: Array<[string, string, unknown]> = []
  const win = web.dom.window as unknown as Record<string, unknown>
  win.fetch = async (url: string, init: { method: string; body?: string }) => {
    sent.push([
      init.method,
      url,
      init.body == null ? undefined : JSON.parse(init.body)
    ])
    const path = url.replace('/api/v1', '')
    const known = Object.prototype.hasOwnProperty.call(answers, path)
    return {
      status: known ? 200 : 404,
      text: async () => JSON.stringify(known ? answers[path] : { code: 'gone' })
    }
  }
  return { web, sent }
}

describe('the umpire API rig', function () {
  it('adds and lists types and note types', async function () {
    const { web, sent } = apiPage({
      '/leagues/lea_1/umpire-types': { types: [{ id: 'uty_1', name: '1st' }] },
      '/leagues/lea_1/umpire-note-types': {
        types: [{ id: 'unt_1', name: 'Jersey Color' }]
      }
    })
    expect(await addType(web, 'lea_1', '1st')).deep.equals({
      types: [{ id: 'uty_1', name: '1st' }]
    })
    expect(sent[0]).deep.equals([
      'POST',
      '/api/v1/leagues/lea_1/umpire-types',
      { name: '1st' }
    ])
    expect(await types(web, 'lea_1')).deep.equals([
      { id: 'uty_1', name: '1st' }
    ])
    expect(await noteTypes(web, 'lea_1')).deep.equals([
      { id: 'unt_1', name: 'Jersey Color' }
    ])
    // Each call is one script the browser runs, and nothing else.
    expect(web.calls.map(([name]) => name)).deep.equals([
      'evalBrowserScript',
      'evalBrowserScript',
      'evalBrowserScript'
    ])
  })

  it('saves notes and reads the schedule, requirements and leaderboard', async function () {
    const game = {
      id: 'gam_1',
      divisionName: 'Demo Regular',
      notes: null,
      umpireNotes: {}
    }
    const { web, sent } = apiPage({
      '/games/gam_1/umpire-notes/unt_1': { value: 'Gold' },
      '/leagues/lea_1/umpire-schedule?view=league': { games: [game] },
      '/leagues/lea_1/umpire-requirements': {
        divisions: [{ id: 'sea_1', name: 'Demo Regular' }]
      },
      '/leagues/lea_1/umpire-leaderboard': { scheduled: [] },
      '/leagues/lea_1/umpire-division-priority': {}
    })
    await saveNote(web, 'gam_1', 'unt_1', '', 'Gold')
    expect(sent[0][2]).deep.equals({ before: '', value: 'Gold' })
    expect(await schedule(web, 'lea_1')).deep.equals([game])
    expect(await scheduledGame(web, 'lea_1', 'gam_1')).deep.equals(game)
    let missing = ''
    await scheduledGame(web, 'lea_1', 'gam_2').catch((error: unknown) => {
      missing = (error as Error).message
    })
    expect(missing).contains('not on the schedule')
    expect((await requirements(web, 'lea_1'))[0].name).equals('Demo Regular')
    expect(await leaderboard(web, 'lea_1')).deep.equals({ scheduled: [] })
    await divisionPriority(web, 'lea_1', ['sea_2', 'sea_1'])
    expect(sent.at(-1)).deep.equals([
      'PUT',
      '/api/v1/leagues/lea_1/umpire-division-priority',
      { divisionIds: ['sea_2', 'sea_1'] }
    ])
    let refused = ''
    await types(web, 'lea_2').catch((error: unknown) => {
      refused = (error as Error).message
    })
    expect(refused).contains('GET /leagues/lea_2/umpire-types')
  })
})

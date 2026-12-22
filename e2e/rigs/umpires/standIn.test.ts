import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  failure,
  STAND_IN,
  STAND_IN_KEY,
  standIn,
  standInSeen
} from './standIn'
import { fakeWeb } from './web.test'

describe('the page API stand-in', function () {
  it('answers, holds or passes on what its rules match, and counts each', async function () {
    const web = fakeWeb('')
    const win = web.dom.window as unknown as Record<string, any>
    const passed: string[] = []
    win.fetch = async (input: unknown) => {
      passed.push(String(input))
      return new Response('{"real":true}', { status: 200 })
    }
    win.eval(STAND_IN)
    expect(await (await win.fetch('/api/v1/x')).json()).deep.equals({
      real: true
    })
    await standIn(web, [
      {
        name: 'notes',
        method: 'PUT',
        path: '/umpire-notes/',
        answer: failure(503, 'Simulated note failure')
      },
      { name: 'schedule', path: '/umpire-schedule?', hold: true },
      { name: 'seen', path: '/watched' }
    ])
    const failed = await win.fetch('/api/v1/games/g/umpire-notes/t', {
      method: 'put'
    })
    expect(failed.status).equals(503)
    expect(await failed.json()).deep.equals({
      code: 'internal',
      message: 'Simulated note failure'
    })
    // A GET of the same path is not the rule's.
    await win.fetch({ url: '/api/v1/games/g/umpire-notes/t', method: 'GET' })
    let answered = false
    const pending = win.fetch('/api/v1/leagues/l/umpire-schedule?view=league')
    pending.then(() => {
      answered = true
    })
    await win.fetch('/api/v1/watched')
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(answered).equals(false)
    expect(await standInSeen(web, 'notes')).equals(1)
    expect(await standInSeen(web, 'schedule')).equals(1)
    expect(await standInSeen(web, 'seen')).equals(1)
    expect(await standInSeen(web, 'none')).equals(0)
    expect(web.calls.at(-1)?.[0]).equals('evalBrowserScript')
    expect(String(web.calls.at(-1)?.[1])).contains('sessionStorage.getItem')
    // New rules keep the counts.
    await standIn(web, [])
    expect(await standInSeen(web, 'notes')).equals(1)
    expect(passed).deep.equals([
      '/api/v1/x',
      '[object Object]',
      '/api/v1/watched'
    ])
    // A broken record is no rules at all.
    win.sessionStorage.setItem(STAND_IN_KEY, '{')
    await win.fetch('/api/v1/after')
    expect(passed.at(-1)).equals('/api/v1/after')
    await standIn(web, [{ name: 'again', path: '/again' }])
    expect(await standInSeen(web, 'notes')).equals(0)
  })
})

import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'

import { userIdOfGumbo } from '../../common/userId'
import { makeHistory } from './history'
import { parseRoute, routePath } from './routes'
import { currentRoute } from './useAddressBar'

describe('legacy division addresses', function () {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'window')
  afterEach(() => {
    if (original != null) Object.defineProperty(globalThis, 'window', original)
    else Reflect.deleteProperty(globalThis, 'window')
  })
  /** The address bar on `pathname`, and every address written over it. */
  const addressBar = (
    pathname: string,
    search: string,
    hash: string
  ): unknown[][] => {
    const calls: unknown[][] = []
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        location: { pathname, search, hash },
        history: {
          state: { tsRouteIndex: 3 },
          replaceState: (...args: unknown[]) => {
            calls.push(args)
          }
        }
      }
    })
    return calls
  }

  it('is written in the address bar as the division, query and fragment kept', function () {
    const calls = addressBar('/seasons/sea_1', '?tab=standings', '#top')
    expect(currentRoute()).deep.equals({
      name: 'division',
      divisionId: 'sea_1',
      tab: 'standings',
      when: undefined
    })
    expect(calls).deep.equals([
      [{ tsRouteIndex: 3 }, '', '/divisions/sea_1?tab=standings#top']
    ])
  })

  it('is written with its query names upgraded too', function () {
    const calls = addressBar(
      '/umpires/lea_1',
      '?priorSeasons=true&sort=-seasonPriority',
      ''
    )
    currentRoute()
    expect(calls).deep.equals([
      [
        { tsRouteIndex: 3 },
        '',
        '/umpires/lea_1?priorDivisions=true&sort=-divisionPriority'
      ]
    ])
  })

  it('upgrades an old person id on an old division in one write', function () {
    const calls = addressBar('/seasons/sea_1/people/42', '', '#about')
    expect(currentRoute()).deep.equals({
      name: 'person',
      kind: 'division',
      id: 'sea_1',
      userId: userIdOfGumbo(42)
    })
    expect(calls).deep.equals([
      [
        { tsRouteIndex: 3 },
        '',
        `/divisions/sea_1/people/${userIdOfGumbo(42)}#about`
      ]
    ])
  })

  it('leaves a 2.0 address and a season id that is not a division’s alone', function () {
    for (const pathname of ['/divisions/sea_1', '/seasons/szn_1']) {
      const calls = addressBar(pathname, '?tab=standings', '#top')
      currentRoute()
      expect(calls, pathname).deep.equals([])
    }
  })

  it('opened by a link on a phone is the division’s step', function () {
    const history = makeHistory()
    history.seed(parseRoute('/seasons/sea_1', '?tab=standings'))
    expect(routePath(history.current())).equals(
      '/divisions/sea_1?tab=standings'
    )
  })
})

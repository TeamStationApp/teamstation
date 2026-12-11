import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  containing,
  type CrashReport,
  exactly,
  narrowProblems,
  outOfView,
  publicLocalityProblems,
  rangeProblems,
  type Rect,
  reportsSince,
  sidebarProblems,
  signInCodeOf,
  startingWith
} from './creationLogic'

const box = (
  left: number,
  top: number,
  right: number,
  bottom: number
): Rect => ({
  left,
  top,
  right,
  bottom
})

describe('creationLogic', function () {
  it('reads the code from a sign-in subject and nothing else', function () {
    expect(signInCodeOf('123456 is your TeamStation sign-in code')).equals(
      '123456'
    )
    expect(signInCodeOf('Re: 123456 is your TeamStation sign-in code')).equals(
      undefined
    )
    expect(signInCodeOf('12345 is your TeamStation sign-in code')).equals(
      undefined
    )
  })

  it('escapes names into whole and leading regexes', function () {
    expect(exactly('Demo (A) 1.0')).equals('^Demo \\(A\\) 1\\.0$')
    expect(startingWith('Choose Springfield')).equals('^Choose Springfield.*')
    expect(new RegExp(exactly('a+b')).test('a+b')).equals(true)
    expect(new RegExp(exactly('a+b')).test('aab')).equals(false)
    expect(containing('Hawks (1)')).equals('.*Hawks \\(1\\).*')
  })

  it('names a control that is missing, empty or outside the window', function () {
    expect(outOfView('Home', box(0, 0, 10, 10), 100, 100)).equals(undefined)
    expect(outOfView('Home', null, 100, 100)).equals('Home is missing')
    expect(outOfView('Home', box(0, 0, 0, 10), 100, 100)).includes('outside')
    expect(outOfView('Home', box(-1, 0, 10, 10), 100, 100)).includes('outside')
    expect(outOfView('Home', box(0, 0, 101, 10), 100, 100)).includes('outside')
    expect(outOfView('Home', box(0, -2, 10, 10), 100, 100)).includes('outside')
    expect(outOfView('Home', box(0, 0, 10, 101), 100, 100)).includes('outside')
    expect(outOfView('Home', box(0, -1, 10, 10), 100, 100)).equals(undefined)
  })

  it('wants the sidebar stacked down the left', function () {
    const stacked = [
      box(0, 0, 200, 40),
      box(0, 40, 200, 80),
      box(0, 80, 200, 120),
      box(0, 900, 240, 960)
    ]
    expect(sidebarProblems(stacked)).deep.equals([])
    expect(
      sidebarProblems([box(0, 0, 200, 50), box(0, 40, 300, 80)])
    ).deep.equals([
      'control 1 is not below control 0',
      'control 1 reaches past the sidebar'
    ])
  })

  it('wants the narrow account up top and the tabs at the foot', function () {
    const tab = box(0, 780, 100, 830)
    expect(narrowProblems([tab, tab, tab, box(300, 10, 380, 50)])).deep.equals(
      []
    )
    expect(
      narrowProblems([box(0, 10, 10, 20), tab, tab, box(300, 80, 380, 120)])
    ).deep.equals([
      'the account is not in the header',
      'Home is not at the foot'
    ])
    expect(narrowProblems([])).deep.equals([
      'the account is not in the header',
      'Home is not at the foot',
      'Videos is not at the foot',
      'Schedule is not at the foot'
    ])
  })

  it('wants a blue range rounded at its start only, with white dates', function () {
    const good = {
      blue: 'rgb(23, 105, 210)',
      left: '20px',
      cutoff: '0px',
      continuation: '0px',
      white: 'rgb(255, 255, 255)'
    }
    expect(rangeProblems(good)).deep.equals([])
    expect(
      rangeProblems({
        blue: 'rgb(0, 0, 0)',
        left: '0px',
        cutoff: '4px',
        continuation: '4px',
        white: 'rgb(0, 0, 0)'
      })
    ).length(5)
  })

  it('checks a public group’s city, picture and coordinates', function () {
    const row = {
      name: 'Demo League x',
      imageUrl: null,
      locality: { city: 'Springfield', region: 'Illinois' }
    }
    const want = { name: 'Demo League x', city: 'Springfield', hasImage: false }
    expect(publicLocalityProblems([row], want)).deep.equals([])
    expect(publicLocalityProblems({}, want)).deep.equals([
      'the public listing is not a list'
    ])
    expect(publicLocalityProblems([null, 3], want)).deep.equals([
      'Demo League x is not listed publicly'
    ])
    expect(
      publicLocalityProblems(
        [{ ...row, imageUrl: 'https://x', locality: null }],
        want
      )
    ).deep.equals([
      'Demo League x is in undefined, not Springfield',
      'Demo League x has a picture'
    ])
    expect(
      publicLocalityProblems([row], { ...want, hasImage: true })
    ).deep.equals(['Demo League x has no picture'])
    expect(
      publicLocalityProblems(
        [{ ...row, locality: { ...row.locality, latitude: 1 } }],
        want
      )
    ).deep.equals(['the public listing carries coordinates'])
  })

  it('keeps the reports of one kind since a time', function () {
    const reports: CrashReport[] = [
      { kind: 'javascript', message: 'a', at: 1 },
      { kind: 'javascript', message: 'b', at: 5 },
      { kind: 'native', message: 'c', at: 6 }
    ]
    expect(reportsSince(reports, 'javascript', 2)).deep.equals([reports[1]])
    expect(reportsSince(reports, 'native', 0)).deep.equals([reports[2]])
  })
})

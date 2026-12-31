import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  allInOrder,
  askAgainOn,
  centreButtonScript,
  containing,
  contrastRatio,
  inOrder,
  literal,
  membersOnlyAsks,
  startingWith,
  teamRowsOf,
  teamRowText
} from './guardianPagesLogic'

describe('the guardians pages’ logic', function () {
  it('makes a text selector that matches its text exactly', function () {
    const pattern = new RegExp(literal('Be a guardian of Alfonso S. (2)?'))
    expect(pattern.test('Be a guardian of Alfonso S. (2)?')).equals(true)
    expect(pattern.test('Be a guardian of Alfonso SX (2)')).equals(false)
    expect(pattern.test('x Be a guardian of Alfonso S. (2)?')).equals(false)
    const start = new RegExp(startingWith('Demo Regular a1'))
    expect(start.test('Demo Regular a12026')).equals(true)
    expect(start.test('The Demo Regular a1')).equals(false)
    const inside = new RegExp(containing('Demo (Comets)'))
    expect(inside.test('DCDemo (Comets) x')).equals(true)
    expect(inside.test('Demo Comets')).equals(false)
  })

  it('works out WCAG contrast both ways round', function () {
    expect(contrastRatio('rgb(0, 0, 0)', 'rgb(255, 255, 255)')).closeTo(
      21,
      0.01
    )
    expect(contrastRatio('rgb(255, 255, 255)', 'rgb(0, 0, 0)')).closeTo(
      21,
      0.01
    )
    expect(
      contrastRatio('rgba(26, 33, 22, 1)', 'rgb(245, 247, 241)')
    ).greaterThan(4.5)
    expect(contrastRatio('rgb(119, 119, 119)', 'rgb(119, 119, 119)')).equals(1)
    expect(() => contrastRatio('transparent', 'rgb(0, 0, 0)')).to.throw(
      'Not a colour'
    )
  })

  it('finds words in order, and says where one is missing or early', function () {
    const text = 'YOUR PLAYERSAlfonsoYOUR TEAMSDemo Hawks'
    expect(
      inOrder(text, ['YOUR PLAYERS', 'Alfonso', 'YOUR TEAMS'])
    ).deep.equals([0, 12, 19])
    expect(inOrder(text, ['YOUR TEAMS', 'Alfonso', 'Demo Hawks'])).deep.equals([
      19, -1, -1
    ])
    expect(allInOrder(text, ['Alfonso', 'Demo Hawks'])).equals(true)
    expect(allInOrder(text, ['Demo Hawks', 'Alfonso'])).equals(false)
    expect(allInOrder(text, ['Nobody'])).equals(false)
  })

  it('names the day a block ends, a week after the third decline, in UTC', function () {
    expect(askAgainOn(new Date('2026-10-06T23:30:00Z'))).equals(
      'October 13, 2026'
    )
    expect(askAgainOn(new Date('2026-12-28T00:00:00Z'))).equals(
      'January 4, 2027'
    )
  })

  it('keeps the Teams tab rows naming a team, in order', function () {
    expect(
      teamRowsOf(
        [
          'Videos',
          'Demo Hawks x Double, Oct 3, 2026',
          'DCDemo Comets xDemo Playoffs x',
          'Filter videos: Demo Hawks x',
          'DHDemo Hawks x#7',
          'Edit'
        ],
        ['Demo Hawks x', 'Demo Comets x']
      )
    ).deep.equals(['DCDemo Comets xDemo Playoffs x', 'DHDemo Hawks x#7'])
  })

  it('writes a Teams tab row as the app draws it', function () {
    expect(
      teamRowText({
        team: 'Demo Hawks',
        division: 'Demo Regular',
        positions: ['SS', '2B'],
        jersey: '7'
      })
    ).equals('Demo HawksDemo Regular · SS · 2B#7chevron_right')
    expect(
      teamRowText({ team: 'Demo Comets', division: 'Demo Playoffs' })
    ).equals('Demo CometsDemo Playoffschevron_right')
    expect(
      teamRowText({
        team: 'Demo Comets',
        division: 'Demo Playoffs',
        positions: []
      })
    ).equals('Demo CometsDemo Playoffschevron_right')
  })

  it('picks out the asks a non-member is never meant to make', function () {
    expect(
      membersOnlyAsks([
        '/api/v1/teams/tem_1',
        '/api/v1/teams/tem_1/stats',
        '/api/v1/games/gam_1',
        '/api/v1/games/gam_1/box-score',
        '/api/v1/games/gam_1/recap',
        '/api/v1/videos/vid_1/highlights',
        '/api/v1/videos/vid_1/playback',
        '/api/v1/videos/vid_1/still?t=150',
        '/api/v1/players/usr_1'
      ])
    ).deep.equals([
      '/api/v1/teams/tem_1/stats',
      '/api/v1/games/gam_1/box-score',
      '/api/v1/games/gam_1/recap',
      '/api/v1/videos/vid_1/playback',
      '/api/v1/videos/vid_1/still?t=150',
      '/api/v1/players/usr_1'
    ])
  })

  it('scrolls the top screen’s shown button of that name to the middle', function () {
    const scrolled: string[] = []
    const button = (
      id: string,
      name: { label?: string; text?: string },
      box: { left: number; width: number; height: number },
      onTop: boolean
    ): unknown => ({
      getAttribute: (attribute: string) =>
        attribute === 'aria-label' && name.label !== undefined
          ? name.label
          : null,
      textContent: name.text === undefined ? null : `  ${name.text} `,
      getBoundingClientRect: () => box,
      closest: () => (onTop ? {} : null),
      scrollIntoView: (options: { block: string }) => {
        scrolled.push(`${id} ${options.block}`)
      }
    })
    const shown = { left: 20, width: 350, height: 48 }
    const run = (buttons: unknown[]): string[] => {
      scrolled.length = 0
      // eslint-disable-next-line @typescript-eslint/no-implied-eval, no-new-func -- runs the page script against a stand-in page.
      new Function('document', 'window', centreButtonScript('Save "it"'))(
        { querySelectorAll: () => buttons },
        { innerWidth: 390 }
      )
      return [...scrolled]
    }
    expect(
      run([
        button('other', { text: 'Cancel' }, shown, true),
        button('hidden', { text: 'Save "it"' }, { ...shown, height: 0 }, true),
        button('beside', { text: 'Save "it"' }, { ...shown, left: 400 }, true),
        button('covered', { text: 'Save "it"' }, shown, false),
        button('top', { label: 'Save "it"', text: 'Other' }, shown, true)
      ])
    ).deep.equals(['top center'])
    expect(
      run([
        button('first', { text: 'Save "it"' }, shown, false),
        button('second', { text: 'Save "it"' }, shown, false)
      ])
    ).deep.equals(['first center'])
    expect(run([button('none', {}, shown, true)])).deep.equals([])
  })
})

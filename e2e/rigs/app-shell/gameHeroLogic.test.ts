import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  actionShare,
  cardTextProblems,
  flattenTree,
  type HeroCard,
  heroDateLine,
  heroLabels,
  heroRowProblems,
  lineCount,
  type PillFit,
  pillFitProblems,
  rectOf,
  type RowMeasurement,
  type ShownAction,
  shownActionProblems,
  shownActions,
  STAT_LINE,
  WEB_DEVICE
} from './gameHeroLogic'

const PHONE = { canRecord: true, canDj: true }

describe('heroLabels', function () {
  it('offers each role its action, in the app’s order', function () {
    const all = ['coach', 'scorekeeper', 'songkeeper', 'videographer']
    expect(heroLabels(all, PHONE)).deep.equals([
      'Score',
      'Record',
      'Coach',
      'DJ'
    ])
    expect(heroLabels(['assistant'], PHONE)).deep.equals(['Coach'])
    expect(heroLabels(['admin'], PHONE)).deep.equals([])
    expect(heroLabels([], PHONE)).deep.equals([])
  })

  it('leaves out on the web what the web cannot do', function () {
    const all = ['coach', 'scorekeeper', 'songkeeper', 'videographer']
    expect(heroLabels(all, WEB_DEVICE)).deep.equals(['Score', 'Coach'])
    expect(heroLabels(['songkeeper'], WEB_DEVICE)).deep.equals([])
    expect(heroLabels(['videographer'], WEB_DEVICE)).deep.equals([])
    expect(heroLabels(['admin', 'scorekeeper'], WEB_DEVICE)).deep.equals([
      'Score'
    ])
  })

  it('offers nobody anything on a final game, whatever the device can do', function () {
    const all = ['coach', 'scorekeeper', 'songkeeper', 'videographer']
    expect(heroLabels(all, PHONE, 'final')).deep.equals([])
    expect(heroLabels(all, WEB_DEVICE, 'final')).deep.equals([])
    expect(heroLabels(all, PHONE, 'inProgress')).deep.equals(
      heroLabels(all, PHONE)
    )
  })
})

describe('lineCount', function () {
  it('counts tops within a pixel as one line', function () {
    expect(lineCount([])).equals(0)
    expect(lineCount([10, 10.5, 11])).equals(1)
    expect(lineCount([10, 10, 70, 70.4])).equals(2)
  })
})

/** One measured action, `left` from the window's edge. */
function measured(
  label: string,
  left: number,
  overrides: Partial<RowMeasurement['buttons'][number]> = {}
): RowMeasurement['buttons'][number] {
  return {
    label,
    left,
    top: 100,
    width: 76,
    textWidth: 40,
    padding: 12,
    color: '',
    ...overrides
  }
}

function row(overrides: Partial<RowMeasurement> = {}): RowMeasurement {
  // 360 wide at 15, 16 padding, 8 gap: quarters of 76, so Score and Coach
  // centred lie at 115 and 199, 84 in from each side.
  const buttons = overrides.buttons ?? [
    measured('Score', 115),
    measured('Coach', 199)
  ]
  return {
    width: 390,
    left: 15,
    rowWidth: 360,
    padding: 16,
    gap: 8,
    slots: buttons.map(button => ({ top: button.top, width: button.width })),
    buttons,
    ...overrides
  }
}

describe('actionShare', function () {
  it('takes a quarter of the row where four fit, and a half where they do not', function () {
    expect(actionShare(row())).deep.equals({ width: 76, perLine: 4 })
    // 320 - 32 = 288 holds no four of 72 and three gaps of 8 (312).
    expect(actionShare(row({ rowWidth: 320 }))).deep.equals({
      width: 140,
      perLine: 2
    })
    // 344 - 32 = 312 just does.
    expect(actionShare(row({ rowWidth: 344 })).perLine).equals(4)
  })
})

describe('heroRowProblems', function () {
  it('passes equal quarters centred in the row whose labels fit', function () {
    expect(heroRowProblems(row(), ['Score', 'Coach'])).deep.equals([])
    // One, three and four, each a quarter, centred.
    expect(
      heroRowProblems(row({ buttons: [measured('Score', 157)] }), ['Score'])
    ).deep.equals([])
    expect(
      heroRowProblems(
        row({
          buttons: [
            measured('Score', 73),
            measured('Record', 157, { color: 'rgb(210, 43, 43)' }),
            measured('Coach', 241)
          ]
        }),
        ['Score', 'Record', 'Coach']
      )
    ).deep.equals([])
    expect(
      heroRowProblems(
        row({
          buttons: [
            measured('Score', 31),
            measured('Record', 115, { color: 'rgb(210, 43, 43)' }),
            measured('Coach', 199),
            measured('DJ', 283, { color: 'rgb(91, 33, 182)' })
          ]
        }),
        ['Score', 'Record', 'Coach', 'DJ']
      )
    ).deep.equals([])
  })

  it('names the wrong actions, a slot of another width and a label that spills', function () {
    const problems = heroRowProblems(
      row({
        buttons: [measured('Score', 160, { width: 70, textWidth: 60 })]
      }),
      ['Coach']
    )
    expect(problems).deep.equals([
      'the actions are ["Score"], not ["Coach"]',
      'Score is 70 wide, not a quarter (76.0) of the row',
      "Score does not fit inside its pill's padding"
    ])
  })

  it('names actions left in the row with spaces after them', function () {
    // The four slots of old: Score and Coach first, two spaces after.
    const left = row({
      buttons: [measured('Score', 31), measured('Coach', 115)],
      slots: [0, 1, 2, 3].map(() => ({ top: 100, width: 76 }))
    })
    expect(heroRowProblems(left, ['Score', 'Coach'])).deep.equals([
      'the row holds 4 slots for 2 actions',
      "Score, Coach sit 0.0 from the row's left and 168.0 from its right, not centred"
    ])
  })

  it('takes two to a line as halves, each line centred', function () {
    // 320 wide at 0: halves of (320 - 32 - 8) / 2 = 140 from 16 and 164.
    const half = { width: 140 }
    const halves = row({
      left: 0,
      rowWidth: 320,
      buttons: [
        measured('Score', 16, half),
        measured('Record', 164, { ...half, color: 'rgb(210, 43, 43)' }),
        measured('Coach', 90, { ...half, top: 152 })
      ]
    })
    expect(heroRowProblems(halves, ['Score', 'Record', 'Coach'])).deep.equals(
      []
    )
    // Two halves on one line at 320.
    expect(
      heroRowProblems(
        row({
          left: 0,
          rowWidth: 320,
          buttons: [measured('Score', 16, half), measured('Coach', 164, half)]
        }),
        ['Score', 'Coach']
      )
    ).deep.equals([])
    // The lone third left at the start of its line, and three on a line.
    const astray = row({
      left: 0,
      rowWidth: 320,
      buttons: [
        measured('Score', 16, half),
        measured('Record', 164, { ...half, color: 'rgb(210, 43, 43)' }),
        measured('Coach', 16, { ...half, top: 152 })
      ]
    })
    expect(heroRowProblems(astray, ['Score', 'Record', 'Coach'])).deep.equals([
      "Coach sit 0.0 from the row's left and 148.0 from its right, not centred"
    ])
    const crowded = row({
      left: 0,
      rowWidth: 320,
      buttons: [
        measured('Score', 16, half),
        measured('Coach', 164, half),
        measured('DJ', 312, { ...half, color: 'rgb(91, 33, 182)' })
      ]
    })
    expect(heroRowProblems(crowded, ['Score', 'Coach', 'DJ'])).deep.equals([
      'the actions lie [3] to a line, not [2,1]',
      "Score, Coach, DJ sit 0.0 from the row's left and -148.0 from its right, not centred"
    ])
  })

  it('holds the coloured actions to their colours', function () {
    const coloured = row({
      buttons: [
        measured('Record', 115, { color: 'rgb(210, 43, 43)' }),
        measured('DJ', 199, { textWidth: 16, color: 'red' })
      ]
    })
    expect(heroRowProblems(coloured, ['Record', 'DJ'])).deep.equals([
      'DJ is red, not rgb(91, 33, 182)'
    ])
  })

  it('takes an empty row as having nothing wrong', function () {
    expect(heroRowProblems(row({ slots: [], buttons: [] }), [])).deep.equals([])
  })
})

const pill = (overrides: Partial<PillFit> = {}): PillFit => ({
  label: 'Score',
  name: 'Score',
  left: 16,
  right: 92,
  height: 48,
  shellHeight: 24,
  padding: 12,
  contentWidth: 52,
  textWidth: 40,
  ...overrides
})

describe('pillFitProblems', function () {
  it('passes pills that fit', function () {
    expect(
      pillFitProblems(
        390,
        [pill(), pill({ label: 'Coach', name: 'Coach' })],
        ['Score', 'Coach']
      )
    ).deep.equals([])
  })

  it('names every way a pill does not fit', function () {
    expect(
      pillFitProblems(
        320,
        [
          pill({
            label: 'Sco…',
            height: 40,
            right: 330,
            textWidth: 60,
            padding: 10
          })
        ],
        ['Score', 'Coach']
      )
    ).deep.equals([
      'no Coach at 320',
      'Score at 320 is 40 high',
      'Score at 320 leaves the window',
      'Score at 320 reads "Sco…"',
      'Score at 320 does not fit its label',
      'Score at 320 has less than half-height padding'
    ])
    expect(pillFitProblems(320, [pill({ left: -1 })], [])).deep.equals([
      'Score at 320 leaves the window'
    ])
  })
})

describe('the hierarchy', function () {
  it('flattens a tree and places a node by its bounds or its x and y', function () {
    expect(flattenTree(undefined)).deep.equals([])
    const tree = {
      text: 'root',
      children: [{ text: 'a', children: [{ text: 'b' }] }, { text: 'c' }]
    }
    expect(flattenTree(tree).map(node => node.text)).deep.equals([
      'root',
      'a',
      'b',
      'c'
    ])
    const bounds = { x: 1, y: 2, width: 3, height: 4 }
    expect(rectOf({ bounds })).deep.equals(bounds)
    expect(rectOf({ x: 5, y: 6 })).deep.equals({
      x: 5,
      y: 6,
      width: 0,
      height: 0
    })
    expect(rectOf({ x: 5, y: 6, width: 7, height: 8 })).deep.equals({
      x: 5,
      y: 6,
      width: 7,
      height: 8
    })
    expect(rectOf({ text: 'nowhere' })).equals(undefined)
  })

  it('finds the hero actions in reading order, the buttons not their texts', function () {
    const tree = {
      children: [
        {
          type: 'Button',
          accessibilityText: 'Coach',
          bounds: { x: 120, y: 300, width: 90, height: 48 }
        },
        {
          type: 'StaticText',
          text: 'Coach',
          bounds: { x: 130, y: 312, width: 40, height: 20 }
        },
        {
          type: 'Button',
          accessibilityText: 'Score',
          bounds: { x: 20, y: 300.5, width: 90, height: 48 }
        },
        {
          type: 'Link',
          text: 'DJ',
          bounds: { x: 20, y: 360, width: 90, height: 48 }
        },
        {
          type: 'Button',
          text: 'Score',
          bounds: { x: 0, y: 0, width: 0, height: 0 }
        },
        { type: 'Button', text: 'Record' },
        { text: 'Box score', bounds: { x: 0, y: 0, width: 9, height: 9 } },
        // Under the section pills the page lists a coach as "Coach".
        {
          accessibilityText: 'Game sections',
          bounds: { x: 0, y: 420, width: 402, height: 56 }
        },
        { text: 'Coach', bounds: { x: 87, y: 1226, width: 430, height: 190 } }
      ]
    }
    expect(
      shownActions(tree).map(action => [action.label, action.rect.x])
    ).deep.equals([
      ['Score', 20],
      ['Coach', 120],
      ['DJ', 20]
    ])
    expect(shownActions(undefined)).deep.equals([])
    // Nobody offered an action: the attendance's Coach is not one.
    expect(
      shownActions({
        children: [
          {
            accessibilityText: 'Game sections',
            bounds: { x: 0, y: 327, width: 393, height: 56 }
          },
          { text: 'Coach', bounds: { x: 87, y: 1226, width: 43, height: 19 } }
        ]
      })
    ).deep.equals([])
  })

  it('counts only buttons on the screen, with or without the section pills', function () {
    // An administrator on a 393 × 852 Safari screen whose hierarchy has no
    // section pills: the attendance's "Coach" text below the screen is not
    // an action, and neither is a text on it or a button past its bottom.
    const screen = { x: 0, y: 0, width: 393, height: 852 }
    expect(
      shownActions({
        bounds: screen,
        children: [
          {
            type: 'StaticText',
            text: 'Coach',
            bounds: { x: 87, y: 1226, width: 43, height: 19 }
          },
          {
            type: 'StaticText',
            text: 'Score',
            bounds: { x: 40, y: 300, width: 43, height: 19 }
          },
          {
            type: 'Button',
            accessibilityText: 'DJ',
            bounds: { x: 20, y: 830, width: 90, height: 48 }
          },
          {
            type: 'Button',
            accessibilityText: 'Coach',
            bounds: { x: 20, y: -120, width: 90, height: 48 }
          }
        ]
      })
    ).deep.equals([])
    // The same screen with its actions: a button whose bottom is the
    // screen's is on it.
    expect(
      shownActions({
        bounds: screen,
        children: [
          {
            type: 'Button',
            accessibilityText: 'Score',
            bounds: { x: 33, y: 300, width: 76.4, height: 48 }
          },
          {
            type: 'Button',
            accessibilityText: 'Coach',
            bounds: { x: 116, y: 804, width: 77.6, height: 48 }
          }
        ]
      }).map(action => action.label)
    ).deep.equals(['Score', 'Coach'])
  })

  it('judges the actions a phone shows', function () {
    const at = (
      label: string,
      x: number,
      width = 90,
      height = 48,
      y = 300
    ): ShownAction => ({
      label,
      rect: { x, y, width, height }
    })
    // 402 wide: two of 90 and a gap of 8, 107 in from each side.
    expect(
      shownActionProblems(
        [at('Score', 107), at('Coach', 205)],
        ['Score', 'Coach'],
        402
      )
    ).deep.equals([])
    // Safari's whole points: Score 76 and Coach 77, both a quarter of 76.25.
    expect(
      shownActionProblems(
        [at('Score', 33, 76), at('Coach', 116, 77), at('DJ', 201, 76)],
        ['Score', 'Coach', 'DJ'],
        393,
        76
      ).filter(problem => problem.includes('wide'))
    ).deep.equals([])
    // Safari's fractions: 76.4 and 77.6 are 1.2 apart, the same width.
    expect(
      shownActionProblems(
        [at('Score', 120, 76.4), at('Coach', 197, 77.6)],
        ['Score', 'Coach'],
        393
      )
    ).deep.equals([])
    // 76 and 78 are 2 apart: not the same width.
    expect(
      shownActionProblems(
        [at('Score', 119, 76), at('Coach', 197, 78)],
        ['Score', 'Coach'],
        393
      )
    ).deep.equals(['Coach is 78 wide, not 76'])
    expect(
      shownActionProblems([at('Coach', 380, 80, 40)], ['Score'], 402, 90)
    ).deep.equals([
      'the actions are ["Coach"], not ["Score"]',
      'Coach is 40 high',
      'Coach leaves the screen',
      'Coach is 80 wide, not 90',
      "Coach sit 380 from the screen's left and -58 from its right, not centred"
    ])
    // Left at the start of the row, as before the group was centred; a
    // second line is judged on its own.
    expect(
      shownActionProblems(
        [at('Score', 33), at('Coach', 131), at('DJ', 156, 90, 48, 360)],
        ['Score', 'Coach', 'DJ'],
        402
      )
    ).deep.equals([
      "Score, Coach sit 33 from the screen's left and 181 from its right, not centred"
    ])
    expect(shownActionProblems([], [], 402)).deep.equals([])
  })
})

describe('cardTextProblems', function () {
  const card: HeroCard = {
    box: { x: 10, y: 10, width: 300, height: 200 },
    all: 'Badgers ★\n14\n15 H · 6 BB · 3 K · 2 HR · Def: 1 E · 6 K',
    texts: [
      { text: 'Badgers ★', x: 20, y: 20, right: 120, bottom: 40 },
      { text: '14', x: 250, y: 20, right: 270, bottom: 40 },
      { text: 'Away', x: 20, y: 300, right: 60, bottom: 320 },
      { text: 'Home', x: 20, y: 50, right: 20, bottom: 60 }
    ]
  }

  it('passes texts inside the card', function () {
    expect(cardTextProblems(card, ['Badgers ★', '14'])).deep.equals([])
    expect(STAT_LINE.test(card.all)).equals(true)
  })

  it('names a missing text, one with no size and one outside the card', function () {
    expect(cardTextProblems(card, ['5', 'Home', 'Away'])).deep.equals([
      'no "5" in the card',
      '"Home" has no size',
      '"Away" lies outside the card'
    ])
  })
})

describe('heroDateLine', function () {
  it('writes the start as the hero’s date line', function () {
    expect(heroDateLine('2027-10-03T18:00:00Z', 'UTC')).equals(
      'Sunday, October 3'
    )
  })
})

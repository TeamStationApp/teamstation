import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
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
})

describe('lineCount', function () {
  it('counts tops within a pixel as one line', function () {
    expect(lineCount([])).equals(0)
    expect(lineCount([10, 10.5, 11])).equals(1)
    expect(lineCount([10, 10, 70, 70.4])).equals(2)
  })
})

function row(overrides: Partial<RowMeasurement> = {}): RowMeasurement {
  // 360 wide, 16 padding, 8 gap: four slots of 76.
  return {
    width: 390,
    rowWidth: 360,
    padding: 16,
    gap: 8,
    slots: [0, 1, 2, 3].map(() => ({ top: 100, width: 76 })),
    buttons: [
      { label: 'Score', width: 76, textWidth: 40, padding: 12, color: 'x' },
      { label: 'Coach', width: 76, textWidth: 42, padding: 12, color: 'y' }
    ],
    ...overrides
  }
}

describe('heroRowProblems', function () {
  it('passes equal quarters whose labels fit', function () {
    expect(heroRowProblems(row(), ['Score', 'Coach'])).deep.equals([])
  })

  it('names the wrong actions, a slot of another width and a label that spills', function () {
    const problems = heroRowProblems(
      row({
        buttons: [
          { label: 'Score', width: 70, textWidth: 60, padding: 12, color: '' }
        ]
      }),
      ['Coach']
    )
    expect(problems).deep.equals([
      'the actions are ["Score"], not ["Coach"]',
      'Score is 70 wide, not an equal share (76.0) of the row',
      "Score does not fit inside its pill's padding"
    ])
  })

  it('takes two to a line as halves', function () {
    // 256 wide: two slots of (256 - 32 - 8) / 2 = 108 a line.
    const halves = row({
      rowWidth: 256,
      slots: [100, 100, 152, 152].map(top => ({ top, width: 108 })),
      buttons: [
        { label: 'Score', width: 108, textWidth: 40, padding: 12, color: '' }
      ]
    })
    expect(heroRowProblems(halves, ['Score'])).deep.equals([])
  })

  it('holds the coloured actions to their colours', function () {
    const coloured = row({
      buttons: [
        {
          label: 'Record',
          width: 76,
          textWidth: 40,
          padding: 12,
          color: 'rgb(210, 43, 43)'
        },
        { label: 'DJ', width: 76, textWidth: 16, padding: 12, color: 'red' }
      ]
    })
    expect(heroRowProblems(coloured, ['Record', 'DJ'])).deep.equals([
      'DJ is red, not rgb(91, 33, 182)'
    ])
  })

  it('takes an empty row as having no slot width', function () {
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

  it('finds the hero actions in reading order, the button over its text', function () {
    const tree = {
      children: [
        {
          accessibilityText: 'Coach',
          bounds: { x: 120, y: 300, width: 90, height: 48 }
        },
        { text: 'Coach', bounds: { x: 130, y: 312, width: 40, height: 20 } },
        {
          accessibilityText: 'Score',
          bounds: { x: 20, y: 300.5, width: 90, height: 48 }
        },
        { text: 'DJ', bounds: { x: 20, y: 360, width: 90, height: 48 } },
        { text: 'Score', bounds: { x: 0, y: 0, width: 0, height: 0 } },
        { text: 'Record' },
        { text: 'Box score', bounds: { x: 0, y: 0, width: 9, height: 9 } }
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
  })

  it('judges the actions a phone shows', function () {
    const at = (
      label: string,
      x: number,
      width = 90,
      height = 48
    ): ShownAction => ({
      label,
      rect: { x, y: 300, width, height }
    })
    expect(
      shownActionProblems(
        [at('Score', 20), at('Coach', 120)],
        ['Score', 'Coach'],
        402
      )
    ).deep.equals([])
    expect(
      shownActionProblems([at('Coach', 380, 80, 40)], ['Score'], 402, 90)
    ).deep.equals([
      'the actions are ["Coach"], not ["Score"]',
      'Coach is 40 high',
      'Coach leaves the screen',
      'Coach is 80 wide, not 90'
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

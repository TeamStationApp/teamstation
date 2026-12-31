import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  addedNotice,
  centre,
  findById,
  flatten,
  missingPeople,
  noticeIn,
  resultRows,
  rowInside,
  rowToSwipe,
  secondLinePoint,
  swipeUpFromRow,
  textFields,
  userIdsIn,
  type ViewNode
} from './addPeopleLogic'

const tree: ViewNode = {
  id: 'root',
  children: [
    {
      type: 'XCUIElementTypeTextField',
      bounds: { x: 0, y: 100, width: 300, height: 40 }
    },
    { type: 'android.widget.EditText' },
    {
      id: 'account-search-results',
      bounds: { x: 10, y: 150, width: 200, height: 300 },
      children: [{ text: 'Select A B' }]
    }
  ]
}

describe('addPeopleLogic', function () {
  it('walks the tree and finds a node by id', function () {
    expect(flatten(tree)).length(5)
    expect(flatten(undefined)).deep.equals([])
    expect(findById(tree, 'account-search-results')?.bounds?.y).equals(150)
    expect(findById(tree, 'nothing')).equals(undefined)
  })

  it('lists only the text fields that have a box', function () {
    expect(textFields(flatten(tree))).length(1)
  })

  it('works out a box’s middle and a swipe up from a row', function () {
    expect(centre({ x: 10, y: 20, width: 5, height: 7 })).deep.equals({
      x: 13,
      y: 24
    })
    expect(
      swipeUpFromRow(
        { x: 10, y: 250, width: 200, height: 100 },
        { x: 10, y: 150, width: 200, height: 300 }
      )
    ).deep.equals({ startX: 110, startY: 300, endX: 110, endY: 162 })
  })

  it('finds the second line of a row, below the name, in either platform’s units', function () {
    // A row as an Android phone's tree draws it, and the same one in points.
    const row = { x: 102, y: 835, width: 876, height: 231 }
    const name = { x: 312, y: 883, width: 618, height: 69 }
    const line = { x: 312, y: 958, width: 618, height: 60 }
    for (const unit of [1, 3]) {
      const box = (of: typeof row): typeof row => ({
        x: of.x / unit,
        y: of.y / unit,
        width: of.width / unit,
        height: of.height / unit
      })
      const { x, y } = secondLinePoint(box(row))
      expect(Number.isInteger(x) && Number.isInteger(y)).equals(true)
      expect(y).greaterThan(box(name).y + box(name).height)
      expect(y).within(box(line).y, box(line).y + box(line).height)
      expect(x).within(box(line).x, box(line).x + box(line).width / 2)
    }
  })

  it('lists the panel’s rows in order and says which lie inside it', function () {
    const panel: ViewNode = {
      id: 'account-search-results',
      bounds: { x: 0, y: 100, width: 300, height: 300 },
      children: [
        { text: 'Select C', bounds: { x: 0, y: 350, width: 300, height: 100 } },
        { text: 'Select A', bounds: { x: 0, y: 100, width: 300, height: 100 } },
        {
          accessibilityText: 'Select B',
          bounds: { x: 0, y: 200, width: 300, height: 100 }
        },
        { text: 'Select D' },
        { text: 'Searching…', bounds: { x: 0, y: 0, width: 1, height: 1 } }
      ]
    }
    expect(
      resultRows(panel).map(row => row.text ?? row.accessibilityText)
    ).deep.equals(['Select A', 'Select B', 'Select C'])
    expect(resultRows(undefined)).deep.equals([])
    expect(rowInside(panel, 'Select B')).equals(true)
    expect(rowInside(panel, 'Select C')).equals(false)
    expect(rowInside(panel, 'Select D')).equals(false)
    expect(rowInside(undefined, 'Select A')).equals(false)
    expect(
      rowInside(
        { ...panel, bounds: { x: 0, y: 150, width: 300, height: 300 } },
        'Select A'
      )
    ).equals(false)
  })

  it('swipes from a row with a run above it, never from one at the head', function () {
    const box = { x: 0, y: 296, width: 300, height: 243 }
    const scrolledBy = (by: number, count = 5): ViewNode => ({
      bounds: box,
      children: Array.from({ length: count }, (_, n) => ({
        text: `Select ${n}`,
        bounds: { x: 0, y: 299 + n * 72 - by, width: 300, height: 72 }
      }))
    })
    expect(rowToSwipe(scrolledBy(0))?.y).equals(371)
    // The second row's middle is 10 under the head: the third is taken.
    expect(rowToSwipe(scrolledBy(89))?.y).equals(354)
    // None has the run: the last, which has the longest.
    expect(rowToSwipe(scrolledBy(89, 2))?.y).equals(282)
    expect(rowToSwipe({ bounds: box })).equals(undefined)
    expect(rowToSwipe(undefined)).equals(undefined)
  })

  it('writes the notice as a regex', function () {
    expect(addedNotice(2, 1)).equals('.*Added 2, invited 1.*')
    expect(
      new RegExp(addedNotice(2, 0)).test('Demo Hawks: Added 2, invited 0 — A')
    ).equals(true)
  })

  it('finds the notice in any node’s text or label, and only that count', function () {
    const notice = 'Demo Hawks: Added 2, invited 0 — A B, C D'
    const tree = (node: ViewNode): ViewNode => ({
      id: 'root',
      children: [{ text: 'Team Settings' }, { children: [node] }]
    })
    expect(noticeIn(tree({ text: notice }), 2, 0)).equals(true)
    expect(noticeIn(tree({ accessibilityText: notice }), 2, 0)).equals(true)
    expect(noticeIn(tree({ text: notice }), 1, 0)).equals(false)
    expect(noticeIn(tree({ text: 'Team Management' }), 2, 0)).equals(false)
    expect(noticeIn(undefined, 2, 0)).equals(false)
  })

  it('collects the people an answer names, however deep', function () {
    const answer = {
      people: [{ userId: 'u1', name: 'A' }, { person: { userId: 'u2' } }],
      pending: [{ userId: 3 }],
      scope: 'x'
    }
    expect(userIdsIn(answer)).deep.equals(['u1', 'u2'])
    expect(userIdsIn(null)).deep.equals([])
    expect(missingPeople(answer, ['u1', 'u9'])).deep.equals(['u9'])
  })
})

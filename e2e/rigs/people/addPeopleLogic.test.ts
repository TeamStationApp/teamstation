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

  it('starts a swipe from a row at the panel’s head far enough down not to tap it', function () {
    // The second pass of the device run: the row scrolled up to the head
    // gave a 10 pt swipe, which the phone took as a tap on that row.
    const panel = { x: 33, y: 296, width: 327, height: 243 }
    expect(
      swipeUpFromRow({ x: 33, y: 304, width: 327, height: 28 }, panel)
    ).deep.equals({ startX: 197, startY: 388, endX: 197, endY: 308 })
  })

  it('keeps the start short of a short panel’s foot', function () {
    const panel = { x: 0, y: 100, width: 200, height: 100 }
    expect(
      swipeUpFromRow({ x: 0, y: 100, width: 200, height: 20 }, panel)
    ).deep.equals({ startX: 100, startY: 176, endX: 100, endY: 112 })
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

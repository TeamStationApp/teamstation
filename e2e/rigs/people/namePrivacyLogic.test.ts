import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  anywhere,
  buttonPoint,
  dictationPrompts,
  etagDigest,
  exchangesMentioning,
  flatten,
  logEntry,
  MIC_FALLBACK,
  micPoint,
  rowName,
  rowNames,
  screenTexts,
  stepKeys,
  type UiNode,
  wheelLabels
} from './namePrivacyLogic'

const SCREEN: UiNode = {
  bounds: { x: 0, y: 0, width: 400, height: 800 },
  children: [
    { text: 'BUNT' },
    {
      text: '',
      children: [
        { text: 'Alex L' },
        {
          accessibilityText: 'Dictation',
          bounds: { x: 340, y: 600, width: 40, height: 40 }
        }
      ]
    }
  ]
}

describe('name privacy logic', function () {
  it("taps the Ball button, never Undo's button repeating Ball", function () {
    const deck = (enabled?: boolean): UiNode => ({
      children: [
        {
          type: 'Button',
          text: 'Undo Ball',
          bounds: { x: 236, y: 1613, width: 612, height: 147 },
          children: [
            {
              type: 'TextView',
              text: 'Ball',
              bounds: { x: 369, y: 1642, width: 57, height: 47 }
            }
          ]
        },
        {
          type: 'Button',
          text: 'Ball',
          ...(enabled == null ? {} : { enabled }),
          bounds: { x: 21, y: 1781, width: 195, height: 147 },
          children: [
            {
              type: 'TextView',
              text: 'BALL',
              bounds: { x: 24, y: 1842, width: 189, height: 35 }
            }
          ]
        }
      ]
    })
    expect(buttonPoint(deck(), 'Ball')).equals('119,1855')
    expect(buttonPoint(deck(true), 'Ball')).equals('119,1855')
    expect(buttonPoint(deck(false), 'Ball'), 'disabled').equals(undefined)
    expect(buttonPoint(deck(), 'Called Strike'), 'not drawn').equals(undefined)
    const ios: UiNode = {
      children: [
        {
          type: 'Button',
          accessibilityText: 'Ball',
          bounds: { x: 8, y: 650, width: 87, height: 57 }
        }
      ]
    }
    expect(buttonPoint(ios, 'Ball')).equals('52,679')
  })

  it('flattens a screen tree, top first', function () {
    expect(flatten(SCREEN)).length(5)
    expect(flatten({})).deep.equals([{}])
  })

  it('reads the texts on the screen, skipping empty ones', function () {
    expect(screenTexts(SCREEN)).deep.equals(['BUNT', 'Alex L'])
  })

  it('finds the mic button in percent of the screen', function () {
    expect(micPoint(SCREEN)).deep.equals({ x: 90, y: 78 })
    // A cloud iPhone's tree: an unbounded AppiumAUT above the screen.
    expect(micPoint({ type: 'AppiumAUT', children: [SCREEN] })).deep.equals({
      x: 90,
      y: 78
    })
    // An iOS screen whose scroll content runs past it: the Application is
    // the screen, not the taller content.
    expect(
      micPoint({
        type: 'Application',
        bounds: { x: 0, y: 0, width: 400, height: 800 },
        children: [
          {
            type: 'Other',
            bounds: { x: 0, y: -1200, width: 400, height: 2400 },
            children: [
              {
                accessibilityText: 'Dictation',
                bounds: { x: 340, y: 600, width: 40, height: 40 }
              }
            ]
          }
        ]
      })
    ).deep.equals({ x: 90, y: 78 })
    // An Android tree names the button by its text: a Pixel 8's scoring
    // screen, the mic above the pitch buttons.
    expect(
      micPoint({
        type: 'FrameLayout',
        bounds: { x: 0, y: 0, width: 1080, height: 2400 },
        children: [
          {
            type: 'TextView',
            text: 'Push to talk',
            bounds: { x: 861, y: 1348, width: 201, height: 50 }
          },
          {
            type: 'Button',
            text: 'Dictation',
            bounds: { x: 864, y: 1408, width: 195, height: 147 }
          }
        ]
      })
    ).deep.equals({ x: 89, y: 62 })
  })

  it('matches a person’s row by their whole name, alone or leading an iPhone’s row label', function () {
    const alex = new RegExp(rowName('Alex Lee'))
    expect(alex.test('Alex Lee')).equals(true)
    expect(alex.test('Alex Lee, Guardians: Lou G')).equals(true)
    expect(alex.test('Guardian of Alex Lee')).equals(false)
    expect(new RegExp(rowName('Alex L')).test('Alex Lee')).equals(false)
    expect(new RegExp(rowName('A. Lee (2)')).test('A. Lee (2)')).equals(true)
    expect(
      rowNames(['Alex Lee, Guardians: Lou G', 'Guardian of Alex Lee', 'A L'])
    ).deep.equals(['Alex Lee', 'Guardian of Alex Lee', 'A L'])
  })

  it('falls back to where the mic button sits without one in the tree', function () {
    expect(micPoint({ bounds: SCREEN.bounds })).deep.equals(MIC_FALLBACK)
    // No node carries the screen's size.
    expect(
      micPoint({ children: [{ accessibilityText: 'Dictation' }] })
    ).deep.equals(MIC_FALLBACK)
    // Every box is empty: no screen size to place it by.
    expect(
      micPoint({
        bounds: { x: 0, y: 0, width: 0, height: 0 },
        children: [
          {
            accessibilityText: 'Dictation',
            bounds: { x: 10, y: 10, width: 0, height: 0 }
          }
        ]
      })
    ).deep.equals(MIC_FALLBACK)
  })

  it('names the wheel’s five rows, Default first', function () {
    expect(wheelLabels()).deep.equals([
      'Default',
      'First name, last initial',
      'First initial, last name',
      'First initial, last initial',
      'Full name'
    ])
  })

  it('writes a read as its $ line and answer', function () {
    expect(logEntry('curl -s "$BASE/x"', 200, '{}')).equals(
      '$ curl -s "$BASE/x"\n200 {}\n\n'
    )
  })

  it('matches a text anywhere in an element, metacharacters and all', function () {
    expect(anywhere('Alex L')).equals('.*Alex L.*')
    expect(anywhere('1. A (L)')).equals('.*1\\. A \\(L\\).*')
    expect(new RegExp(`^${anywhere('1. A (L)')}$`).test('x 1. A (L) y')).equals(
      true
    )
  })

  it('takes the digest out of an ETag', function () {
    expect(etagDigest('"abc"')).equals('abc')
    expect(etagDigest('W/"abc"')).equals('abc')
    expect(etagDigest(null)).equals(undefined)
    expect(etagDigest('""')).equals(undefined)
  })

  it('lists the step keys of a short game', function () {
    expect(stepKeys(2, 2)).deep.equals(['0-0', '0-1', '1-0', '1-1'])
    expect(stepKeys(0, 3)).deep.equals([])
  })

  it('reads the dictation prompts out of the journal', function () {
    const prompt = (id: string, content: unknown): string =>
      JSON.stringify({ tag: 'dictation-prompt', id, index: 1, content })
    const prompts = dictationPrompts([
      { text: `Dec 01 api node[1]: ${prompt('u1', 'Lineup: Alex L.')}` },
      { text: prompt('u1', 'Ball one.') },
      { text: prompt('u2', 'Lineup: Babe R.') },
      { text: JSON.stringify({ tag: 'dictation-exchange', id: 'u1' }) },
      { text: 'dictation-prompt without a record' },
      { text: '{ dictation-prompt, not JSON' },
      { text: prompt('u3', 7) },
      { text: 'GET /health 200' }
    ])
    expect(prompts).deep.equals([
      { id: 'u1', content: 'Lineup: Alex L.' },
      { id: 'u1', content: 'Ball one.' },
      { id: 'u2', content: 'Lineup: Babe R.' }
    ])
    expect(exchangesMentioning(prompts, 'Alex')).deep.equals([
      'Lineup: Alex L.',
      'Ball one.'
    ])
    expect(exchangesMentioning(prompts, 'Nobody')).deep.equals([])
  })
})

import { expect } from 'chai'

import {
  readTextField,
  readTextFields,
  textFieldValue,
  typeInto,
  typeIntoField,
  valueFromHierarchy
} from './typeInto'

describe('valueFromHierarchy', function () {
  it('reads a JSON field value by its identifier', function () {
    const raw = JSON.stringify({
      nodes: [
        { identifier: 'E-mail address', value: 'alex@example.com' },
        { identifier: 'Password', value: '••••' }
      ]
    })
    expect(valueFromHierarchy(raw, 'E-mail address')).equals('alex@example.com')
    expect(valueFromHierarchy(raw, 'Password')).equals('••••')
    expect(valueFromHierarchy(raw, 'Missing')).equals(undefined)
  })

  it('reads an XML field value and decodes it', function () {
    const raw =
      '<XCUIElementTypeTextField name="E-mail address" value="a&amp;b@example.com"/>'
    expect(valueFromHierarchy(raw, 'E-mail address')).equals('a&b@example.com')
  })

  it('reports nothing for a field the hierarchy does not value', function () {
    expect(
      valueFromHierarchy(
        '<XCUIElementTypeTextField name="Password"/>',
        'Password'
      )
    ).equals(undefined)
    expect(valueFromHierarchy('{', 'Password')).equals(undefined)
  })
})

describe('textFieldValue', function () {
  const raw =
    '<XCUIElementTypeStaticText name="Last Name" value="Last Name"/>' +
    '<XCUIElementTypeTextField name="Last Name" value="Lopez &amp; Co"/>' +
    '<XCUIElementTypeStaticText name="Jersey Number" value="Jersey Number"/>' +
    '<XCUIElementTypeTextField name="Jersey Number"/>' +
    '<XCUIElementTypeTextField name=""/>'

  it("reads a text field's value past the static label that shares its name", async function () {
    expect(textFieldValue(raw, 'Last Name')).equals('Lopez & Co')
    expect(textFieldValue(raw, 'Jersey Number')).equals('')
    expect(textFieldValue(raw, 'Absent')).equals(undefined)
    expect(
      textFieldValue(
        JSON.stringify({ nodes: [{ identifier: 'Last Name', value: 'x' }] }),
        'Last Name'
      )
    ).equals('x')
    expect(
      await readTextField({ hierarchyRaw: async () => raw }, 'Last Name')
    ).equals('Lopez & Co')
    expect(await readTextField({}, 'Last Name')).equals(undefined)
    expect(
      await readTextField({ hierarchyRaw: async () => ' ' }, 'Last Name')
    ).equals(undefined)
  })

  it('reads every named text field, or nothing where none is valued', async function () {
    const held = await readTextFields({ hierarchyRaw: async () => raw })
    expect([...(held ?? [])]).deep.equals([
      ['Last Name', 'Lopez & Co'],
      ['Jersey Number', '']
    ])
    expect(
      await readTextFields({ hierarchyRaw: async () => '<hierarchy/>' })
    ).equals(undefined)
    expect(
      await readTextFields({ hierarchyRaw: async () => '{"nodes":[]}' })
    ).equals(undefined)
    expect(await readTextFields({})).equals(undefined)
  })
})

describe('typeInto', function () {
  it('leaves a whole string in place when the field holds it', async function () {
    const calls: string[] = []
    await typeInto(
      {
        tapOn: async () => {
          calls.push('tap')
        },
        eraseText: async () => {
          calls.push('erase')
        },
        inputText: async () => {
          calls.push('type')
        },
        hierarchyRaw: async () =>
          Buffer.from(
            JSON.stringify({
              nodes: [
                { identifier: 'E-mail address', value: 'alex@example.com' }
              ]
            })
          )
      },
      'E-mail address',
      'alex@example.com'
    )
    expect(calls).deep.equals(['tap', 'erase', 'type'])
  })

  it('accepts a secure field that reports one bullet per character', async function () {
    const typed: string[] = []
    await typeInto(
      {
        tapOn: async () => undefined,
        eraseText: async () => undefined,
        inputText: async (value: { text: string }) => {
          typed.push(value.text)
        },
        hierarchyRaw: async () =>
          '<XCUIElementTypeSecureTextField name="Password" value="••"/>'
      },
      'Password',
      'pw'
    )
    expect(typed).deep.equals(['pw'])
  })

  it('types one character at a time when the first try dropped keys', async function () {
    const typed: string[] = []
    let reads = 0
    await typeInto(
      {
        tapOn: async () => undefined,
        eraseText: async () => undefined,
        inputText: async (value: { text: string }) => {
          typed.push(value.text)
        },
        hierarchyRaw: async () => {
          reads++
          const value = reads === 1 ? 'ax' : 'ab'
          return JSON.stringify({
            nodes: [{ identifier: 'E-mail address', value }]
          })
        }
      },
      'E-mail address',
      'ab'
    )
    expect(typed).deep.equals(['ab', 'a', 'b'])
  })

  it('trusts the first try when the field value cannot be read', async function () {
    const typed: string[] = []
    await typeInto(
      {
        tapOn: async () => undefined,
        inputText: async (value: { text: string }) => {
          typed.push(value.text)
        }
      },
      'E-mail address',
      'alex@example.com'
    )
    expect(typed).deep.equals(['alex@example.com'])
  })
})

describe('typeIntoField', function () {
  const FIELD = { id: 'login-email', name: 'E-mail address' }

  it('taps by id when the tree has it, and types once the field holds focus', async function () {
    const calls: unknown[] = []
    let looks = 0
    await typeIntoField(
      {
        // Focus comes a look after the tap, as on a slow Android phone.
        hierarchy: async () => ({
          children: [{ id: 'login-email', focused: looks++ > 1 }]
        }),
        tapOn: async (selector: unknown) => {
          calls.push(['tap', selector])
        },
        eraseText: async () => {
          calls.push(['erase'])
        },
        inputText: async (value: unknown) => {
          calls.push(['type', value])
        }
      },
      FIELD,
      'alex@example.com',
      { focusMs: 1000, anyFocusMs: 1000 }
    )
    expect(calls).deep.equals([
      ['tap', { id: 'login-email' }],
      ['erase'],
      ['type', { text: 'alex@example.com' }]
    ])
  })

  it('taps by label where the build has no id, and reads the value back by label', async function () {
    const typed: unknown[] = []
    const taps: unknown[] = []
    await typeIntoField(
      {
        hierarchy: async () => ({ children: [{ text: 'E-mail address' }] }),
        hierarchyRaw: async () =>
          '<XCUIElementTypeTextField name="E-mail address" value="ab"/>',
        tapOn: async (selector: unknown) => {
          taps.push(selector)
        },
        eraseText: async () => undefined,
        inputText: async (value: { text: string }) => {
          typed.push(value.text)
        }
      },
      FIELD,
      'abc',
      { focusMs: 20, anyFocusMs: 10 }
    )
    expect(taps[0]).deep.equals({ text: 'E-mail address' })
    // Short on the read-back: typed again, a character at a time.
    expect(typed).deep.equals(['abc', 'a', 'b', 'c'])
  })

  it('taps once more when another field keeps focus, then fails without typing', async function () {
    const calls: unknown[] = []
    let taps = 0
    const device = {
      hierarchy: async () => ({
        children: [
          { id: 'login-email', focused: taps < 2 },
          { id: 'login-password', focused: taps >= 2 }
        ]
      }),
      tapOn: async () => {
        taps++
      },
      eraseText: async () => undefined,
      inputText: async (value: unknown) => {
        calls.push(value)
      }
    }
    // The second tap takes.
    await typeIntoField(
      device,
      { id: 'login-password', name: 'Password' },
      'pw',
      { focusMs: 20, anyFocusMs: 10 }
    )
    expect(taps).equals(2)
    expect(calls).deep.equals([{ text: 'pw' }])
    // Neither tap takes.
    const stuck = { ...device, tapOn: async () => undefined }
    taps = 0
    let failure: Error | undefined
    try {
      await typeIntoField(
        stuck,
        { id: 'login-password', name: 'Password' },
        'pw',
        { focusMs: 20, anyFocusMs: 10 }
      )
    } catch (error) {
      failure = error as Error
    }
    expect(failure?.message).matches(/^Password never took focus/)
    expect(calls).has.length(1)
  })
})

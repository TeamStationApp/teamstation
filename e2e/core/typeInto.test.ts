import { expect } from 'chai'

import { markCloudPhone } from './cloudPhone'
import {
  readTextField,
  readTextFields,
  textFieldState,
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
    // The whole string drops a key; one at a time, every key lands.
    let held = ''
    await typeIntoField(
      {
        hierarchy: async () => ({ children: [{ text: 'E-mail address' }] }),
        hierarchyRaw: async () =>
          `<XCUIElementTypeTextField name="E-mail address" value="${held}"/>`,
        tapOn: async (selector: unknown) => {
          taps.push(selector)
        },
        eraseText: async () => {
          held = ''
        },
        inputText: async (value: { text: string }) => {
          typed.push(value.text)
          held += value.text.length > 1 ? value.text.slice(0, -1) : value.text
        }
      },
      FIELD,
      'abc',
      { focusMs: 20, anyFocusMs: 10 }
    )
    expect(taps[0]).deep.equals({ text: 'E-mail address' })
    // Short on the read-back: the first key alone and the rest whole, still
    // short, so typed again a character at a time.
    expect(typed).deep.equals(['abc', 'a', 'bc', 'a', 'b', 'c'])
  })

  it('types the first key alone and the rest whole when the empty field dropped the keys after its first', async function () {
    const typed: string[] = []
    let held = ''
    await typeIntoField(
      {
        hierarchy: async () => ({ children: [{ text: 'E-mail address' }] }),
        hierarchyRaw: async () =>
          `<XCUIElementTypeTextField name="E-mail address" value="${held}"/>`,
        tapOn: async () => undefined,
        eraseText: async () => {
          held = ''
        },
        // The field redraws on its first key and loses the next three.
        inputText: async (value: { text: string }) => {
          typed.push(value.text)
          held +=
            held === '' && value.text.length > 1
              ? value.text.slice(0, 1) + value.text.slice(4)
              : value.text
        }
      },
      FIELD,
      'probe.typing@example.com',
      { focusMs: 20, anyFocusMs: 10 }
    )
    expect(held).equals('probe.typing@example.com')
    expect(typed).deep.equals([
      'probe.typing@example.com',
      'p',
      'robe.typing@example.com'
    ])
  })

  it('types once the field and the keyboard hold still, so no key is lost to the keyboard lifting the view', async function () {
    const typed: string[] = []
    let held = ''
    let looks: number | undefined
    // iOS 27: for three looks after the tap the keyboard is still rising and
    // the field moving up with it; keys typed then keep the first and lose
    // the next three ("e2e+team" read back "eteam").
    const rising = (): boolean => looks != null && looks < 3
    await typeIntoField(
      {
        hierarchy: async () => {
          const up = Math.min(3, looks ?? 0) * 30
          if (looks != null) looks++
          return {
            children: [
              {
                text: 'E-mail address',
                bounds: { x: 10, y: 400 - up, width: 300, height: 40 }
              },
              ...(looks == null
                ? []
                : [
                    {
                      type: 'Keyboard',
                      bounds: { x: 0, y: 800 - up * 3, width: 390, height: 300 }
                    }
                  ])
            ]
          }
        },
        hierarchyRaw: async () =>
          `<XCUIElementTypeTextField name="E-mail address" value="${held}"/>`,
        tapOn: async () => {
          looks ??= 0
        },
        eraseText: async () => {
          held = ''
        },
        inputText: async (value: { text: string }) => {
          typed.push(value.text)
          held += rising()
            ? value.text.slice(0, 1) + value.text.slice(4)
            : value.text
        }
      },
      FIELD,
      'e2e+team@example.com',
      { focusMs: 20, anyFocusMs: 10 }
    )
    expect(held).equals('e2e+team@example.com')
    expect(typed).deep.equals(['e2e+team@example.com'])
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

describe('typeIntoField on a field that never takes text', function () {
  const PASSWORD = { id: 'login-password', name: 'Password' }
  const SECRET = 'pw-123456789'

  /** An iOS field that keeps showing nothing whatever is typed, each key a slow round trip. */
  function deaf(keyMs: number): {
    device: Record<string, any>
    keys: string[]
  } {
    const keys: string[] = []
    return {
      keys,
      device: {
        hierarchy: async () => ({ children: [{ id: 'login-password' }] }),
        hierarchyRaw: async () =>
          '<XCUIElementTypeSecureTextField name="login-password" value=""/>',
        tapOn: async () => undefined,
        eraseText: async () => undefined,
        inputText: async (value: { text: string }) => {
          keys.push(value.text)
          await new Promise(resolve => setTimeout(resolve, keyMs))
        }
      }
    }
  }

  async function failureOf(work: Promise<void>): Promise<Error | undefined> {
    try {
      await work
    } catch (error) {
      return error as Error
    }
    return undefined
  }

  it('gives up on typing one key at a time once its budget is spent', async function () {
    const { device, keys } = deaf(40)
    const started = Date.now()
    const failure = await failureOf(
      typeIntoField(device, PASSWORD, SECRET, {
        focusMs: 20,
        anyFocusMs: 10,
        slowTypingMs: 300
      })
    )
    expect(failure?.message).matches(
      /^Password never took the text typed into it: typing it one key at a time ran past 0[.]3 s, [0-9]+ of 12 keys in$/
    )
    expect(failure?.message).not.contains(SECRET)
    // The whole string once, then fewer than all its keys one at a time.
    expect(keys[0]).equals(SECRET)
    expect(keys.length - 1).lessThan(SECRET.length)
    expect(Date.now() - started).lessThan(2000)
  })

  it('gives up on a key the driver never answers, within the budget', async function () {
    const { device } = deaf(0)
    let keys = 0
    device.inputText = async () => {
      // The whole string returns; the first single key never does.
      if (keys++ > 0) await new Promise(() => undefined)
    }
    const started = Date.now()
    const failure = await failureOf(
      typeIntoField(device, PASSWORD, SECRET, {
        focusMs: 20,
        anyFocusMs: 10,
        slowTypingMs: 200
      })
    )
    expect(failure?.message).matches(/ran past 0[.]2 s, 0 of 12 keys in$/)
    expect(Date.now() - started).lessThan(2000)
  })

  it('fails, naming the field and not the text, when it still reads short after the slow typing', async function () {
    const { device, keys } = deaf(0)
    const failure = await failureOf(
      typeIntoField(device, PASSWORD, SECRET, {
        focusMs: 20,
        anyFocusMs: 10,
        slowTypingMs: 10000
      })
    )
    // The whole string, the first key alone (never shown, so not the rest),
    // then every key.
    expect(keys).length(2 + SECRET.length)
    expect(failure?.message).equals(
      'Password never took the text typed into it: after typing it one key at a time it reads back 0 characters, not the 12 typed'
    )
  })
})

describe('typeIntoField when no keyboard comes up', function () {
  const PASSWORD = { id: 'login-password', name: 'Password' }
  const NO_KEYBOARD =
    'inputText: "g": inputText: no keyboard appeared and no element took keyboard focus within 1s'

  /** A phone whose first `refusals` typings find no keyboard up after the tap. */
  function keyboardless(refusals: number): {
    device: Record<string, any>
    calls: unknown[]
  } {
    const calls: unknown[] = []
    let left = refusals
    const device: Record<string, any> = {
      tapOn: async (selector: unknown) => {
        calls.push(['tap', selector])
      },
      eraseText: async () => {
        calls.push(['erase'])
      },
      inputText: async (value: { text: string }) => {
        calls.push(['type', value.text])
        if (left > 0) {
          left--
          throw new Error(NO_KEYBOARD)
        }
      }
    }
    return { device, calls }
  }
  const TIMING = { focusMs: 20, anyFocusMs: 10 }

  it('taps the field again, erases it and types it all once more', async function () {
    const { device, calls } = keyboardless(1)
    await typeIntoField(device, PASSWORD, 'pw', TIMING)
    expect(calls).deep.equals([
      ['tap', { text: 'Password' }],
      ['erase'],
      ['type', 'pw'],
      ['tap', { text: 'Password' }],
      ['erase'],
      ['type', 'pw']
    ])
  })

  it('fails as before when the keyboard stays away a second time', async function () {
    const { device, calls } = keyboardless(2)
    let failure = ''
    try {
      await typeIntoField(device, PASSWORD, 'pw', TIMING)
    } catch (error) {
      failure = (error as Error).message
    }
    expect(failure).equals(NO_KEYBOARD)
    expect(calls.filter(call => (call as unknown[])[0] === 'tap')).has.length(2)
  })

  it('passes any other typing failure straight through, untried again', async function () {
    const calls: unknown[] = []
    let failure = ''
    try {
      await typeIntoField(
        {
          tapOn: async () => {
            calls.push('tap')
          },
          inputText: async () => {
            throw new Error('LEASE_EXPIRED')
          }
        },
        PASSWORD,
        'pw',
        TIMING
      )
    } catch (error) {
      failure = (error as Error).message
    }
    expect(failure).equals('LEASE_EXPIRED')
    expect(calls).deep.equals(['tap'])
  })
})

describe('typeIntoField under the keyboard', function () {
  const PASSWORD = { id: 'login-password', name: 'Password' }
  const COVERED =
    'tapOn id=login-password: Element found but keyboard is covering it'
  const TIMING = { focusMs: 20, anyFocusMs: 10 }

  /**
   * A phone whose keyboard covers the password field: a tap on it is
   * refused while `covered` says so, and `clears` names the step that
   * takes the keyboard off it.
   */
  function coveredPhone(
    platform: string,
    clears: 'hide' | 'scroll' | 'never'
  ): { device: Record<string, any>; calls: unknown[] } {
    const calls: unknown[] = []
    let covered = true
    const device: Record<string, any> = {
      platformInfo: async () => ({ platform }),
      tapOn: async (selector: unknown) => {
        calls.push(['tap', selector])
        if (covered) throw new Error(COVERED)
      },
      hideKeyboard: async () => {
        calls.push(['hide'])
        if (clears === 'hide') covered = false
      },
      scrollUntilVisible: async (args: unknown) => {
        calls.push(['scroll', args])
        if (clears === 'scroll') covered = false
      },
      eraseText: async () => undefined,
      inputText: async (value: unknown) => {
        calls.push(['type', value])
      }
    }
    return { device, calls }
  }

  it('hides the keyboard on Android and taps the field again', async function () {
    const { device, calls } = coveredPhone('android', 'hide')
    await typeIntoField(device, PASSWORD, 'pw', TIMING)
    expect(calls).deep.equals([
      ['tap', { text: 'Password' }],
      ['hide'],
      ['tap', { text: 'Password' }],
      ['type', { text: 'pw' }]
    ])
  })

  it('taps by id after hiding, where the tree has the id', async function () {
    const { device, calls } = coveredPhone('android', 'hide')
    device.hierarchy = async () => ({
      children: [{ id: 'login-password', focused: true }]
    })
    await typeIntoField(device, PASSWORD, 'pw', TIMING)
    expect(calls.slice(0, 3)).deep.equals([
      ['tap', { id: 'login-password' }],
      ['hide'],
      ['tap', { id: 'login-password' }]
    ])
  })

  it('scrolls the field into view when hiding the keyboard leaves it covered', async function () {
    const { device, calls } = coveredPhone('android', 'scroll')
    device.hierarchy = async () => ({
      children: [{ id: 'login-password', focused: true }]
    })
    await typeIntoField(device, PASSWORD, 'pw', TIMING)
    expect(calls).deep.equals([
      ['tap', { id: 'login-password' }],
      ['hide'],
      ['tap', { id: 'login-password' }],
      [
        'scroll',
        {
          element: { id: 'login-password' },
          direction: 'DOWN',
          timeout: 10000
        }
      ],
      ['tap', { id: 'login-password' }],
      ['type', { text: 'pw' }]
    ])
  })

  it('fails with the first refusal when nothing uncovers the field, typing nothing', async function () {
    const { device, calls } = coveredPhone('android', 'never')
    let failure: Error | undefined
    try {
      await typeIntoField(device, PASSWORD, 'pw', TIMING)
    } catch (error) {
      failure = error as Error
    }
    expect(failure?.message).equals(COVERED)
    expect(calls.filter(call => (call as unknown[])[0] === 'tap')).has.length(3)
    expect(calls.filter(call => (call as unknown[])[0] === 'type')).deep.equals(
      []
    )
  })

  it('never hides the keyboard on iOS, where Return would send the form, and scrolls instead', async function () {
    const { device, calls } = coveredPhone('ios', 'scroll')
    await typeIntoField(device, PASSWORD, 'pw', TIMING)
    expect(calls).not.deep.includes(['hide'])
    expect(calls[calls.length - 1]).deep.equals(['type', { text: 'pw' }])
  })

  it('passes any other tap failure straight through', async function () {
    const { device, calls } = coveredPhone('android', 'hide')
    device.tapOn = async () => {
      throw new Error('Element not found: id login-password')
    }
    let failure: Error | undefined
    try {
      await typeIntoField(device, PASSWORD, 'pw', TIMING)
    } catch (error) {
      failure = error as Error
    }
    expect(failure?.message).equals('Element not found: id login-password')
    expect(calls).deep.equals([])
  })
})

describe('textFieldState', function () {
  it("reads a field's value and the placeholder an empty one shows", function () {
    expect(
      textFieldState(
        '<XCUIElementTypeTextField value="parent@example.com" name="login-email" label="E-mail address" placeholderValue="parent@example.com"/>',
        'login-email'
      )
    ).deep.equals({
      value: 'parent@example.com',
      placeholder: 'parent@example.com'
    })
    expect(
      textFieldState(
        '<XCUIElementTypeSecureTextField name="login-password" placeholderValue=""/>',
        'login-password'
      )
    ).deep.equals({ value: '', placeholder: '' })
    expect(textFieldState('<XCUIElementTypeButton name="x"/>', 'x')).equals(
      undefined
    )
    expect(
      textFieldState(
        JSON.stringify({
          nodes: [{ identifier: 'E-mail address', value: 'a' }]
        }),
        'E-mail address'
      )
    ).deep.equals({ value: 'a' })
  })
})

describe('typeIntoField on a cloud phone', function () {
  const EMAIL = { id: 'login-email', name: 'E-mail address' }
  const ADDRESS = 'e2e+team-example.test-coach@example.tst'
  const PLACEHOLDER = 'parent@example.com'
  const TIMING = {
    focusMs: 20,
    anyFocusMs: 10,
    slowTypingMs: 5000,
    readBackMs: 300
  }

  /**
   * A Device Farm iPhone's e-mail field under maestro-d 3.4.7: eraseText
   * erases nothing, typing appends, `\b` deletes, and `drops` says how
   * many characters each whole string loses, by try.
   */
  function cloudField(
    options: {
      held?: string
      drops?: number[]
      clearsOnFirstKey?: boolean
    } = {}
  ): {
    device: Record<string, any>
    typed: string[]
  } {
    let value = options.held ?? ''
    let tries = 0
    const typed: string[] = []
    const device: Record<string, any> = {
      hierarchy: async () => ({ children: [{ id: EMAIL.id }] }),
      hierarchyRaw: async () =>
        `<XCUIElementTypeTextField value="${value === '' ? PLACEHOLDER : value}" name="login-email" placeholderValue="${PLACEHOLDER}"/>`,
      tapOn: async () => undefined,
      eraseText: async () => undefined,
      inputText: async ({ text }: { text: string }) => {
        typed.push(text)
        if (text !== '' && text.replaceAll('\b', '') === '') {
          value = value.slice(0, Math.max(0, value.length - text.length))
          return
        }
        // A password field redrawn by its first key empties itself, and
        // loses the keys typed with it.
        if (
          options.clearsOnFirstKey === true &&
          value === '' &&
          text.length > 1
        )
          return
        const drop = options.drops?.[tries++] ?? 0
        value += text.slice(0, text.length - drop)
      }
    }
    markCloudPhone(device)
    return { device, typed }
  }

  it('types the whole string once when the field takes it', async function () {
    const { device, typed } = cloudField()
    await typeIntoField(device, EMAIL, ADDRESS, TIMING)
    expect(typed).deep.equals([ADDRESS])
  })

  it('empties a field the driver did not erase before typing', async function () {
    const { device, typed } = cloudField({ held: ADDRESS })
    await typeIntoField(device, EMAIL, ADDRESS, TIMING)
    expect(typed).deep.equals(['\b'.repeat(ADDRESS.length + 8), ADDRESS])
  })

  it('empties a field that read back short, then types its first key alone and the rest whole', async function () {
    const { device, typed } = cloudField({ drops: [2, 0] })
    await typeIntoField(device, EMAIL, ADDRESS, TIMING)
    expect(typed).deep.equals([
      ADDRESS,
      '\b'.repeat(ADDRESS.length - 2 + 8),
      ADDRESS.slice(0, 1),
      ADDRESS.slice(1)
    ])
  })

  it('fills a field that empties itself as its first key redraws it, as a password field does', async function () {
    const { device, typed } = cloudField({ clearsOnFirstKey: true })
    await typeIntoField(device, EMAIL, ADDRESS, TIMING)
    expect(typed).deep.equals([ADDRESS, ADDRESS.slice(0, 1), ADDRESS.slice(1)])
  })

  it('waits for a read-back that lags, without typing again', async function () {
    const { device, typed } = cloudField()
    let reads = 0
    const raw = device.hierarchyRaw as () => Promise<string>
    device.hierarchyRaw = async () => {
      reads++
      // The first reads after typing still show the placeholder.
      return reads <= 3
        ? `<XCUIElementTypeTextField value="${PLACEHOLDER}" name="login-email" placeholderValue="${PLACEHOLDER}"/>`
        : await raw()
    }
    await typeIntoField(device, EMAIL, ADDRESS, TIMING)
    expect(typed).deep.equals([ADDRESS])
    expect(reads).greaterThan(3)
  })

  it('fails within its budget, naming the field and not the text, when every try is short', async function () {
    const { device, typed } = cloudField({ drops: Array(50).fill(3) })
    const started = Date.now()
    let failure: Error | undefined
    try {
      await typeIntoField(device, EMAIL, ADDRESS, {
        ...TIMING,
        slowTypingMs: 300,
        readBackMs: 50
      })
    } catch (error) {
      failure = error as Error
    }
    expect(failure?.message).matches(
      /^E-mail address never took the text typed into it: (typed whole [0-9]+ times, it reads back 36 characters, not the 39 typed|typing it whole again ran past 0[.]3 s, [0-9]+ tries in)$/
    )
    expect(failure?.message).not.contains(ADDRESS)
    // One key alone at most: the first, once.
    expect(typed.filter(text => text.length === 1)).deep.equals([
      ADDRESS.slice(0, 1)
    ])
    expect(Date.now() - started).lessThan(5000)
  })

  it('leaves a phone that is not in the cloud typing one key at a time', async function () {
    const keys: string[] = []
    let reads = 0
    await typeIntoField(
      {
        hierarchy: async () => ({ children: [{ id: EMAIL.id }] }),
        hierarchyRaw: async () =>
          `<XCUIElementTypeTextField value="${reads++ === 0 ? 'ab' : 'abc'}" name="login-email"/>`,
        tapOn: async () => undefined,
        eraseText: async () => undefined,
        inputText: async ({ text }: { text: string }) => {
          keys.push(text)
        }
      },
      EMAIL,
      'abc',
      TIMING
    )
    // The first key alone does not read back as itself, so the rest is
    // never sent whole: one key at a time.
    expect(keys).deep.equals(['abc', 'a', 'a', 'b', 'c'])
  })
})

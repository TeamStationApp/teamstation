import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React from 'react'

import { mount, redraw, unmount } from '../../test/gameFormDom'
import { isLeaving, motionSettled } from '../../test/motionTesting'
import { NewPasswordFields } from './NewPasswordFields'

const fields = (password: string, confirmation = ''): React.ReactElement => (
  <NewPasswordFields
    password={password}
    confirmation={confirmation}
    onPassword={() => undefined}
    onConfirmation={() => undefined}
    gap={8}
  />
)

/** The lines that read `words`, the ones on their way out among them. */
const lines = (words: string): HTMLElement[] =>
  [...document.querySelectorAll<HTMLElement>('div')].filter(
    node => node.childElementCount === 0 && node.textContent === words
  )
const standing = (words: string): number =>
  lines(words).filter(node => !isLeaving(node)).length

describe('the fields for a new password', () => {
  afterEach(unmount)

  it('opens and closes the line under a password that is too long', async () => {
    const line = 'Use at most 1024 UTF-8 bytes.'
    await mount(fields('Passw0rd'))
    expect(lines(line)).length(0)
    await redraw(fields('a'.repeat(1025)))
    expect(standing(line)).equals(1)
    await redraw(fields('Passw0rd'))
    // Drawn until it has closed, and out of reach meanwhile.
    expect(lines(line)).length(1)
    expect(standing(line)).equals(0)
    await motionSettled()
    expect(lines(line)).length(0)
  })

  it('gives way from one match line to the other, and closes with the last letter', async () => {
    const [same, differ] = ['✓ Passwords match', 'Passwords do not match']
    await mount(fields('Passw0rd'))
    expect([lines(same).length, lines(differ).length]).deep.equals([0, 0])
    await redraw(fields('Passw0rd', 'Passw'))
    expect(standing(differ)).equals(1)
    await redraw(fields('Passw0rd', 'Passw0rd'))
    expect(standing(same)).equals(1)
    expect(lines(differ)).length(1)
    expect(standing(differ)).equals(0)
    await motionSettled()
    expect(lines(differ)).length(0)
    await redraw(fields('Passw0rd'))
    expect(standing(same)).equals(0)
    await motionSettled()
    expect(lines(same)).length(0)
  })

  it('says the passwords differ once both fields are typed again', async () => {
    const [same, differ] = ['✓ Passwords match', 'Passwords do not match']
    // Each field cleared and typed a letter at a time, slowly and then fast.
    for (const settles of [true, false]) {
      await mount(fields('Example8', 'Example8'))
      for (const [password, confirmation] of [
        ['', 'Example8'],
        ['a', 'Example8'],
        ['ab', 'Example8'],
        ['abc', 'Example8'],
        ['abc', ''],
        ['abc', 'x'],
        ['abc', 'xy'],
        ['abc', 'xyz']
      ]) {
        await redraw(fields(password, confirmation))
        if (settles) await motionSettled()
      }
      await motionSettled()
      expect([standing(differ), lines(same).length]).deep.equals([1, 0])
      await unmount()
    }
  })

  it('marks a requirement met by a cross-fade of that requirement alone', async () => {
    const spoken = (label: string): string[] =>
      [
        ...document.querySelectorAll<HTMLElement>(`[aria-label^="${label}: "]`)
      ].map(node => node.getAttribute('aria-label')!.slice(label.length + 2))
    await mount(fields('password'))
    expect(spoken('A number')).deep.equals(['Required'])
    const letter = document.querySelector('[aria-label^="A lowercase letter"]')
    await redraw(fields('passw0rd'))
    await motionSettled()
    expect(spoken('A number')).deep.equals(['Complete'])
    expect(document.querySelector('[aria-label^="A lowercase letter"]')).equals(
      letter
    )
    await redraw(fields('passw0rd'.repeat(3)))
    await motionSettled()
    expect(spoken('An uppercase letter')).deep.equals([
      'Not required with 17 or more characters'
    ])
  })
})

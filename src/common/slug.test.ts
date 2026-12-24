import { expect } from 'chai'
import { describe, it } from 'mocha'

import { slugOf } from './slug'

describe('slugOf', () => {
  it('reads a whole slug of each length a base gives', () => {
    for (const slug of [
      'moob-7k2q9xwd',
      'chrs-4f8mz3kt',
      'tigers-p3w8zd',
      'sandiego-4f8m',
      'bob-x9t2m4kq7',
      'b-x9t2m4kq7wz',
      '12u-x9t2m4kq7',
      `${'a'.repeat(30)}-4f8m`
    ])
      expect(slugOf(slug)).equals(slug)
  })

  it('takes any case, the spaces around it and any dash', () => {
    expect(slugOf(' MooB-7K2Q9XWD\n')).equals('moob-7k2q9xwd')
    for (const dash of ['‐', '‑', '‒', '–', '—', '―', '−'])
      expect(slugOf(`moob${dash}7k2q9xwd`), dash).equals('moob-7k2q9xwd')
  })

  it('refuses a suffix one short or one long for its base', () => {
    for (const text of [
      'moob-7k2q9xw',
      'moob-7k2q9xwd2',
      'sandiego-4f8',
      'sandiego-4f8m2',
      'moob-',
      'moob'
    ])
      expect(slugOf(text), text).equals(undefined)
  })

  it('refuses text that could not have been minted', () => {
    for (const text of [
      '',
      '-7k2q9xwd',
      // Neither letter is drawn for a suffix.
      'moob-7k2q9xwl',
      'moob-7k2q9xwo',
      'jean-pierre',
      'moob-7k2q-xwd',
      'moob--7k2q9xw',
      'moo b-7k2q9xwd',
      'josé-7k2q9xwd',
      'see moob-7k2q9xwd',
      `${'a'.repeat(31)}-4f8m`
    ])
      expect(slugOf(text), text).equals(undefined)
  })
})

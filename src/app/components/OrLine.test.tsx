import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React from 'react'

import { mount, unmount } from '../../test/gameFormDom'
import { OrLine } from './OrLine'

describe('the line between two ways to do one thing', function () {
  afterEach(unmount)

  it('says "or" between two hairlines', async function () {
    await mount(<OrLine />)
    const row = document.querySelector('[dir="auto"]')!.parentElement!
    expect(row.children).length(3)
    expect([...row.children].map(node => node.textContent)).deep.equals([
      '',
      'or',
      ''
    ])
    for (const line of [row.children[0], row.children[2]])
      expect(getComputedStyle(line).height).equals('1px')
  })
})

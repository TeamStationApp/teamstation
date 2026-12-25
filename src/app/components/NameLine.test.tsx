import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act, useState } from 'react'

import { copyOf } from '../../test/fadingCopy'
import { mount, settle, unmount } from '../../test/gameFormDom'
import { NameLine } from './NameLine'

describe('a page’s line that says whose it is', () => {
  afterEach(unmount)

  it('keeps its line while the name is read, unheard, and fades the name in', async () => {
    let read: (name: string) => void = () => undefined
    function Host(): React.ReactElement {
      const [name, setName] = useState('')
      read = setName
      return <NameLine name={name} style={{ fontSize: 15 }} />
    }
    await mount(<Host />)
    const lines = (): HTMLElement[] => [
      ...document.querySelectorAll<HTMLElement>('[dir="auto"]')
    ]
    // A space no line drops, so it is as tall as the name's.
    expect(lines().map(line => line.textContent)).deep.equals(['\u00a0'])
    expect(lines()[0].getAttribute('aria-hidden')).equals('true')
    await act(async () => {
      read('Eastside')
    })
    const named = lines().find(line => line.textContent === 'Eastside')!
    expect(named.getAttribute('aria-hidden')).equals(null)
    expect(Number(copyOf(named).view.style.opacity)).below(1)
    await settle(400)
    expect(lines().map(line => line.textContent)).deep.equals(['Eastside'])
  })
})

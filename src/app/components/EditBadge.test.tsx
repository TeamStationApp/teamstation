import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React from 'react'

import { find, mount, unmount } from '../../test/gameFormDom'
import { EditBadge } from './EditBadge'
import { HeroCard } from './HeroCard'

const badges = (): HTMLElement[] => [
  ...document.querySelectorAll<HTMLElement>('[data-testid="edit-badge"]')
]

describe('the pencil on a picture', function () {
  afterEach(unmount)

  it('is a small circle at the corner it is given', async function () {
    await mount(<EditBadge style={{ top: 8, right: 8 }} />)
    const style = getComputedStyle(badges()[0])
    expect([style.position, style.width, style.height]).deep.equals([
      'absolute',
      '24px',
      '24px'
    ])
    expect([style.top, style.right]).deep.equals(['8px', '8px'])
  })

  it('sits at the bottom right of a hero card’s emblem, only when it is edited there', async function () {
    await mount(
      <HeroCard
        name="Bluebirds"
        group={{ kind: 'team', id: 'tem_blue' }}
        onEdit={() => undefined}
      />
    )
    expect(badges()).length(1)
    expect(badges()[0].parentElement).equals(find('Add picture'))
    const style = getComputedStyle(badges()[0])
    expect([style.right, style.bottom]).deep.equals(['-2px', '-2px'])
    await unmount()
    await mount(
      <HeroCard name="Bluebirds" group={{ kind: 'team', id: 'tem_blue' }} />
    )
    expect(badges()).deep.equals([])
  })
})

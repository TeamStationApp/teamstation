import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React from 'react'

import { mount, unmount } from '../../test/gameFormDom'
import { GoogleMark } from './GoogleMark'
import { GOOGLE_MARK_PATHS, GOOGLE_MARK_VIEW_BOX } from './googleMarkPaths'

describe('Google’s G', function () {
  afterEach(unmount)

  it('is drawn in its own four colours, and says nothing', async function () {
    await mount(<GoogleMark />)
    const svg = document.querySelector('svg')!
    expect(svg.getAttribute('viewBox')).equals(GOOGLE_MARK_VIEW_BOX)
    expect(svg.getAttribute('aria-hidden')).equals('true')
    expect(svg.getAttribute('role')).equals(null)
    expect(document.body.textContent).equals('')
    const paths = [...svg.querySelectorAll('path')]
    expect(paths.map(path => path.getAttribute('fill'))).deep.equals(
      GOOGLE_MARK_PATHS.map(path => path.color)
    )
    expect(new Set(GOOGLE_MARK_PATHS.map(path => path.color)).size).equals(4)
  })

  it('is as large as a button’s icon, or as asked', async function () {
    await mount(
      <>
        <GoogleMark />
        <GoogleMark size={2.25} />
      </>
    )
    const [plain, twice] = [...document.querySelectorAll('svg')].map(svg =>
      Number(svg.getAttribute('width'))
    )
    expect(plain).greaterThan(0)
    expect(twice).equals(plain * 2)
  })
})

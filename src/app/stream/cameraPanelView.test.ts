import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { StreamAccess } from '../../common/api'
import {
  type CameraPanelDrawn,
  type CameraPanelKnown,
  cameraPanelView
} from './cameraPanelView'

const access = (patch: Partial<StreamAccess> = {}): StreamAccess => ({
  canFilm: false,
  canRequest: false,
  requested: false,
  teamId: 'tem_1',
  ...patch
})
const FILMS = access({ canFilm: true })
const MAY_ASK = access({ canRequest: true })
const NOTHING: CameraPanelDrawn = { view: 'nothing' }

const known = (patch: Partial<CameraPanelKnown> = {}): CameraPanelKnown => ({
  signedIn: true,
  access: undefined,
  camerasRead: false,
  hasCameras: false,
  hasVideo: false,
  ...patch
})

/** What is drawn after each of these in turn. */
function drawn(...steps: Array<Partial<CameraPanelKnown>>): CameraPanelDrawn[] {
  let last = NOTHING
  return steps.map(step => (last = cameraPanelView(last, known(step))))
}

describe('U22 what the camera panel draws', function () {
  it('draws nothing until it is known who is here and what they may do', function () {
    for (const hasVideo of [false, true]) {
      expect(drawn({ signedIn: null, hasVideo })).deep.equals([NOTHING])
      expect(drawn({ hasVideo })).deep.equals([NOTHING])
    }
  })

  it('says "No videos" to whoever may not film, with what they may do, unless there is a video', function () {
    for (const [step, offered] of [
      [{ signedIn: false }, null],
      // A role the last session had says nothing of this one.
      [{ signedIn: false, access: FILMS, camerasRead: true }, null],
      [{ access: null }, null],
      [{ access: access() }, access()],
      [{ access: MAY_ASK }, MAY_ASK]
    ] as const) {
      const empty = { view: 'empty', access: offered }
      expect(
        drawn(step, { ...step, hasVideo: true }, step),
        JSON.stringify(step)
      ).deep.equals([empty, NOTHING, empty])
    }
  })

  it('keeps "No videos" as it was until the cameras are read', function () {
    const unread = { access: FILMS }
    expect(
      drawn({ access: null }, unread, { ...unread, camerasRead: true })
    ).deep.equals([
      { view: 'empty', access: null },
      { view: 'empty', access: null },
      { view: 'empty', access: FILMS }
    ])
    expect(
      drawn({ access: MAY_ASK }, unread, {
        ...unread,
        camerasRead: true,
        hasCameras: true
      })
    ).deep.equals([
      { view: 'empty', access: MAY_ASK },
      { view: 'empty', access: MAY_ASK },
      { view: 'cameras' }
    ])
  })

  it('keeps nothing when nothing was drawn, or once the game has a video', function () {
    const unread = { access: FILMS }
    expect(drawn(unread)).deep.equals([NOTHING])
    expect(drawn({ ...unread, hasVideo: true })).deep.equals([NOTHING])
    expect(
      drawn({ access: null }, unread, { ...unread, hasVideo: true }, unread)
    ).deep.equals([
      { view: 'empty', access: null },
      { view: 'empty', access: null },
      NOTHING,
      NOTHING
    ])
  })

  it('draws the cameras for a video, a camera or a take, and "No videos" with none', function () {
    const read = { access: FILMS, camerasRead: true }
    expect(
      drawn(
        read,
        { ...read, hasCameras: true },
        { ...read, hasVideo: true },
        { ...read, hasCameras: true, hasVideo: true },
        read
      )
    ).deep.equals([
      { view: 'empty', access: FILMS },
      { view: 'cameras' },
      { view: 'cameras' },
      { view: 'cameras' },
      { view: 'empty', access: FILMS }
    ])
  })

  it('takes the cameras away with the role', function () {
    const read = { access: FILMS, camerasRead: true, hasCameras: true }
    expect(drawn(read, { access: MAY_ASK })[1]).deep.equals({
      view: 'empty',
      access: MAY_ASK
    })
    expect(
      drawn({ ...read, hasVideo: true }, { access: null, hasVideo: true })[1]
    ).deep.equals(NOTHING)
  })
})

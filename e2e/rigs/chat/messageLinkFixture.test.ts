import { expect } from 'chai'
import { describe, it } from 'mocha'

import { BlockedError } from '../../core/result'
import { seedPickerMedia } from './messageLinkFixture'

const PHOTO = { path: '/fixtures/photo.png', width: 640, height: 480 }
const DOCUMENT = '/fixtures/document.pdf'

/** A phone whose `addMedia` takes a picture and answers a document with `document`. */
function phone(document: () => Promise<unknown>): {
  added: string[][]
  addMedia: (options: { files: string[] }) => Promise<unknown>
} {
  const added: string[][] = []
  return {
    added,
    addMedia: async ({ files }) => {
      added.push(files)
      return files[0] === DOCUMENT ? await document() : undefined
    }
  }
}

describe('messageLinkFixture: the composer panel’s picker media', function () {
  it('puts the photo and the document on the phone and answers the pickers', async function () {
    const m = phone(async () => undefined)
    const ios = await seedPickerMedia(m, 'ios', PHOTO, DOCUMENT)
    expect(m.added).deep.equals([[PHOTO.path], [DOCUMENT]])
    expect(ios.documentFolders).deep.equals(['^Browse$', '^Recents$'])
    const android = await seedPickerMedia(m, 'android', PHOTO, DOCUMENT)
    expect(android.documentFolders).deep.equals(['^Show roots$', '^Downloads$'])
    expect(android.libraryWidth).equals(PHOTO.width)
  })

  it('blocks a document Mason will not put on the phone as mason-gap:files-document', async function () {
    const m = phone(
      async () =>
        await Promise.reject(new Error('addMedia: unsupported media type .pdf'))
    )
    const error = await seedPickerMedia(m, 'android', PHOTO, DOCUMENT).catch(
      (caught: unknown) => caught
    )
    expect(error).instanceOf(BlockedError)
    expect((error as Error).message).equals(
      'mason-gap:files-document: needs a document in the phone’s Files (Downloads): maestro-d addMedia puts only pictures and videos on a device'
    )
  })

  it('rethrows any other failure to put the document', async function () {
    const failure = new Error('the phone went away')
    const m = phone(async () => await Promise.reject(failure))
    const error = await seedPickerMedia(m, 'ios', PHOTO, DOCUMENT).catch(
      (caught: unknown) => caught
    )
    expect(error).equals(failure)
  })
})

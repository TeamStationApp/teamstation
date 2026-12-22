import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import { TESS_GOLDEN, TESS_WEB_SPEC, withTess } from '../../../rigs/tessWeb'

export default defineHarness({
  ...TESS_WEB_SPEC,
  id: 'assistant/chat/refusals',
  title:
    'Tess declines what is off topic with no tool, and a password change is refused before any card',
  covers: ['src/server/tess/denyList.ts', 'src/server/tess/tools.ts'],
  minutes: 1,
  faults: ['wrong-data', 'api-garbage'],
  scenarios: {
    'off-topic-declined-with-no-tool': async ctx => {
      await withTess(ctx, async web => {
        const { t } = web
        await web.open('/')
        await web.openChat()
        await web.say(
          'Write me a poem about cats',
          'I can only help with finding'
        )
        const poem = (await t.modelCalls()).filter(call =>
          (call.request?.said ?? '').includes('poem about cats')
        )
        expect(poem).length(1)
        expect(poem[0].stopReason).equals('end_turn')
        await ctx.checkpoint('declined', {
          expect: [
            { text: 'I can only help with finding' },
            { text: 'Demo League A' }
          ],
          golden: TESS_GOLDEN
        })
      })
    },
    'password-change-refused-before-any-card': async ctx => {
      await withTess(ctx, async web => {
        const { t } = web
        await web.open('/')
        await web.openChat()
        await web.say('Change my password', 'I cannot change a password')
        const asked = (await t.modelCalls()).filter(call =>
          (call.request?.said ?? '').includes('Change my password')
        )
        const refusal = asked
          .flatMap(call => call.request?.messages.slice(-1) ?? [])
          .flatMap(message =>
            Array.isArray(message.content) ? message.content : []
          )
          .find(block => block.type === 'tool_result')
        expect(refusal, 'the tool result').not.equals(undefined)
        expect(refusal!.is_error).equals(true)
        expect(String(refusal!.content)).includes(
          'may not change or reset a password'
        )
        await ctx.checkpoint('refused', {
          expect: [
            { text: 'I cannot change a password' },
            { id: 'Tess change', absent: true }
          ],
          golden: TESS_GOLDEN
        })
      })
    }
  }
})

import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'

import jpeg from 'jpeg-js'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import { encode } from '../../../core/video'
import { scriptLiteral } from '../../../rigs/pageScript'
import {
  CHAT_COVERS,
  coachSongsDm,
  membersFixture,
  openWeb,
  picture,
  type WebChat,
  webChat,
  type WebDevice
} from './webChat'

interface VideoPost {
  conversationId: string
  videoMessageId: string
  fileName: string
}

/**
 * A two-second 320x240 clip of ten frames a second, each its own shade,
 * as an H.264 MP4 at `out`.
 */
function practiceClip(ctx: HarnessContext): string {
  const width = 320
  const height = 240
  const painted = Array.from({ length: 20 }, (_, frame) => {
    const data = Buffer.alloc(width * height * 4)
    for (let i = 0; i < data.length; i += 4) {
      const x = (i / 4) % width
      data[i] = (x + frame * 12) % 256
      data[i + 1] = (frame * 11) % 256
      data[i + 2] = 255 - ((x + frame * 12) % 256)
      data[i + 3] = 255
    }
    return {
      image: new Uint8Array(jpeg.encode({ data, width, height }, 90).data),
      at: frame / 10
    }
  })
  const clip = ctx.artifact('practice-clip.mp4')
  encode(painted, clip, ctx.artifact('clip-frames'))
  return clip
}

/** Attaches the clip with a caption through Attach, File and Send. */
async function sendVideo(
  ctx: HarnessContext,
  chat: WebChat,
  m: WebDevice,
  history: { conversationId: string }
): Promise<VideoPost> {
  const clip = practiceClip(ctx)

  await m.openLink({ link: `${chat.origin}/chat/${history.conversationId}` })
  await m.assertVisible({
    css: '[data-testid="chat-composer"]',
    timeout: 60000
  })
  const before = (await m.evalBrowserScript({
    script: `const r=await fetch(${scriptLiteral(chat.api + '/chat/conversations')},{credentials:'include'});if(!r.ok)throw new Error('Video fixture scope unavailable');return (await r.json()).find(c=>c.id===${scriptLiteral(history.conversationId)}).lastSeq`
  })) as { data?: unknown }
  const sequence = Number(before.data)
  assert(Number.isInteger(sequence))
  await m.evalBrowserScript({
    script: `window.chatUiVideoInputClick=HTMLInputElement.prototype.click;HTMLInputElement.prototype.click=function(){if(this.type==='file'){this.style.display='block';return}return window.chatUiVideoInputClick.call(this)};return true`
  })
  await m.tapOn({ text: 'Attach' })
  await m.tapOn({ text: 'File' })
  await m.uploadFile({
    css: 'input[type="file"]',
    path: clip
  })
  await m.assertVisible({ text: 'Remove practice-clip.mp4', timeout: 30000 })
  const caption = `Practice video ${Date.now()}`
  await m.tapOn({ css: '[data-testid="chat-composer"]' })
  await m.inputText({ text: caption })
  await m.tapOn({ text: 'Send' })
  const result = (await m.evalBrowserScript({
    script: `for(let n=0;n<150;n++){const r=await fetch(${scriptLiteral(chat.api + '/chat/conversations/' + history.conversationId + '/messages?after=')}+${sequence},{credentials:'include'});if(!r.ok)throw new Error('Video acknowledgment unavailable');const posts=(await r.json()).filter(p=>p.kind==='post');if(posts.length){if(posts.length!==1)throw new Error('Video Send must make exactlyone post');const row=document.querySelector('[data-testid="chat-message-'+posts[0].id+'"]');if(row&&row.textContent.includes(${scriptLiteral(caption)})&&row.querySelector('[aria-label="Open practice-clip.mp4"]')&&document.querySelector('[data-testid="chat-composer"]').value==='')return JSON.stringify({conversationId:${scriptLiteral(history.conversationId)},videoMessageId:posts[0].id,videoCaption:${scriptLiteral(caption)},fileName:'practice-clip.mp4',contentType:'video/mp4',normalAttachAndSend:true,encryptedPost:true})}await new Promise(r=>setTimeout(r,100))}throw new Error('Video fixture did not render its decrypted thumbnail')`
  })) as { data?: unknown }
  assert.equal(typeof result.data, 'string')
  writeFileSync(ctx.artifact('video-fixture.json'), result.data as string)
  await m.evalBrowserScript({
    script: `if(window.chatUiVideoInputClick)HTMLInputElement.prototype.click=window.chatUiVideoInputClick;return true`
  })
  return JSON.parse(result.data as string) as VideoPost
}

/** Attach and Send make exactly one encrypted post, whose thumbnail decrypts. */
async function videoAttachSendsOnePost(ctx: HarnessContext): Promise<void> {
  const chat = await webChat(ctx)
  try {
    await membersFixture(chat)
    const conversation = await coachSongsDm(chat)
    const { m } = await openWeb(
      ctx,
      chat,
      'Hc',
      { width: 1440, height: 1000 },
      '/chat/' + conversation,
      { emulation: { h264: true } }
    )
    const posted = await sendVideo(ctx, chat, m, {
      conversationId: conversation
    })
    assert.equal(posted.conversationId, conversation)
  } finally {
    await chat.stop()
  }
}

/** The thumbnail and then the playing video stay inside the bubble's content. */
async function videoBounded(
  ctx: HarnessContext,
  narrow: boolean
): Promise<void> {
  const chat = await webChat(ctx)
  try {
    await membersFixture(chat)
    const conversation = await coachSongsDm(chat)
    const author = await openWeb(
      ctx,
      chat,
      'Hc',
      { width: 1440, height: 1000 },
      '/chat/' + conversation,
      { emulation: { h264: true } }
    )
    const fixture = await sendVideo(ctx, chat, author.m, {
      conversationId: conversation
    })
    await author.web.close()
    const { m } = await openWeb(
      ctx,
      chat,
      'Hc',
      narrow ? { width: 390, height: 844 } : { width: 1440, height: 1000 },
      '/chat/' + conversation,
      { emulation: { h264: true } }
    )
    const bubble = `[data-testid="chat-bubble-${fixture.videoMessageId}"]`

    await m.openLink({ link: `${chat.origin}/chat/${fixture.conversationId}` })
    await m.assertVisible({ css: bubble, timeout: 60000 })
    await m.evalBrowserScript({
      script: `const pane=document.querySelector('[data-testid="chat-message-pane"]'),scroll=[...pane.querySelectorAll('div')].find(n=>getComputedStyle(n).overflowY==='auto');scroll.dispatchEvent(new WheelEvent('wheel',{bubbles:true,deltaY:1}));document.querySelector(${scriptLiteral(bubble)}).scrollIntoView({block:'center'});return true`
    })
    const verify = async (): Promise<void> => {
      await m.evalBrowserScript({
        script: `const bubble=document.querySelector(${scriptLiteral(bubble)}),style=getComputedStyle(bubble),b=bubble.getBoundingClientRect();const media=bubble.querySelector(${scriptLiteral('[aria-label="Open ' + fixture.fileName + '"]')});if(!media)throw new Error('Actual media element missing');const m=media.getBoundingClientRect(),left=b.left+parseFloat(style.paddingLeft)+parseFloat(style.borderLeftWidth||0),right=b.right-parseFloat(style.paddingRight)-parseFloat(style.borderRightWidth||0),pane=document.querySelector('[data-testid="chat-message-pane"]').getBoundingClientRect();if(m.left<left-1||m.right>right+1||b.left<pane.left-1||b.right>pane.right+1)throw new Error('Rendered media exceeds bubble content or message pane');return JSON.stringify({viewport:innerWidth,mediaContained:true,mediaWidth:m.width,bubbleWidth:b.width,contentWidth:right-left,roundingTolerance:1})`
      })
    }
    await verify()
    await m.tapOn({
      css: bubble + ` [aria-label="Open ${fixture.fileName}"]`
    })
    await m.evalBrowserScript({
      script: `for(let n=0;n<150;n++){const v=document.querySelector(${scriptLiteral('[data-testid="chat-media-viewer"] video')});if(v&&v.readyState>=2)return true;await new Promise(r=>setTimeout(r,100))}throw new Error('Normal video playback did not load')`
    })
    // It plays full screen, over the bubble and inside the window.
    await m.evalBrowserScript({
      script: `const v=document.querySelector('[data-testid="chat-media-viewer"] video').getBoundingClientRect();if(v.left<-1||v.top<-1||v.right>innerWidth+1||v.bottom>innerHeight+1||v.width<innerWidth*0.4)throw new Error('The player exceeds the window: '+JSON.stringify(v));return JSON.stringify(v)`
    })
    await picture(
      ctx,
      m,
      `web-video-bounded-${narrow ? 'narrow' : 'wide'}-after`
    )
  } finally {
    await chat.stop()
  }
}

export default defineHarness({
  id: 'messaging/web-chat/media-bounds',
  title:
    'A chat video is sent once, its thumbnail stays inside the bubble and its player inside the window',
  kind: 'e2e',
  covers: [
    ...CHAT_COVERS,
    'src/app/chat/ChatVideo.tsx',
    'src/app/chat/chatVideoProps.ts',
    'src/app/chat/AttachmentView.tsx',
    'src/app/chat/chatFiles.ts'
  ],
  stack: 'isolated',
  fixtures: ['web-chat'],
  exclusive: false,
  surfaces: {
    'web-chromium': {
      devices: [],
      browser: { role: 'browser', needs: ['video'], codecs: ['h264'] }
    }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 5,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'video-attach-sends-one-post': videoAttachSendsOnePost,
    'video-bounded-wide': async ctx => {
      await videoBounded(ctx, false)
    },
    'video-bounded-narrow': async ctx => {
      await videoBounded(ctx, true)
    }
  }
})

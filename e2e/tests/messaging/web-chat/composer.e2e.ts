import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import { scriptLiteral } from '../../../rigs/pageScript'
import {
  CHAT_COVERS,
  coachSongsDm,
  membersFixture,
  openWeb,
  picture,
  WEB_SURFACE,
  webChat
} from './webChat'

/**
 * A file dragged over the composer's nested children shows exactly one
 * overlay; dropped, it is prepared and nothing is sent. With `keyboard`, in
 * a separate conversation, Shift+Enter adds a line and Enter sends once.
 */
async function fileDropAndKeyboard(
  ctx: HarnessContext,
  keyboard: boolean
): Promise<void> {
  const chat = await webChat(ctx)
  try {
    const fixture = await membersFixture(chat)
    const test = await coachSongsDm(chat)
    const marker = `Desktop keyboard probe ${Date.now().toString(36)}`
    const conversation = keyboard ? test : fixture.conversationId
    if (keyboard)
      assert.notEqual(
        conversation,
        fixture.conversationId,
        'Keyboard sends require a separate synthetic test conversation'
      )
    const listed = `const response=await fetch(${scriptLiteral(chat.api + '/chat/conversations')},{credentials:'include'});const chat=(await response.json()).find(chat=>chat.id===${scriptLiteral(conversation)});if(!chat)throw new Error('Synthetic conversation unavailable');`
    const { m } = await openWeb(
      ctx,
      chat,
      'Hc',
      { width: 1440, height: 1000 },
      '/chat/' + conversation
    )

    await m.openLink({ link: chat.origin + '/chat/' + conversation })
    await m.assertVisible({ text: 'Message', timeout: 60000 })
    await m.evalBrowserScript({
      script: `${listed}window.chatUiDropSeq=chat.lastSeq;const pane=document.querySelector('[data-testid="chat-drop-target"]');const transfer=new DataTransfer();transfer.items.add(new File(['Practice notes'],'notes.txt',{type:'text/plain'}));window.chatUiDropTransfer=transfer;pane.dispatchEvent(new DragEvent('dragenter',{bubbles:true,cancelable:true,dataTransfer:transfer}));const input=document.querySelector('[data-testid="chat-composer"]');input.dispatchEvent(new DragEvent('dragenter',{bubbles:true,cancelable:true,dataTransfer:transfer}));pane.dispatchEvent(new DragEvent('dragleave',{bubbles:true,cancelable:true,dataTransfer:transfer,relatedTarget:input}));return true;`
    })
    await m.assertVisible({ text: 'Attaching file to chat' })
    if (!keyboard) await picture(ctx, m, 'desktop-file-drop-after')
    await m.evalBrowserScript({
      script: `const pane=document.querySelector('[data-testid="chat-drop-target"]');const event=new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:window.chatUiDropTransfer});pane.dispatchEvent(event);if(!event.defaultPrevented)throw new Error('File drop could navigate');return JSON.stringify({fileNavigationPrevented:true});`
    })
    await m.assertVisible({ text: 'Remove notes.txt', timeout: 30000 })
    await m.evalBrowserScript({
      script: `${listed}if(chat.lastSeq!==window.chatUiDropSeq)throw new Error('File drop sent automatically');for(const until=Date.now()+1000;document.querySelector('[data-testid="chat-drop-overlay"]')&&Date.now()<until;)await new Promise(r=>setTimeout(r,50));if(document.querySelector('[data-testid="chat-drop-overlay"]'))throw new Error('Drop overlay did not clear');return JSON.stringify({preparedChip:true,noAutomaticSend:true,overlayCleared:true});`
    })
    await m.tapOn({ text: 'Remove notes.txt' })
    if (keyboard) {
      await m.tapOn({ css: '[data-testid="chat-composer"]' })
      await m.inputText({ text: marker })
      await m.pressKey({ key: 'Shift+Enter' })
      await m.inputText({ text: 'Second line' })
      await m.evalBrowserScript({
        script: `const input=document.querySelector('[data-testid="chat-composer"]');if(input.value!==${scriptLiteral(marker + '\nSecond line')})throw new Error('Shift+Enter lost multiline text');return JSON.stringify({shiftEnterNewline:true});`
      })
      await m.pressKey({ key: 'Enter' })
      await m.evalBrowserScript({
        script: `const marker=${scriptLiteral(marker)};for(let attempt=0;attempt<200;attempt++){const rows=[...document.querySelectorAll('[data-testid^="chat-message-msg_"]')].filter(row=>row.getAttribute('data-testid')!=='chat-message-pane' && row.innerText.includes(marker));if(rows.length>1)throw new Error('Duplicate unique message bubbles');if(rows.length===1){await new Promise(resolve=>setTimeout(resolve,500));return true}await new Promise(resolve=>setTimeout(resolve,50))}throw new Error('Unique posted message bubble did not arrive');`
      })
      await m.evalBrowserScript({
        script: `
            if (!Number.isSafeInteger(window.chatUiDropSeq)) throw new Error('Missing sequence before desktop Enter');
            const url = new URL(${scriptLiteral(chat.api + '/chat/conversations/' + conversation + '/messages')}, location.href);
            url.searchParams.set('after', String(window.chatUiDropSeq));
            const response = await fetch(url, {credentials: 'include'});
            if (!response.ok) throw new Error('Cannot verify posts after desktop Enter');
            const posts = (await response.json()).filter(row => row.kind === 'post');
            if (posts.length !== 1) throw new Error('Enter created ' + posts.length + ' posts');
            if (document.querySelector('[data-testid="chat-composer"]').value !== '') throw new Error('Successful send did not clear draft');
            const markerRows = [...document.querySelectorAll('[data-testid^="chat-message-msg_"]')].filter(row => row.innerText.includes(${scriptLiteral(marker)}));
            if (markerRows.length !== 1 || markerRows[0].getAttribute('data-testid') !== 'chat-message-' + posts[0].id)
              throw new Error('The unique keyboard marker must appear in the posted message exactly once');
            return JSON.stringify({enterSentExactlyOnce: true, uniqueMarkerBubbleCount: markerRows.length, draftCleared: true});
          `
      })
    }
  } finally {
    await chat.stop()
  }
}

/**
 * File limits are checked from the files' metadata before any byte is read,
 * a file still being prepared blocks both ways to send, a caption with two
 * files is sealed (no plaintext on the wire), composition and a rapid
 * button-and-key press send once, and the peer decrypts each file's bytes.
 */
async function attachmentLimitsAndDelivery(ctx: HarnessContext): Promise<void> {
  const chat = await webChat(ctx)
  try {
    const fixture = await membersFixture(chat)
    const conversation = await coachSongsDm(chat)
    assert.notEqual(conversation, fixture.conversationId)
    const { m } = await openWeb(
      ctx,
      chat,
      'Hc',
      { width: 1440, height: 1000 },
      '/chat/' + conversation
    )
    const marker = 'Attachment delivery probe ' + Date.now().toString(36)
    const messagesUrl = JSON.stringify(
      chat.api + '/chat/conversations/' + conversation + '/messages'
    )
    // A full conversation returns a bounded newest page. Count from the last original
    // sequence observed before this test so adding a post cannot evict one from the count.
    const posts = `const raw=await(await fetch(${messagesUrl}+'?after='+window.chatUiComposeAfter,{credentials:'include'})).json();const count=raw.filter(x=>x.kind==='post').length;`
    const committed = (expected: number): string => `
    const expected = window.chatUiComposePosts + ${expected};
    let raw, count;
    for (let tries = 0; tries < 100; tries++) {
      const response = await fetch(${messagesUrl} + '?after=' + window.chatUiComposeAfter, { credentials:'include' });
      if (!response.ok) throw Error('Message read failed: ' + response.status);
      raw = await response.json();
      count = raw.filter(row => row.kind === 'post').length;
      if (count >= expected) break;
      await new Promise(done => setTimeout(done, 100));
    }
    if (count !== expected) throw Error('Expected '+expected+' new posts, received '+count);
  `
    const drop = `const target=document.querySelector('[data-testid="chat-drop-target"]');function drop(files){const data=new DataTransfer();for(const file of files)data.items.add(file);const event=new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:data});target.dispatchEvent(event);if(!event.defaultPrevented)throw new Error('File navigation not prevented');}`
    await m.openLink({ link: chat.origin + '/chat/' + conversation })
    await m.assertVisible({ text: 'Message', timeout: 60000 })
    await m.evalBrowserScript({
      script: `const conversations=await(await fetch(${scriptLiteral(chat.api + '/chat/conversations')},{credentials:'include'})).json();window.chatUiComposeAfter=conversations.find(row=>row.id===${scriptLiteral(conversation)}).lastSeq;${posts}window.chatUiComposePosts=count;window.chatUiByteReads=[];const original=File.prototype.arrayBuffer;window.chatUiOriginalRead=original;File.prototype.arrayBuffer=function(){window.chatUiByteReads.push(this.name);if(this.name==='slow.txt')return new Promise(resolve=>{window.chatUiReleaseRead=async()=>resolve(await original.call(this))});if(this.name==='bad.txt')return Promise.reject(new Error('Synthetic file read failure'));return original.call(this)};return true`
    })
    await m.evalBrowserScript({
      script: `${drop}drop(Array.from({length:11},(_,i)=>new File(['Practice notes'],'count-'+i+'.txt',{type:'text/plain'})));return true`
    })
    await m.assertVisible({
      text: 'A message can include up to 10 attachments.'
    })
    await m.evalBrowserScript({
      script: `if(window.chatUiByteReads.length)throw new Error('Count failure read file bytes');return true`
    })
    await m.evalBrowserScript({
      script: `${drop}drop([new File([new Uint8Array(100*1024*1024+1)],'oversize.bin')]);return true`
    })
    await m.assertVisible({
      text: 'oversize.bin is too large: files can be at most 100 MB.'
    })
    await m.evalBrowserScript({
      script: `if(window.chatUiByteReads.length)throw new Error('Size failure read file bytes');return true`
    })
    await m.evalBrowserScript({
      script: `${drop}drop([new File(['Practice notes'],'bad.txt',{type:'text/plain'})]);return true`
    })
    await m.assertVisible({ text: 'That attachment could not be opened.' })
    await m.tapOn({ css: '[data-testid="chat-composer"]' })
    await m.inputText({ text: marker })
    await m.assertVisible({ text: 'Send' })
    await m.evalBrowserScript({
      script: `${drop}drop([new File(['Practice notes'],'slow.txt',{type:'text/plain'})]);await new Promise(r=>setTimeout(r,100));const send=document.querySelector('[aria-label="Send"]');if(send.getAttribute('aria-disabled')!=='true'&&!send.disabled)throw new Error('Send allowed during preparation');document.querySelector('[data-testid="chat-composer"]').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));send.click();${posts}if(count!==window.chatUiComposePosts)throw new Error('Preparation sent a post');await window.chatUiReleaseRead();return true`
    })
    await m.assertVisible({ text: 'Remove slow.txt' })
    await m.tapOn({ text: 'Remove slow.txt' })
    await m.evalBrowserScript({
      script: `${drop}drop([new File(['Practice notes'],'notes.txt',{type:'text/plain'}),new File(['Bring a glove'],'lineup.txt',{type:'text/plain'})]);return true`
    })
    await m.assertVisible({ text: 'Remove notes.txt' })
    await m.assertVisible({ text: 'Remove lineup.txt' })
    await m.tapOn({ text: 'Send' })
    await m.assertVisible({ text: marker, timeout: 60000 })
    await m.assertVisible({
      css: '[data-testid="chat-composer"]:placeholder-shown',
      timeout: 10000
    })
    await m.evalBrowserScript({
      script: `${committed(1)}if(document.querySelector('[data-testid="chat-composer"]').value!=='')throw new Error('Submitted caption not cleared');const wire=JSON.stringify(raw);if(wire.includes(${scriptLiteral(marker)})||wire.includes('notes.txt')||wire.includes('Bring a glove'))throw new Error('Plaintext canary entered message API wire');return JSON.stringify({captionAndTwoFiles:true,postCountDelta:1,ciphertextWireCanaryAbsent:true})`
    })
    await m.tapOn({ css: '[data-testid="chat-composer"]' })
    await m.inputText({ text: 'Composition probe ' + marker })
    await m.evalBrowserScript({
      script: `const input=document.querySelector('[data-testid="chat-composer"]');input.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',isComposing:true,bubbles:true,cancelable:true}));input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',keyCode:229,bubbles:true,cancelable:true}));await new Promise(r=>setTimeout(r,250));${posts}if(count!==window.chatUiComposePosts+1)throw new Error('Composition confirmation sent');input.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true}));input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',repeat:true,bubbles:true,cancelable:true}));await new Promise(r=>setTimeout(r,100));return true`
    })
    await m.evalBrowserScript({
      script: `const input=document.querySelector('[data-testid="chat-composer"]');document.querySelector('[aria-label="Send"]').click();input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));return true`
    })
    await m.evalBrowserScript({
      script: `${committed(2)}File.prototype.arrayBuffer=window.chatUiOriginalRead;return JSON.stringify({compositionQuiet:true,rapidButtonKeyExactlyOne:true})`
    })
    // The recipient opens the conversation after the author has finished.
    const { m: peer } = await openWeb(
      ctx,
      chat,
      'Hs',
      { width: 390, height: 844 },
      '/chat/' + conversation
    )
    await peer.openLink({ link: chat.origin + '/chat/' + conversation })
    await peer.assertVisible({ text: 'Message', timeout: 60000 })
    await peer.assertVisible({ text: marker, timeout: 60000 })
    await peer.evalBrowserScript({
      script: `window.chatUiOriginalObjectURL=URL.createObjectURL;URL.createObjectURL=function(blob){window.chatUiDecodedBlob=blob;return window.chatUiOriginalObjectURL.call(URL,blob)};return true`
    })
    const { data: rowId } = (await peer.evalBrowserScript({
      script: `const rows=Array.from(document.querySelectorAll('[data-testid^="chat-message-msg_"]'));const row=rows.find(el=>el.textContent.includes(${scriptLiteral(marker)}));return row?.getAttribute('data-testid')`
    })) as { data?: unknown }
    assert(
      typeof rowId === 'string' &&
        /^chat-message-msg_[A-Za-z0-9_-]+$/.test(rowId)
    )
    for (const [file, bytes] of [
      ['notes.txt', 'Practice notes'],
      ['lineup.txt', 'Bring a glove']
    ]) {
      await peer.tapOn({
        css: '[data-testid="' + rowId + '"] [aria-label="Save ' + file + '"]',
        timeout: 15000
      })
      await peer.evalBrowserScript({
        script: `for(let n=0;n<100;n++){if(window.chatUiDecodedBlob){const text=await window.chatUiDecodedBlob.text();if(text!==${scriptLiteral(bytes)})throw new Error('Peer decrypted file bytes differ');window.chatUiDecodedBlob=undefined;return JSON.stringify({file:${scriptLiteral(file)},peerDecryptedExactBytes:true})}await new Promise(r=>setTimeout(r,50))}throw new Error('Peer file was not decrypted')`
      })
    }
    await peer.assertVisible({
      text: 'Composition probe ' + marker,
      timeout: 60000
    })
  } finally {
    await chat.stop()
  }
}

/**
 * Attach, then File, opens the picker, whose chosen file is prepared and
 * not sent; cancelling the picker releases the send guard with the draft
 * kept, and Enter then sends once.
 */
async function pickerUploadAndCancel(ctx: HarnessContext): Promise<void> {
  const chat = await webChat(ctx)
  try {
    await membersFixture(chat)
    const test = await coachSongsDm(chat)
    const pickFile = ctx.artifact('picker-notes.txt')
    writeFileSync(pickFile, 'Owned synthetic practice notes')
    const { m } = await openWeb(
      ctx,
      chat,
      'Hc',
      { width: 1440, height: 1000 },
      '/chat/' + test
    )

    await m.openLink({
      link: chat.origin + '/chat/' + test
    })
    await m.assertVisible({ text: 'Message', timeout: 60000 })
    await m.evalBrowserScript({
      script: `window.chatUiInputClick=HTMLInputElement.prototype.click;HTMLInputElement.prototype.click=function(){if(this.type==='file'){this.style.display='block';this.style.width='200px';this.style.height='30px';return}return window.chatUiInputClick.call(this)};return true`
    })
    await m.tapOn({ text: 'Attach' })
    await m.tapOn({ text: 'File' })
    await m.uploadFile({
      css: 'input[type="file"]',
      path: pickFile
    })
    await m.assertVisible({ text: 'Remove picker-notes.txt', timeout: 30000 })
    await m.tapOn({ text: 'Remove picker-notes.txt' })
    const marker = 'Picker cancel guard probe ' + Date.now().toString(36)
    await m.tapOn({ css: '[data-testid="chat-composer"]' })
    await m.inputText({ text: marker })
    await m.tapOn({ text: 'Attach' })
    await m.tapOn({ text: 'File' })
    await m.evalBrowserScript({
      script: `const picker=document.querySelector('input[type="file"]');if(!picker)throw new Error('Pending picker input absent');const send=document.querySelector('[aria-label="Send"]');if(send.getAttribute('aria-disabled')!=='true'&&!send.disabled)throw new Error('Send allowed while picker pending');picker.dispatchEvent(new Event('cancel'));for(let n=0;n<50;n++){await new Promise(r=>setTimeout(r,50));if(!document.querySelector('input[type="file"]')&&send.getAttribute('aria-disabled')!=='true'&&!send.disabled){if(document.querySelector('[data-testid="chat-composer"]').value!==${scriptLiteral(marker)})throw new Error('Cancel lost draft');return JSON.stringify({modernBrowserCancelReleasedPreparation:true,draftPreserved:true})}}throw new Error('Picker cancel left preparation blocked')`
    })
    await m.tapOn({ css: '[data-testid="chat-composer"]' })
    await m.pressKey({ key: 'Enter' })
    await m.evalBrowserScript({
      script: `for(let n=0;n<100;n++){const rows=[...document.querySelectorAll('[data-testid^="chat-message-msg_"]')].filter(x=>x.getAttribute('data-testid')!=='chat-message-pane'&&x.innerText.includes(${scriptLiteral(marker)}));if(rows.length===1&&document.querySelector('[data-testid="chat-composer"]').value==='')return JSON.stringify({realEnterAfterCancelSentOnce:true});await new Promise(r=>setTimeout(r,50))}throw new Error('Send guard did not release after picker cancel')`
    })
    await m.evalBrowserScript({
      script: `HTMLInputElement.prototype.click=window.chatUiInputClick;return true`
    })
  } finally {
    await chat.stop()
  }
}

export default defineHarness({
  id: 'messaging/web-chat/composer',
  title:
    'The chat composer’s file drop, picker, limits and send guards, and the peer’s decrypted files',
  kind: 'e2e',
  covers: [
    ...CHAT_COVERS,
    'src/app/chat/Composer.tsx',
    'src/app/chat/ChatDropTarget.tsx',
    'src/app/chat/chatComposeModel.ts',
    'src/app/chat/chatFiles.ts',
    'src/app/chat/chatFileTypes.ts',
    'src/app/chat/AttachmentView.tsx'
  ],
  stack: 'isolated',
  fixtures: ['web-chat'],
  exclusive: false,
  surfaces: WEB_SURFACE,
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 6,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'file-drop-prepares-without-sending': async ctx => {
      await fileDropAndKeyboard(ctx, false)
    },
    'enter-sends-once-shift-enter-newline': async ctx => {
      await fileDropAndKeyboard(ctx, true)
    },
    'attachment-limits-and-delivery': attachmentLimitsAndDelivery,
    'picker-upload-and-cancel': pickerUploadAndCancel
  }
})

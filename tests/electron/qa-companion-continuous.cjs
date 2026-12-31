const qa=require('./qa-runtime.cjs');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
(async()=>{
 const root=path.resolve(__dirname,'..','..'),env={...process.env};
 const main=path.join(__dirname,'qa-companion-continuous-main.cjs');
 const app=await qa.launch(main,{cwd:root,env});
 const run=script=>app.evaluate((_e,code)=>global.qa.windows.chat.webContents.executeJavaScript(code),script);
 const errors=[];
 try{
  let page;for(let n=0;n<100;n++){page=app.windows().find(p=>p.url().endsWith('/index.html'));if(page)break;await new Promise(r=>setTimeout(r,100))}assert(page);
  page.on('pageerror',e=>errors.push(e.message));await page.locator('.sh-layout').waitFor({state:'attached'});
  const m=await app.evaluate(()=>global.qa.seed());
  await page.getByRole('button',{name:'视频口语',exact:true}).click();await page.getByRole('button',{name:/QA 视频陪练/}).click();await page.getByRole('button',{name:'精听',exact:true}).click();
  await page.getByRole('button',{name:'开启语音陪练',exact:true}).click();await page.getByRole('button',{name:'暂停语音聊天',exact:true}).waitFor({timeout:90000});
  const id=await app.evaluate(()=>global.qa.state.session.id),loads=await app.evaluate(()=>global.qaChatLoads());
  const initial=await run('window.sent[0]');for(const s of m.sentences)assert(initial.includes(s.text));
  await run("window.qaOriginal=window.qaStream;window.qaUtterance('Before navigating')");await page.getByText('I heard: Before navigating',{exact:true}).waitFor();
  await page.getByRole('button',{name:/下一句/}).click();await page.waitForFunction(()=>document.querySelector('.vt-companion-source').textContent.includes('第 2 句'));
  await page.getByRole('button',{name:'暂停语音聊天',exact:true}).waitFor();
  assert.equal(await run('voiceStarts'),1);assert.equal(await run('voiceStops'),0);assert(await run('qaOriginal===qaStream'));assert(!await run('ownMuted'));
  const sent=await run('window.sent');assert.equal(sent.length,2);assert.match(sent[1],/接下来进行到第 2 句/);assert(!sent[1].includes(m.sentences[1].text));
  await run("window.qaUtterance('After navigating')");await page.getByText('I heard: After navigating',{exact:true}).waitFor();
  assert(await page.locator('.vt-companion-transcript').getByText('I heard: Before navigating',{exact:true}).count());
  const overlay=app.windows().find(p=>p.url().includes('overlay.html'));assert(overlay);overlay.on('pageerror',e=>errors.push(e.message));await overlay.getByText('navigating',{exact:true}).last().waitFor();
  await page.getByRole('button',{name:'播放原声',exact:true}).click();await page.getByRole('button',{name:'继续语音聊天',exact:true}).waitFor();
  assert(await run('[...qaStream.getAudioTracks(),...qaClones].every(t=>!t.enabled)'));assert(await app.evaluate(()=>global.qa.windows.chat.webContents.isAudioMuted()));
  await page.getByRole('button',{name:/上一句/}).click();await page.waitForFunction(()=>document.querySelector('.vt-companion-source').textContent.includes('第 1 句'));
  await page.getByRole('button',{name:'继续语音聊天',exact:true}).waitFor();assert.equal(await run('voiceStarts'),1);assert(await run('[...qaStream.getAudioTracks(),...qaClones].every(t=>!t.enabled)'));
  await overlay.evaluate(()=>window.speaksub.updateSubtitle({locked:true}));await overlay.getByRole('button',{name:'继续语音聊天',exact:true}).click();await page.getByRole('button',{name:'暂停语音聊天',exact:true}).waitFor();
  assert(await run('[...qaStream.getAudioTracks(),...qaClones].every(t=>t.enabled)'));assert(!await app.evaluate(()=>global.qa.windows.chat.webContents.isAudioMuted()));
  // Provider mute that refuses to clear must leave the UI paused, not claim a working mic.
  await run('window.failMic=true');await page.getByRole('button',{name:/下一句/}).click();await page.getByRole('button',{name:'重试开启语音',exact:true}).waitFor({timeout:15000});
  const acknowledged=await run('window.sent.length');await run('window.failMic=false');await page.getByRole('button',{name:'重试开启语音',exact:true}).click();await page.getByRole('button',{name:'暂停语音聊天',exact:true}).waitFor();assert.equal(await run('window.sent.length'),acknowledged);
  await run("window.qaUtterance('After microphone retry')");await page.getByText('I heard: After microphone retry',{exact:true}).waitFor();
  assert.equal(await run('voiceStarts'),1);assert.equal(await run('voiceStops'),0);assert.equal(await app.evaluate(()=>global.qaChatLoads()),loads);assert.equal(await app.evaluate(()=>global.qa.state.session.id),id);
  await page.getByRole('button',{name:'结束并复盘',exact:true}).click();await page.getByRole('button',{name:'开启语音陪练',exact:true}).waitFor({timeout:30000});
  const detail=await app.evaluate((_e,id)=>global.qa.store.getSessionDetail(id),id);assert(detail.transcript.some(t=>t.text.includes('接下来进行到第 2 句')&&t.isSetup));assert(detail.transcript.some(t=>t.text==='After navigating'&&t.trainerContext?.sentenceId===m.sentences[1].id));assert(detail.review);
  assert.deepEqual(errors,[]);
  console.log(JSON.stringify({sameSession:true,initialFullMaterial:true,voiceStarts:1,voiceStopsDuringNavigation:0,chatLoads:loads,providerProgressMessages:true,progressExcludedFromLearnerSpeech:true,providerMuteRecovery:true,cloneTracksRestored:true,overlayContinuous:true,archiveAndReview:true,errors}));
 }finally{await app.close()}
})().catch(e=>{console.error(e);process.exitCode=1});

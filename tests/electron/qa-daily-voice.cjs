const qa = require('./qa-runtime.cjs');
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
(async () => {
  const root = path.resolve(__dirname, '..', '..');
  const helper = path.join(__dirname, 'qa-daily-voice-main.cjs');
  const results = [];
  for (const layout of (process.env.QA_DAILY_LAYOUTS || 'classic,network,missing,account').split(',')) {
    const env = { ...process.env, QA_COMPANION_CHAT_LAYOUT: layout }; delete env.ELECTRON_RUN_AS_NODE; delete env.QA_COMPANION_PROFILE;
    const app = await qa.launch(helper, { cwd: root, env });
    try {
      let page;
      for (let n = 0; n < 100; n++) { page = app.windows().find(p => p.url().endsWith('/index.html')); if (page) break; await new Promise(r => setTimeout(r, 100)); }
      assert(page); await page.locator('.sh-layout').waitFor({ state: 'attached' });
      const errors = []; page.on('pageerror', e => errors.push(e.message));
      await app.evaluate(() => { global.qa.seed(); global.qa.windows.chat.webContents.setAudioMuted(true); });
      const result = await page.evaluate(async () => { try { return await window.speaksub.startPractice({ mode: 'voice', activity: 'daily' }); } catch(error) { return { startupError: error.message }; } });
      if (layout === 'missing') {
        assert.match(result.startupError, /未找到可编辑/);
        const state = await app.evaluate(() => global.qa.state);
        assert.equal(state.connection.pageVisible, true); assert.equal(state.session, undefined);
        assert.equal(await app.evaluate(() => Boolean(global.qaInputVisible)), false);
        results.push({ layout, failureVisible: true, incompleteSessionRemoved: true, noTyping: true });
        continue;
      }
      assert.equal(result.voiceStarted, layout === 'classic');
      assert.equal(await app.evaluate(() => global.qa.windows.chat.webContents.isAudioMuted()), false);
      assert.equal(await app.evaluate(() => global.qaInputVisible), true);
      const state = await app.evaluate(() => global.qa.state);
      if (layout === 'account') {
        assert.match(result.warning, /账户已切换/); assert.equal(state.connection.pageVisible, true);
        const sent = await app.evaluate(() => global.qa.windows.chat.webContents.executeJavaScript('({sent:window.sent.length,retries:window.qaRetries||0})'));
        // The automation retries the provider's own account-switch button once
        // before surfacing the failure; it must not resend the prompt.
        assert.deepEqual(sent, { sent: 1, retries: 1 });
        const ended = await page.evaluate(() => window.speaksub.endPractice());
        assert.equal(ended.voiceStopped, true); assert.equal(ended.voiceWarning, undefined);
        results.push({ layout, correctError: true, failureVisible: true, promptsSent: 1, retries: 1, noFalseManualStopWarning: true });
        continue;
      }
      if (layout === 'network') {
        assert.match(result.warning, /网络或语音连接失败/); assert.equal(state.connection.pageVisible, true);
      } else {
        await app.evaluate(() => global.qa.say('I enjoy reading.'));
        await page.waitForFunction(async () => (await window.speaksub.getState()).events.some(e => e.text === 'I enjoy reading.'));
        await page.evaluate(() => window.speaksub.endPractice());
        const detail = await app.evaluate((_e, id) => global.qa.store.getSessionDetail(id), result.session.id);
        assert(detail.transcript.some(e => e.speaker === 'assistant' && e.text.includes("What's one thing")));
        assert(detail.transcript.some(e => e.text === 'I enjoy reading.'));
      }
      assert.deepEqual(errors, []);
      results.push({ layout, voiceStarted: result.voiceStarted, restoredAudio: true, networkPageVisible: layout === 'network' ? state.connection.pageVisible : undefined, errors });
    } finally { await app.close(); }
  }
  console.log(JSON.stringify(results));
})().catch(error => { console.error(error); process.exitCode = 1; });

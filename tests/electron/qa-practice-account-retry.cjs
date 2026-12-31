const qa = require('./qa-runtime.cjs');
const assert = require('node:assert/strict');
const path = require('node:path');

async function main() {
  const helper = path.join(__dirname, 'qa-practice-account-retry-main.cjs');
  for (const layout of ['recover', 'persistent']) {
    const env = { ...process.env, QA_COMPANION_CHAT_LAYOUT: layout };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.QA_COMPANION_PROFILE;
    const app = await qa.launch(helper, { cwd: path.resolve(__dirname, '..', '..'), env });
    try {
      let page;
      for (let attempt = 0; attempt < 100; attempt++) {
        page = app.windows().find(window => window.url().endsWith('/index.html'));
        if (page) break;
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      assert(page, 'Main renderer did not load');
      await page.locator('.sh-layout').waitFor({ state: 'attached' });
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await app.evaluate(() => global.qa.seed());
      await page.getByRole('button', { name: '视频口语', exact: true }).click();
      await page.getByRole('button', { name: /QA 视频陪练/ }).click();
      await page.getByRole('button', { name: '整篇连读', exact: true }).click();
      await page.getByRole('button', { name: '开启语音陪练', exact: true }).click();
      await app.evaluate(async () => {
        const deadline = Date.now() + 15000;
        while (Date.now() < deadline) {
          const state = global.qa.companion.state;
          if (state && !state.busy && (state.voiceReady || state.warning)) return;
          await new Promise(resolve => setTimeout(resolve, 100));
        }
        throw Error('Companion startup did not settle');
      });
      const result = await app.evaluate(async () => ({
        visible: global.qa.state.connection.pageVisible,
        voiceReady: global.qa.companion.state.voiceReady,
        warning: global.qa.companion.state.warning,
        activity: await global.qa.windows.chat.webContents.executeJavaScript('({ sends: window.sent.length, retries: window.qaRetries, users: document.querySelectorAll(\'[data-message-author-role="user"]\').length })')
      }));
      assert.deepEqual(result.activity, { sends: 1, retries: 1, users: 1 });
      assert.equal(result.visible, layout === 'persistent');
      assert.equal(result.voiceReady, layout === 'recover');
      if (layout === 'recover') await page.getByRole('button', { name: '暂停语音聊天', exact: true }).waitFor();
      else assert.match(result.warning, /账户已切换/);
      assert.deepEqual(errors, []);
      console.log(JSON.stringify({ layout, ...result, errors }));
    } finally {
      await app.close();
    }
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });

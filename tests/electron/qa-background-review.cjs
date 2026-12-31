const qa = require('./qa-runtime.cjs');
const assert = require('node:assert/strict');
const path = require('node:path');

async function main() {
  const helper = path.join(__dirname, 'qa-background-review-main.cjs');
  for (const layout of ['success', 'error']) {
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
      assert(page);
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.locator('.sh-layout').waitFor({ state: 'attached' });
      const material = await app.evaluate(() => global.qa.seed());
      await page.getByRole('button', { name: '视频口语', exact: true }).click();
      await page.getByRole('button', { name: /QA 视频陪练/ }).click();
      await page.getByRole('button', { name: '精听', exact: true }).click();
      await page.getByRole('button', { name: '下一句 →' }).click();
      await page.getByRole('button', { name: '开启语音陪练', exact: true }).click();
      await page.getByRole('button', { name: '暂停语音聊天', exact: true }).waitFor();
      const sessionId = await app.evaluate(() => global.qa.state.session.id);
      await app.evaluate(() => global.qa.say('I started with a small change.'));
      await page.getByText('I started with a small change.', { exact: true }).waitFor();
      const started = Date.now();
      await page.getByRole('button', { name: '← 返回材料与导入' }).click();
      const videoField = page.getByRole('textbox', { name: '视频链接' });
      await videoField.waitFor({ timeout: 8000 });
      const exitMs = Date.now() - started;
      const archived = await app.evaluate((_e, ids) => ({
        state: global.qa.state.lifecycle, session: global.qa.state.session,
        detail: global.qa.store.getSessionDetail(ids.sessionId),
        progress: global.qa.trainer.get(ids.materialId).progress.index
      }), { sessionId, materialId: material.id });
      assert.equal(archived.state, 'idle');
      assert.equal(archived.session, undefined);
      assert.equal(archived.progress, 1);
      assert.equal(archived.detail.status, 'completed');
      assert.equal(archived.detail.review, undefined);
      assert(archived.detail.transcript.some(row => row.text === 'I started with a small change.'));
      const pendingReview = page.getByText('对话已保存，复盘正在后台生成，不影响开始下一场。', { exact: true });
      await pendingReview.waitFor();
      await videoField.fill('https://www.youtube.com/watch?v=abcdefghijk');
      await page.getByRole('button', { name: /提取原声，开始练习/ }).click();
      await page.getByRole('heading', { name: 'QA 下一段视频' }).waitFor();
      await app.evaluate(async electron => {
        const deadline = Date.now() + 12000;
        while (Date.now() < deadline) {
          // Review runs in its own hidden BrowserWindow, never in the practice chat.
          for (const window of electron.BrowserWindow.getAllWindows()) {
            if (window.isDestroyed() || window.webContents.isDestroyed()) continue;
            try {
              if (await window.webContents.executeJavaScript('Boolean(window.finishReview)')) {
                await window.webContents.executeJavaScript('window.finishReview()');
                return;
              }
            } catch { /* main and overlay windows do not host the review fixture */ }
          }
          await new Promise(resolve => setTimeout(resolve, 100));
        }
        throw Error('Background review was not sent');
      });
      await pendingReview.waitFor({ state: 'hidden' });
      const review = await app.evaluate((_e, id) => global.qa.store.getSessionDetail(id).review, sessionId);
      if (layout === 'success') assert.equal(review.summary, '复盘已写回原对话');
      else {
        assert.equal(review, undefined);
        await page.getByRole('alert').filter({ hasText: /网络或语音连接失败/ }).waitFor({ timeout: 5000 });
      }
      assert.deepEqual(errors, []);
      console.log(JSON.stringify({ layout, exitMs, archiveBeforeReply: true, progressSaved: true, nextVideoImportedBeforeReply: true, reviewSaved: Boolean(review), errors }));
    } finally {
      await app.close();
    }
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });

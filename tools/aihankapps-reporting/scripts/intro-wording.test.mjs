// 介紹頁不可以出現商店後台的說法（2026-12-24：浪浪地圖、Wishlist、拾光的版本資訊寫著 production track、版本代碼、狀態 completed）。
// 擋的規則在 tools/portfolio/preflight.mjs；這裡確認現在的頁面乾淨，也確認規則真的擋得住。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, symlink, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const site = join(repo, 'backend/public/AiHankApps');
const wording = root => {
  const run = spawnSync(process.execPath, [join(repo, 'tools/portfolio/preflight.mjs'), root], { encoding: 'utf8' });
  return JSON.parse(run.stdout).issues.filter(issue => issue.startsWith('Internal store wording'));
};

test('published introduction pages carry no store-console wording', () => {
  assert.deepEqual(wording(site), []);
});

test('the gate names the page and the word when the daily update writes it back', async t => {
  const root = await mkdtemp(join(tmpdir(), 'intro-wording-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const name of await readdir(site)) if (name !== 'guides') await symlink(join(site, name), join(root, name));
  await mkdir(join(root, 'guides/stray-map'), { recursive: true });
  for (const name of await readdir(join(site, 'guides'))) if (name !== 'stray-map') await symlink(join(site, 'guides', name), join(root, 'guides', name));
  const page = await readFile(join(site, 'guides/stray-map/index.html'), 'utf8');
  const put = text => writeFile(join(root, 'guides/stray-map/index.html'), page.replace('</footer>', text + '</footer>'));

  await put('<p>Google Play 正式發布記錄：標籤 1.2.7 (34)，版本代碼 34。</p>');
  assert.deepEqual(wording(root), ['Internal store wording in guides/stray-map/index.html: 正式發布記錄']);
  for (const [note, word] of [['Google Play 最新版 1.2.7（2026-12-12 查看）。', '2026-12-12 查看'], ['介紹更新：2026-11-02 · Android／iOS', '介紹更新：']]) {
    await put(`<p>${note}</p>`);
    assert.deepEqual(wording(root), ['Internal store wording in guides/stray-map/index.html: ' + word]);
  }
  await put('<p>Google Play 最新版 1.2.7。</p><i data-release-version="1.2.7 (34)" data-note="production track"></i>');
  assert.deepEqual(wording(root), []); // 屬性裡的紀錄客人看不到，可以留
});

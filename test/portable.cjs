const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs/promises');
const asar = require('@electron/asar');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const version = require('../package.json').version;
let browser;
let launcher;
async function untilFile(file) {
  const deadline = Date.now() + 60000;
  while (Date.now() < deadline) { try { return await fs.readFile(file, 'utf8'); } catch { await new Promise(resolve => setTimeout(resolve, 200)); } }
  throw new Error(`Timed out waiting for ${file}`);
}
async function main() {
  const profile = path.join(root, 'test-output', `portable-${Date.now()}`);
  launcher = spawn(path.join(root, `dist/LanParty-${version}-Windows-x64.exe`), [`--profile=${profile}`, '--remote-debugging-port=0'], { windowsHide: true, stdio: 'ignore' });
  const activePort = await untilFile(path.join(profile, 'DevToolsActivePort'));
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${activePort.split('\n')[0].trim()}`);
  const page = browser.contexts()[0].pages().find(page => page.url().endsWith('index.html'));
  await page.waitForSelector('.participant.self');
  assert.equal(await page.title(), 'LanParty');
  const data = await page.evaluate(() => window.lanparty.init());
  assert.equal(data.version, version); assert.equal(data.network.error, '');
  assert.equal(await page.locator('#audio-quality').inputValue(), '16k');
  assert.equal(await page.locator('#playout-buffer').inputValue(), '10');
  assert.equal(await page.locator('#mic-volume').inputValue(), '100');
  assert.equal(await page.locator('body').getAttribute('data-theme'), 'light');
  const archive = path.join(process.env.TEMP, `LanParty-${version}/resources/app.asar`);
  for (const file of (await fs.readdir(path.join(root, 'src'))).map(name => `src/${name}`)) {
    assert.ok((await fs.readFile(path.join(root, file))).equals(asar.extractFile(archive, file)), `Packaged source differs: ${file}`);
  }
  await page.screenshot({ path: path.join(root, 'test-output/portable.png') });
  console.log('PASS standalone portable EXE extracts and starts, network ready, bundled sources match');
}
main().catch(error => { console.error(error); process.exitCode = 1; }).finally(async () => {
  if (browser) { const session = await browser.newBrowserCDPSession(); await session.send('Browser.close').catch(() => {}); }
  else launcher?.kill();
});

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { test } = require('node:test');
const { createUpdates } = require('../src/updates.cjs');

test('only one update runs and installation requires a downloaded update and an explicit request', async () => {
  const updater = new EventEmitter();
  const states = [];
  const installations = [];
  let checks = 0;
  let finishDownload;
  const download = new Promise(resolve => { finishDownload = resolve; });
  updater.checkForUpdates = async () => {
    checks++;
    return { isUpdateAvailable: true, updateInfo: { version: '0.4.6' } };
  };
  updater.downloadUpdate = () => download;
  updater.quitAndInstall = (...args) => installations.push(args);
  const updates = createUpdates(updater, state => states.push(state));

  assert.equal(updater.allowPrerelease, false);
  assert.equal(updater.allowDowngrade, false);
  assert.equal(updater.autoInstallOnAppQuit, false);
  assert.equal(updater.autoDownload, false);
  updates.install();
  const pending = updates.check();
  await updates.check();
  updates.install();
  assert.equal(checks, 1);
  assert.deepEqual(installations, []);
  assert.deepEqual(updates.getState(), { status: 'downloading', version: '0.4.6' });

  finishDownload();
  await pending;
  assert.deepEqual(states.map(state => state.status), ['checking', 'downloading', 'ready']);
  assert.deepEqual(installations, []);
  updates.install();
  updates.install();
  assert.deepEqual(installations, [[true, true]]);
  assert.equal(updates.getState().status, 'installing');
});

test('failed checks, downloads and installations can be retried', async t => {
  t.mock.method(console, 'warn', () => {});
  const updater = new EventEmitter();
  const updates = createUpdates(updater, () => {});
  const offline = new Error('offline');
  updater.checkForUpdates = async () => {
    updater.emit('error', offline);
    throw offline;
  };
  await updates.check();
  assert.equal(updates.getState().status, 'error');

  updater.checkForUpdates = async () => ({ isUpdateAvailable: false });
  await updates.check();
  assert.equal(updates.getState().status, 'current');

  updater.checkForUpdates = async () => ({ isUpdateAvailable: true, updateInfo: { version: '0.4.6' } });
  updater.downloadUpdate = async () => { throw new Error('download interrupted'); };
  await updates.check();
  assert.equal(updates.getState().status, 'error');

  updater.downloadUpdate = async () => {};
  await updates.check();
  updater.quitAndInstall = () => updater.emit('error', new Error('installer could not start'));
  updates.install();
  assert.equal(updates.getState().status, 'error');
});

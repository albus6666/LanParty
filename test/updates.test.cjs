const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { test } = require('node:test');
const { createUpdates } = require('../src/updates.cjs');

test('checking only announces the update and one click downloads and installs it', async () => {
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
  await updates.install();
  await Promise.all([updates.check(), updates.check()]);
  assert.equal(checks, 1);
  assert.deepEqual(updates.getState(), { status: 'available', version: '0.4.6' });
  assert.deepEqual(states.map(state => state.status), ['available']);

  const pending = updates.install();
  await updates.install();
  await updates.check();
  assert.deepEqual(updates.getState(), { status: 'downloading', version: '0.4.6' });
  assert.equal(checks, 1);
  assert.deepEqual(installations, []);

  finishDownload();
  await pending;
  await updates.install();
  assert.deepEqual(states.map(state => state.status), ['available', 'downloading', 'installing']);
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
  assert.equal(updates.getState().status, 'idle');
  await updates.check(true);
  assert.equal(updates.getState().status, 'error');

  updater.checkForUpdates = async () => ({ isUpdateAvailable: false });
  await updates.check(true);
  assert.equal(updates.getState().status, 'current');

  updater.checkForUpdates = async () => ({ isUpdateAvailable: true, updateInfo: { version: '0.4.6' } });
  updater.downloadUpdate = async () => { throw new Error('download interrupted'); };
  await updates.check();
  await updates.install();
  assert.deepEqual(updates.getState(), { status: 'available', version: '0.4.6', failed: true });

  updater.downloadUpdate = async () => {};
  updater.quitAndInstall = () => updater.emit('error', new Error('installer could not start'));
  await updates.install();
  assert.deepEqual(updates.getState(), { status: 'available', version: '0.4.6', failed: true });
});

test('quiet daily checks notice newer releases and resume checks only when due', async t => {
  const updater = new EventEmitter();
  const states = [];
  let tick;
  let now = 0;
  let version = '0.4.6';
  t.mock.method(Date, 'now', () => now);
  t.mock.method(global, 'setInterval', (callback, delay) => {
    assert.equal(delay, 24 * 60 * 60 * 1000);
    tick = callback;
    return { unref() {} };
  });
  const check = t.mock.fn(async () => ({ isUpdateAvailable: true, updateInfo: { version } }));
  updater.checkForUpdates = check;
  const updates = createUpdates(updater, state => states.push(state));

  updates.start();
  await new Promise(setImmediate);
  updates.checkAfterResume();
  assert.equal(check.mock.callCount(), 1);
  now += 24 * 60 * 60 * 1000;
  version = '0.4.7';
  tick();
  await new Promise(setImmediate);
  assert.equal(check.mock.callCount(), 2);
  now += 24 * 60 * 60 * 1000;
  updates.checkAfterResume();
  await new Promise(setImmediate);
  assert.equal(check.mock.callCount(), 3);
  assert.deepEqual(states, [
    { status: 'available', version: '0.4.6' },
    { status: 'available', version: '0.4.7' }
  ]);
});

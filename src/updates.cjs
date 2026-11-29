const DAILY_CHECK_MS = 24 * 60 * 60 * 1000;

function createUpdates(updater, onState) {
  let state = { status: 'idle' };
  let checking;
  let lastCheckAt = -Infinity;
  const publish = nextState => {
    state = nextState;
    onState(state);
  };

  updater.autoDownload = false;
  updater.autoInstallOnAppQuit = false;
  updater.allowPrerelease = false;
  updater.allowDowngrade = false;
  updater.on('error', error => {
    // Check and download errors also reject their promises. Installation has no promise.
    if (state.status === 'installing') updateFailed(error);
  });

  function updateFailed(error) {
    console.warn('Application update failed:', error);
    publish({ status: 'available', version: state.version, failed: true });
  }

  function check(manual = false) {
    if (state.status === 'downloading' || state.status === 'installing') return;
    if (manual && !state.version) publish({ status: 'checking' });
    if (checking) return checking;
    lastCheckAt = Date.now();
    checking = Promise.resolve()
      .then(() => updater.checkForUpdates())
      .then(result => {
        if (result?.isUpdateAvailable) {
          const { version } = result.updateInfo;
          if (state.version !== version) publish({ status: 'available', version });
        } else if (state.status === 'checking') {
          publish({ status: 'current' });
        } else if (state.status !== 'idle') {
          publish({ status: 'idle' });
        }
      })
      .catch(error => {
        console.warn('Application update check failed:', error);
        if (state.status === 'checking') publish({ status: 'error' });
      })
      .finally(() => { checking = undefined; });
    return checking;
  }

  return {
    getState: () => state,
    check,
    start() {
      void check();
      setInterval(() => { void check(); }, DAILY_CHECK_MS).unref();
    },
    checkAfterResume() {
      if (Date.now() - lastCheckAt >= DAILY_CHECK_MS) void check();
    },
    async install() {
      if (checking) await checking;
      if (state.status !== 'available') return;
      const { version } = state;
      publish({ status: 'downloading', version });
      try {
        await updater.downloadUpdate();
        publish({ status: 'installing', version });
        updater.quitAndInstall(true, true);
      } catch (error) {
        updateFailed(error);
      }
    }
  };
}

module.exports = { createUpdates };

function createUpdates(updater, onState) {
  let state = { status: 'idle' };
  const publish = (status, version) => {
    state = version ? { status, version } : { status };
    onState(state);
  };
  const reportError = error => {
    console.warn('Application update failed:', error);
    publish('error');
  };

  updater.autoDownload = false;
  updater.autoInstallOnAppQuit = false;
  updater.allowPrerelease = false;
  updater.allowDowngrade = false;
  updater.on('error', error => {
    // Check and download errors also reject their promises. Installation has no promise.
    if (state.status === 'installing') reportError(error);
  });

  return {
    getState: () => state,
    async check() {
      if (!['idle', 'current', 'error'].includes(state.status)) return;
      publish('checking');
      try {
        const result = await updater.checkForUpdates();
        if (!result?.isUpdateAvailable) {
          publish('current');
          return;
        }
        const { version } = result.updateInfo;
        publish('downloading', version);
        await updater.downloadUpdate();
        publish('ready', version);
      } catch (error) {
        reportError(error);
      }
    },
    install() {
      if (state.status !== 'ready') return;
      publish('installing', state.version);
      try {
        updater.quitAndInstall(true, true);
      } catch (error) {
        reportError(error);
      }
    }
  };
}

module.exports = { createUpdates };

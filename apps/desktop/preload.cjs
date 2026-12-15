'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('teloDesktop', {
  isDesktop: true,
  platform: process.platform,
  version: '0.16.0',
  openPath: (targetPath) => ipcRenderer.invoke('telo:open-native-path', targetPath),
  showItemInFolder: (targetPath) => ipcRenderer.invoke('telo:show-item-in-folder', targetPath),
  pickFolder: (defaultPath) => ipcRenderer.invoke('telo:pick-folder', defaultPath),
  getDesktopInfo: () => ipcRenderer.invoke('telo:get-desktop-info'),
  setRemoteServerUrl: (url) => ipcRenderer.invoke('telo:set-remote-server-url', url),
  openDataDir: () => ipcRenderer.invoke('telo:open-data-dir'),
  setTheme: (resolvedTheme, themeMode) =>
    ipcRenderer.invoke('telo:set-theme', { resolvedTheme, themeMode }),
  getUpdateState: () => ipcRenderer.invoke('telo:get-update-state'),
  getUpdateConfig: () => ipcRenderer.invoke('telo:get-update-config'),
  setUpdateConfig: (patch) => ipcRenderer.invoke('telo:set-update-config', patch),
  checkForUpdates: () => ipcRenderer.invoke('telo:check-updates'),
  downloadUpdate: () => ipcRenderer.invoke('telo:download-update'),
  installUpdate: (options) => ipcRenderer.invoke('telo:install-update', options),
  onUpdateState: (listener) => {
    if (typeof listener !== 'function') return () => {};
    const wrapped = (_ev, state) => listener(state);
    ipcRenderer.on('telo:update-state', wrapped);
    return () => ipcRenderer.removeListener('telo:update-state', wrapped);
  }
});

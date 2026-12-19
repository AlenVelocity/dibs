import { contextBridge, ipcRenderer } from 'electron';
import type { AppState, DibsApi } from '../shared/api.ts';

/** The only bridge between the windows and the main process. */
const api: DibsApi = {
  getState: () => ipcRenderer.invoke('state:get'),
  onState: (listener) => {
    const handler = (_event: unknown, state: AppState) => listener(state);
    ipcRenderer.on('state', handler);
    return () => ipcRenderer.removeListener('state', handler);
  },
  onPictures: (listener) => {
    const handler = (_event: unknown, accountId: string, keys: string[]) => listener(accountId, keys);
    ipcRenderer.on('pictures', handler);
    return () => ipcRenderer.removeListener('pictures', handler);
  },
  linkAccount: (accountId) => ipcRenderer.invoke('account:link', accountId),
  startLink: () => ipcRenderer.invoke('link:start'),
  cancelLink: () => ipcRenderer.invoke('link:cancel'),
  removeAccount: (accountId) => ipcRenderer.invoke('account:remove', accountId),
  setListening: (accountId, listening) => ipcRenderer.invoke('account:listen', accountId, listening),
  reconnect: (accountId) => ipcRenderer.invoke('account:reconnect', accountId),
  approve: (accountId, promptId, text) => ipcRenderer.invoke('prompt:approve', accountId, promptId, text),
  decline: (accountId, promptId) => ipcRenderer.invoke('prompt:decline', accountId, promptId),
  ask: (accountId, itemId) => ipcRenderer.invoke('prompt:ask', accountId, itemId),
  people: (accountId) => ipcRenderer.invoke('people:list', accountId),
  forward: (accountId, itemId, phones) => ipcRenderer.invoke('item:forward', accountId, itemId, phones),
  cardSize: (promptId, width, height) => ipcRenderer.invoke('prompt:size', promptId, width, height),
  saveProfile: (profile) => ipcRenderer.invoke('profile:save', profile),
  saveSettings: (settings) => ipcRenderer.invoke('settings:save', settings),
  saveAccountSettings: (accountId, settings) => ipcRenderer.invoke('account:save-settings', accountId, settings),
  runPractice: (accountId) => ipcRenderer.invoke('practice:run', accountId),
  clearFeed: (accountId) => ipcRenderer.invoke('feed:clear', accountId),
  setApiKey: (service, key) => ipcRenderer.invoke('key:set', service, key),
  clearApiKey: (service) => ipcRenderer.invoke('key:clear', service),
  testApiKey: (service) => ipcRenderer.invoke('key:test', service),
  exportProfile: () => ipcRenderer.invoke('profile:export'),
  chooseImport: () => ipcRenderer.invoke('profile:import'),
  confirmImport: () => ipcRenderer.invoke('profile:import-confirm'),
  cancelImport: () => ipcRenderer.invoke('profile:import-cancel'),
  pauseByItself: () => ipcRenderer.invoke('byitself:pause'),
  resumeByItself: () => ipcRenderer.invoke('byitself:resume'),
  suggestCharacters: (series, aliases) => ipcRenderer.invoke('series:suggest', series, aliases),
  showMain: () => ipcRenderer.invoke('window:show-main'),
};

contextBridge.exposeInMainWorld('dibs', api);

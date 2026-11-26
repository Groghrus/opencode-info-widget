import { contextBridge, ipcRenderer } from 'electron';
import type { Settings, WidgetApi, WidgetState } from './shared/types';

const api: WidgetApi = {
  getSettings: () => ipcRenderer.invoke('settings:get') as Promise<Settings>,
  getState: () => ipcRenderer.invoke('usage:get') as Promise<WidgetState>,
  onState: (callback) => {
    ipcRenderer.on('usage:update', (_event, state: WidgetState) => callback(state));
  },
  onSettings: (callback) => {
    ipcRenderer.on('settings:update', (_event, settings: Settings) => callback(settings));
  },
  ready: () => ipcRenderer.send('widget:ready'),
};

contextBridge.exposeInMainWorld('widget', api);

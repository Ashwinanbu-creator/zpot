"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const electron_1 = require("electron");
const api = {
    // Synchronous, unlike appInfo(): the layout needs to know which platform it is
    // on during the first render, and an await there would flash a Mac-shaped
    // title bar on Windows before correcting itself.
    platform: process.platform,
    getConfig: () => electron_1.ipcRenderer.invoke('bell:get-config'),
    saveConfig: (patch) => electron_1.ipcRenderer.invoke('bell:save-config', patch),
    getProfile: () => electron_1.ipcRenderer.invoke('bell:get-profile'),
    saveProfile: (profile) => electron_1.ipcRenderer.invoke('bell:save-profile', profile),
    clearProfile: () => electron_1.ipcRenderer.invoke('bell:clear-profile'),
    requestMediaAccess: () => electron_1.ipcRenderer.invoke('bell:request-media-access'),
    screenPermission: () => electron_1.ipcRenderer.invoke('bell:screen-permission'),
    openScreenSettings: () => electron_1.ipcRenderer.invoke('bell:open-screen-settings'),
    openPdf: () => electron_1.ipcRenderer.invoke('bell:open-pdf'),
    /**
     * Recording lives on the main side because the renderer must never hold the
     * file. Chunks go over as they are produced and are appended immediately.
     */
    recording: {
        start: (meta) => electron_1.ipcRenderer.invoke('bell:recording-start', meta),
        write: (chunk) => electron_1.ipcRenderer.invoke('bell:recording-write', chunk),
        stop: (args) => electron_1.ipcRenderer.invoke('bell:recording-stop', args),
        cancel: () => electron_1.ipcRenderer.invoke('bell:recording-cancel'),
        chooseFolder: () => electron_1.ipcRenderer.invoke('bell:recording-choose-folder'),
        reveal: (target) => electron_1.ipcRenderer.invoke('bell:reveal', target),
    },
    appInfo: () => electron_1.ipcRenderer.invoke('bell:app-info'),
    updateState: () => electron_1.ipcRenderer.invoke('bell:update-state'),
    onUpdateState: (fn) => {
        const handler = (_e, state) => fn(state);
        electron_1.ipcRenderer.on('bell:update-state', handler);
        return () => electron_1.ipcRenderer.removeListener('bell:update-state', handler);
    },
    installUpdate: () => electron_1.ipcRenderer.send('bell:install-update'),
    setFullscreen: (value) => electron_1.ipcRenderer.send('bell:set-fullscreen', value),
    quit: () => electron_1.ipcRenderer.send('bell:quit'),
};
electron_1.contextBridge.exposeInMainWorld('bell', api);

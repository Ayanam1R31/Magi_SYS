const { contextBridge, ipcRenderer } = require('electron');

function on(channel, fn) {
  const h = (_e, ...args) => fn(...args);
  ipcRenderer.on(channel, h);
  return () => ipcRenderer.removeListener(channel, h);
}

contextBridge.exposeInMainWorld('magi', {
  platform: process.platform,
  settings: {
    get: () => ipcRenderer.invoke('settings:get'),
    set: (patch) => ipcRenderer.invoke('settings:set', patch),
  },
  pickFolder: (current) => ipcRenderer.invoke('dialog:pickFolder', current),
  sysInfo: () => ipcRenderer.invoke('sys:info'),
  pty: {
    create: (opts) => ipcRenderer.invoke('pty:create', opts),
    write: (id, data) => ipcRenderer.send('pty:write', id, data),
    resize: (id, cols, rows) => ipcRenderer.send('pty:resize', id, cols, rows),
    kill: (id) => ipcRenderer.send('pty:kill', id),
    onData: (fn) => on('pty:data', fn),
    onExit: (fn) => on('pty:exit', fn),
  },
  acp: {
    start: (opts) => ipcRenderer.invoke('acp:start', opts),
    send: (id, line) => ipcRenderer.send('acp:send', id, line),
    kill: (id) => ipcRenderer.send('acp:kill', id),
    onMessage: (fn) => on('acp:msg', fn),
    onStderr: (fn) => on('acp:stderr', fn),
    onExit: (fn) => on('acp:exit', fn),
  },
});

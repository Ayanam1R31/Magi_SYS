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
  daemon: {
    state: () => ipcRenderer.invoke('daemon:state'),
    saveLayout: (layout) => ipcRenderer.send('daemon:layout', layout),
    stop: () => ipcRenderer.invoke('daemon:stop'),
    onLost: (fn) => on('daemon:lost', fn),
    onMismatch: (fn) => on('daemon:mismatch', fn),
  },
  session: {
    attach: (id) => ipcRenderer.invoke('session:attach', id),
    kill: (id) => ipcRenderer.send('session:kill', id),
  },
  pty: {
    create: (opts) => ipcRenderer.invoke('pty:create', opts),
    write: (id, data) => ipcRenderer.send('pty:write', id, data),
    resize: (id, cols, rows) => ipcRenderer.send('pty:resize', id, cols, rows),
    onData: (fn) => on('pty:data', fn),
    onExit: (fn) => on('pty:exit', fn),
  },
  acp: {
    start: (opts) => ipcRenderer.invoke('acp:start', opts),
    send: (id, line) => ipcRenderer.send('acp:send', id, line),
    onMessage: (fn) => on('acp:msg', fn),
    onStderr: (fn) => on('acp:stderr', fn),
    onExit: (fn) => on('acp:exit', fn),
  },
});

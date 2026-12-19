const { contextBridge, ipcRenderer, webUtils } = require('electron');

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
  dictation: {
    warm: () => ipcRenderer.invoke('dictation:warm'),
    start: (captureId) => ipcRenderer.invoke('dictation:start', captureId),
    stop: () => ipcRenderer.invoke('dictation:stop'),
    onEvent: (fn) => on('dictation:event', fn),
  },
  shell: {
    run: (opts) => ipcRenderer.invoke('shell:run', opts),
    kill: (runId) => ipcRenderer.send('shell:kill', runId),
    onData: (fn) => on('shell:data', fn),
    onExit: (fn) => on('shell:exit', fn),
  },
  files: {
    list: (cwd, query) => ipcRenderer.invoke('fs:list', { cwd, query }),
    read: (cwd, file) => ipcRenderer.invoke('fs:read', { cwd, file }),
    pick: (cwd) => ipcRenderer.invoke('dialog:pickFiles', cwd),
    pathOf: (file) => { try { return webUtils.getPathForFile(file); } catch { return ''; } },
  },
  acp: {
    start: (opts) => ipcRenderer.invoke('acp:start', opts),
    send: (id, line) => ipcRenderer.send('acp:send', id, line),
    note: (id, note) => ipcRenderer.send('acp:note', id, note),
    onMessage: (fn) => on('acp:msg', fn),
    onStderr: (fn) => on('acp:stderr', fn),
    onExit: (fn) => on('acp:exit', fn),
  },
});

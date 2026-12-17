// Electron main process: window, menus, file dialogs, the app:// protocol and a small settings store.
const { app, BrowserWindow, Menu, dialog, ipcMain, protocol, net, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { pathToFileURL } = require('node:url');

const ROOT = path.join(__dirname, '..');
const ALLOWED = ['app', 'src', 'profiles', 'node_modules/three', 'LICENSE'];
protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }]);

let win = null; const pending = [];
const storeFile = () => path.join(app.getPath('userData'), 'settings.json');
const readStore = () => { try { return JSON.parse(fs.readFileSync(storeFile(), 'utf8')); } catch { return {}; } };

function openPaths(paths) {
  const files = paths.filter(p => /\.(stl|3mf|obj)$/i.test(p)).map(p => ({ name: path.basename(p), data: fs.readFileSync(p) }));
  if (!files.length) return;
  if (win && !win.webContents.isLoading()) win.webContents.send('files-opened', files); else pending.push(...files);
}

function createWindow() {
  win = new BrowserWindow({
    width: 1560, height: 980, minWidth: 1000, minHeight: 640, title: 'IsoSlice', backgroundColor: '#0e121c',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true },
  });
  win.loadURL('app://local/app/renderer/index.html');
  win.webContents.on('did-finish-load', () => { if (pending.length) win.webContents.send('files-opened', pending.splice(0)); });
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https:\/\//.test(url)) shell.openExternal(url); return { action: 'deny' }; });
}


// Headless self-test: ISO_SMOKE=<dir> npm start imports a 20 mm cube, slices it, saves screenshots and the G-code, then quits.
async function smoke(dir) {
  const wait = async (js, ms = 120000) => { const t = Date.now(); while (Date.now() - t < ms) { const v = await win.webContents.executeJavaScript(js).catch(() => null); if (v) return v; await new Promise(r => setTimeout(r, 250)); } throw new Error('timeout: ' + js); };
  const shot = async n => { await win.webContents.executeJavaScript('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 100))))'); fs.writeFileSync(path.join(dir, n), (await win.webContents.capturePage()).toPNG()); };
  try {
    fs.mkdirSync(dir, { recursive: true });
    await wait('window.__ready');
    const f = [[0,0,0],[20,0,0],[20,20,0],[0,20,0],[0,0,20],[20,0,20],[20,20,20],[0,20,20]], q = [[0,2,1],[0,3,2],[4,5,6],[4,6,7],[0,1,5],[0,5,4],[1,2,6],[1,6,5],[2,3,7],[2,7,6],[3,0,4],[3,4,7]];
    const stl = 'solid c\n' + q.map(t => 'facet normal 0 0 0\nouter loop\n' + t.map(i => 'vertex ' + f[i].join(' ')).join('\n') + '\nendloop\nendfacet').join('\n') + '\nendsolid c\n';
    win.webContents.send('files-opened', [{ name: 'cube.stl', data: Buffer.from(stl) }]);
    await wait('window.__app.S.objects.length'); await new Promise(r => setTimeout(r, 800)); await shot('prepare.png');
    await win.webContents.executeJavaScript('{const a=window.__app; a.S.tab="IsoSlice"; a.renderProcess(); a.select(a.S.objects[0].id)}'); await shot('prepare-selected.png');
    const type = async (id, text) => { await win.webContents.executeJavaScript(`document.getElementById('${id}').focus()`); for (const ch of text) { win.webContents.sendInputEvent({ type: 'keyDown', keyCode: ch }); win.webContents.sendInputEvent({ type: 'char', keyCode: ch }); win.webContents.sendInputEvent({ type: 'keyUp', keyCode: ch }); } await new Promise(r => setTimeout(r, 300)); };
    await type('printerFilter', 'bambu h2d'); await shot('search-printer.png');
    await win.webContents.executeJavaScript(`{const f=document.getElementById('printerFilter'); f.value=''; f.blur()}`);
    await type('setSearch', 'wall speed'); await shot('search-settings.png');
    await win.webContents.executeJavaScript(`{const f=document.getElementById('setSearch'); f.value=''; f.dispatchEvent(new Event('input')); f.blur()}`);
    if (process.env.ISO_SMOKE_SET) await win.webContents.executeJavaScript(`Object.assign(window.__app.S.over, ${process.env.ISO_SMOKE_SET})`);
    await win.webContents.executeJavaScript('window.__app.slice()');
    await wait('window.__app.S.result || /failed|error/i.test(document.getElementById("statusText").textContent)');
    await new Promise(r => setTimeout(r, 1200)); await shot('preview.png');
    await win.webContents.executeJavaScript('{const t=document.getElementById("layerTop"); t.value=Math.round(t.max/2); t.dispatchEvent(new Event("input"))}'); await new Promise(r => setTimeout(r, 500)); await shot('preview-mid.png');
    const info = await win.webContents.executeJavaScript('({status: document.getElementById("statusText").textContent, stats: document.getElementById("stats").textContent, len: window.__app.S.result?.gcode.length || 0})');
    if (info.len) fs.writeFileSync(path.join(dir, 'out.gcode'), await win.webContents.executeJavaScript('window.__app.S.result.gcode'));
    fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify(info, null, 1));
  } catch (e) { fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify({ error: String(e) })); }
  app.exit(0);
}

const send = (ch, ...a) => win && win.webContents.send(ch, ...a);
function menu() {
  const mac = process.platform === 'darwin';
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(mac ? [{ role: 'appMenu' }] : []),
    { label: 'File', submenu: [
      { label: 'Import models…', accelerator: 'CmdOrCtrl+I', click: () => send('menu', 'import') },
      { label: 'Slice plate', accelerator: 'CmdOrCtrl+R', click: () => send('menu', 'slice') },
      { label: 'Export G-code…', accelerator: 'CmdOrCtrl+G', click: () => send('menu', 'export') },
      { type: 'separator' }, mac ? { role: 'close' } : { role: 'quit' } ] },
    { label: 'Edit', submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' },
      { label: 'Delete selected object', accelerator: 'Delete', registerAccelerator: false, click: () => send('menu', 'delete') }, { label: 'Arrange', accelerator: 'A', registerAccelerator: false, click: () => send('menu', 'arrange') }] },
    { label: 'View', submenu: [{ label: 'Prepare', accelerator: 'CmdOrCtrl+1', click: () => send('menu', 'prepare') }, { label: 'Preview', accelerator: 'CmdOrCtrl+2', click: () => send('menu', 'preview') }, { type: 'separator' }, { role: 'reload' }, { role: 'toggleDevTools' }, { role: 'togglefullscreen' }] },
    { label: 'Help', submenu: [
      { label: 'Project page', click: () => shell.openExternal('https://github.com/mattiasrup-del/isoslice') },
      { label: 'Printer profiles: OrcaSlicer (AGPL-3.0)', click: () => shell.openExternal('https://github.com/SoftFever/OrcaSlicer') } ] },
  ]));
}

ipcMain.handle('open-dialog', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openFile', 'multiSelections'], filters: [{ name: '3D models', extensions: ['stl', '3mf', 'obj'] }] });
  return r.canceled ? [] : r.filePaths.map(p => ({ name: path.basename(p), data: fs.readFileSync(p) }));
});
ipcMain.handle('save-dialog', async (_e, { name, data, filters }) => {
  const r = await dialog.showSaveDialog(win, { defaultPath: name, filters });
  if (r.canceled || !r.filePath) return null;
  fs.writeFileSync(r.filePath, typeof data === 'string' ? data : Buffer.from(data)); return r.filePath;
});
ipcMain.handle('store-get', (_e, key) => readStore()[key]);
ipcMain.handle('store-set', (_e, key, value) => { const s = readStore(); s[key] = value; fs.mkdirSync(path.dirname(storeFile()), { recursive: true }); fs.writeFileSync(storeFile(), JSON.stringify(s, null, 1)); return true; });
ipcMain.handle('reveal', (_e, p) => shell.showItemInFolder(p));

app.on('open-file', (e, p) => { e.preventDefault(); openPaths([p]); });
app.whenReady().then(() => {
  protocol.handle('app', req => {
    const u = new URL(req.url), rel = decodeURIComponent(u.pathname).replace(/^\/+/, ''), full = path.normalize(path.join(ROOT, rel));
    if (!full.startsWith(ROOT) || !ALLOWED.some(a => rel === a || rel.startsWith(a + '/'))) return new Response('Not found', { status: 404 });
    return net.fetch(pathToFileURL(full).toString());
  });
  menu(); createWindow();
  if (process.env.ISO_SMOKE) { win.webContents.on('console-message', (_e, lvl, msg) => fs.appendFileSync(path.join(process.env.ISO_SMOKE, 'console.log'), msg + '\n')); smoke(process.env.ISO_SMOKE); }
  openPaths(process.argv.slice(app.isPackaged ? 1 : 2));
  app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) createWindow(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });

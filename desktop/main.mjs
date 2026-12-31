import { app, BrowserWindow, protocol, session, systemPreferences } from 'electron';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

const PACKAGED_WEB = path.resolve(import.meta.dirname, 'web');
const DEV_DIST_WEB = path.resolve(import.meta.dirname, '..', 'dist');
const WEB_ROOT = path.resolve(
  app.isPackaged || existsSync(PACKAGED_WEB) ? PACKAGED_WEB : DEV_DIST_WEB,
);

const START_URL =
  (!app.isPackaged && process.env.STUDIO_DEV_URL) || 'app://studio/index.html';
const HOME_ORIGIN = new URL('/', START_URL).href;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
};

const FILE_FILTERS = {
  psd: 'Adobe Photoshop Document',
  aco: 'Adobe Color Swatches',
  svg: 'Scalable Vector Graphics',
  gif: 'Animated GIF',
  png: 'PNG Image',
  webm: 'WebM Video',
};

const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' blob: data:",
  "media-src 'self' blob:",
  "worker-src 'self' blob:",
  "connect-src 'self' blob: data:",
].join('; ');

// Prevents Chromium hardware video encoders from dropping opening frames on WebM recordings.
app.commandLine.appendSwitch('disable-accelerated-video-encode');

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'app',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
    },
  },
]);

function createMainWindow() {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 900,
    minHeight: 620,
    title: 'Halftone / Dither Studio',
    backgroundColor: '#0e0f12',
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  void win.loadURL(START_URL);
  return win;
}

app.whenReady().then(() => {
  protocol.handle('app', async (req) => {
    const reqPath = decodeURIComponent(new URL(req.url).pathname).replace(/^\/+/, '');
    // Things That Glow is the index page of its own folder.
    const relative = reqPath === '' || reqPath.endsWith('/') ? `${reqPath}index.html` : reqPath;
    const filePath = path.resolve(WEB_ROOT, relative);
    if (filePath !== WEB_ROOT && !filePath.startsWith(WEB_ROOT + path.sep)) {
      return new Response('Forbidden', { status: 403 });
    }
    try {
      const body = await readFile(filePath);
      const ext = path.extname(filePath).toLowerCase();
      return new Response(body, {
        headers: {
          'content-type': MIME_TYPES[ext] ?? 'application/octet-stream',
          'content-security-policy': CSP,
        },
      });
    } catch {
      return new Response('Not Found', { status: 404 });
    }
  });

  session.defaultSession.setPermissionRequestHandler(
    async (_webContents, permission, callback, details) => {
      const isCamera =
        permission === 'media' && details.requestingUrl.startsWith(HOME_ORIGIN);
      if (!isCamera) {
        callback(false);
        return;
      }
      if (process.platform === 'darwin') {
        callback(await systemPreferences.askForMediaAccess('camera'));
        return;
      }
      callback(true);
    },
  );

  session.defaultSession.on('will-download', (_event, item) => {
    const filename = item.getFilename();
    const ext = path.extname(filename).slice(1).toLowerCase();
    item.setSaveDialogOptions({
      defaultPath: filename,
      filters: ext
        ? [{ name: FILE_FILTERS[ext] ?? ext.toUpperCase(), extensions: [ext] }]
        : undefined,
    });
  });

  createMainWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createMainWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

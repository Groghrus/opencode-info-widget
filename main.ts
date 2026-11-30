import {
  app,
  BrowserWindow,
  Menu,
  type MenuItemConstructorOptions,
  nativeImage,
  ipcMain,
  screen,
  shell,
  Tray,
} from 'electron';
import { autoUpdater } from 'electron-updater';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Settings, UsageResponse, UsageWindow, WidgetState } from './shared/types';

// На Ubuntu/GNOME под Wayland управление уровнем окна Electron ограничено.
// XWayland сохраняет поддержку always-on-top и точного позиционирования.
if (process.platform === 'linux' && !process.env.OPENCODE_WIDGET_NATIVE_WAYLAND) {
  app.commandLine.appendSwitch('ozone-platform', 'x11');
  app.commandLine.appendSwitch('ozone-platform-hint', 'x11');
  // На некоторых Ubuntu-системах GPU-процесс Electron падает под Wayland/XWayland,
  // из-за чего прозрачное окно не создаётся, хотя tray продолжает работать.
  app.disableHardwareAcceleration();
}

const USAGE_URL = 'https://opencode.ai/inference/go/v1/usage';
const WINDOW_WIDTH = 380;
const WINDOW_HEIGHT = 196;
const APP_ROOT = app.getAppPath();

const DEFAULTS: Settings = {
  refreshSeconds: 60,
  alwaysOnTop: true,
  clickThrough: false,
  autoLaunch: false,
  margin: 24,
  apiKey: '',
  position: null,
};

let win: BrowserWindow | null = null;
let tray: Tray | null = null;
let pollTimer: NodeJS.Timeout | null = null;
let settings: Settings = { ...DEFAULTS };
let lastState: WidgetState = { usage: null, fetchedAt: null, error: null };
let updaterEnabled = false;
let updateReady = false;

function settingsPath(): string {
  return path.join(app.getPath('userData'), 'settings.json');
}

function loadSettings(): void {
  try {
    const parsed = JSON.parse(fs.readFileSync(settingsPath(), 'utf8')) as Partial<Settings>;
    settings = { ...DEFAULTS, ...parsed };
  } catch {
    settings = { ...DEFAULTS };
  }
}

function writeSettings(): void {
  try {
    fs.mkdirSync(path.dirname(settingsPath()), { recursive: true });
    fs.writeFileSync(settingsPath(), JSON.stringify(settings, null, 2));
  } catch (error) {
    console.warn('Не удалось сохранить настройки:', (error as Error).message);
  }
}

function persist(patch: Partial<Settings>): void {
  settings = { ...settings, ...patch };
  writeSettings();
  applySettings();
}

function linuxAutostartPath(): string {
  return path.join(app.getPath('home'), '.config', 'autostart', 'opencode-go-widget.desktop');
}

function applyLinuxAutostart(): void {
  const file = linuxAutostartPath();

  if (!app.isPackaged || !settings.autoLaunch) {
    try {
      fs.rmSync(file, { force: true });
    } catch (error) {
      console.warn('Не удалось удалить Linux-автозапуск:', (error as Error).message);
    }
    return;
  }

  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    // Для AppImage нужно сохранять путь к самому AppImage, а не к временному
    // executable внутри смонтированного образа.
    const executable = (process.env.APPIMAGE || app.getPath('exe')).replaceAll('"', '\\"');
    const icon = path.join(APP_ROOT, 'assets', 'tray.png').replaceAll('"', '\\"');
    fs.writeFileSync(
      file,
      [
        '[Desktop Entry]',
        'Type=Application',
        'Name=OpenCode Go Widget',
        `Exec="${executable}"`,
        `Icon="${icon}"`,
        'Terminal=false',
        'StartupNotify=false',
        'X-GNOME-Autostart-enabled=true',
        '',
      ].join('\n'),
    );
  } catch (error) {
    console.warn('Не удалось настроить Linux-автозапуск:', (error as Error).message);
  }
}

function applyAutostart(): void {
  if (process.platform === 'linux') {
    applyLinuxAutostart();
  } else if (app.isPackaged) {
    app.setLoginItemSettings({ openAtLogin: !!settings.autoLaunch });
  } else {
    // В dev-режиме автостарт регистрирует сам electron.exe без пути к приложению,
    // поэтому при перезагрузке открывается пустое окно Electron. Убираем такую запись.
    app.setLoginItemSettings({ openAtLogin: false });
  }
}

function applySettings(): void {
  if (win && !win.isDestroyed()) {
    win.setAlwaysOnTop(!!settings.alwaysOnTop, 'floating');
    win.setIgnoreMouseEvents(!!settings.clickThrough, { forward: true });
    if (!win.isVisible()) win.show();
    win.webContents.send('settings:update', settings);
  }
  applyAutostart();
  if (tray) tray.setContextMenu(buildTrayMenu());
}

function getRepoInfo(): { owner: string; repo: string } | null {
  try {
    const pkg = JSON.parse(
      fs.readFileSync(path.join(APP_ROOT, 'package.json'), 'utf8'),
    ) as { repository?: string | { url?: string } };
    const url = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url;
    if (!url) return null;
    const match = /github\.com[/:]([^/]+)\/([^/#]+?)(?:\.git)?(?:#|$)/.exec(url);
    if (!match) return null;
    const owner = match[1];
    const repo = match[2];
    if (owner === 'OWNER' || !owner || !repo) return null;
    return { owner, repo };
  } catch {
    return null;
  }
}

function setupUpdater(): void {
  if (!app.isPackaged) return;
  const repo = getRepoInfo();
  if (!repo) {
    console.log('Автообновление выключено: укажите repository в package.json');
    return;
  }

  updaterEnabled = true;
  autoUpdater.setFeedURL({ provider: 'github', ...repo });
  autoUpdater.autoDownload = true;

  autoUpdater.on('update-downloaded', () => {
    updateReady = true;
    if (tray) tray.setContextMenu(buildTrayMenu());
  });
  autoUpdater.on('error', (error) => {
    console.warn('Проверка обновлений не удалась:', error.message);
  });

  const check = (): void => {
    void autoUpdater.checkForUpdates().catch(() => undefined);
  };
  setTimeout(check, 10_000);
  setInterval(check, 60 * 60 * 1000);
}

function getApiKey(): string | null {
  if (process.env.OPENCODE_API_KEY) return process.env.OPENCODE_API_KEY.trim();
  if (settings.apiKey) return String(settings.apiKey).trim();

  const candidates = new Set([
    path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'opencode', 'auth.json'),
    path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'opencode', 'auth.json'),
    path.join(process.env.APPDATA || '', 'opencode', 'auth.json'),
  ]);

  for (const file of candidates) {
    try {
      const auth = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
      const entry = auth.opencode;
      const token =
        typeof entry === 'string'
          ? entry
          : entry && typeof entry === 'object'
            ? (entry as Record<string, unknown>).access ||
              (entry as Record<string, unknown>).token ||
              (entry as Record<string, unknown>).apiKey ||
              (entry as Record<string, unknown>).key
            : null;
      if (typeof token === 'string' && token.trim()) return token.trim();
    } catch {
      // файл отсутствует или повреждён — пробуем следующий
    }
  }
  return null;
}

async function fetchUsage(): Promise<UsageWindow> {
  const key = getApiKey();
  if (!key) throw new Error('Не найден API-ключ OpenCode Go');

  const response = await fetch(USAGE_URL, {
    headers: {
      Authorization: `Bearer ${key}`,
      'User-Agent': 'opencode-go-desktop-widget/1.0',
    },
    signal: AbortSignal.timeout(12_000),
  });

  if (!response.ok) {
    let detail = await response.text();
    try {
      const parsed = JSON.parse(detail) as { error?: { message?: string } };
      detail = parsed.error?.message || detail;
    } catch {
      // оставляем текст как есть
    }
    throw new Error(`HTTP ${response.status}: ${String(detail).slice(0, 160)}`);
  }

  const data = (await response.json()) as UsageResponse;
  if (!data || !data.usage) throw new Error('Некорректный ответ сервера');
  return data.usage;
}

function broadcast(): void {
  if (win && !win.isDestroyed()) win.webContents.send('usage:update', lastState);
}

async function update(): Promise<void> {
  try {
    const usage = await fetchUsage();
    lastState = { usage, fetchedAt: Date.now(), error: null };
  } catch (error) {
    lastState = { ...lastState, error: (error as Error).message || String(error) };
  }
  broadcast();
}

function schedule(): void {
  if (pollTimer) clearInterval(pollTimer);
  const seconds = Math.max(15, Number(settings.refreshSeconds) || 60);
  pollTimer = setInterval(() => void update(), seconds * 1000);
}

function createWindow(): void {
  const area = screen.getPrimaryDisplay().workArea;
  const saved = settings.position;
  const position =
    saved && Number.isFinite(saved.x) && Number.isFinite(saved.y)
      ? saved
      : {
          x: area.x + area.width - WINDOW_WIDTH - settings.margin,
          y: area.y + settings.margin,
        };

  win = new BrowserWindow({
    x: position.x,
    y: position.y,
    width: WINDOW_WIDTH,
    height: WINDOW_HEIGHT,
    transparent: true,
    frame: false,
    resizable: false,
    skipTaskbar: true,
    hasShadow: false,
    show: true,
    alwaysOnTop: !!settings.alwaysOnTop,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  // Некоторые оконные менеджеры применяют этот флаг только после создания окна.
  // Повторный вызов особенно важен для Ubuntu/GNOME через XWayland.
  win.setSkipTaskbar(true);

  win.once('ready-to-show', () => {
    if (!win || win.isDestroyed()) return;
    win.show();
    if (settings.alwaysOnTop) {
      win.setAlwaysOnTop(true, 'floating');
      win.moveTop();
    }
  });
  void win.loadFile(path.join(APP_ROOT, 'src', 'index.html')).catch((error: unknown) => {
    console.error('Не удалось загрузить окно виджета:', error);
    win?.show();
  });
  // Fallback для GNOME/XWayland: ready-to-show иногда не приходит для
  // прозрачных окон, хотя renderer уже запущен.
  setTimeout(() => {
    if (!win || win.isDestroyed()) return;
    if (!win.isVisible()) win.show();
    if (settings.alwaysOnTop) {
      win.setAlwaysOnTop(true, 'floating');
      win.moveTop();
    }
  }, 1000);
  win.on('moved', () => {
    if (!win || win.isDestroyed()) return;
    const [x, y] = win.getPosition();
    settings = { ...settings, position: { x, y } };
    writeSettings();
  });
  win.on('closed', () => {
    win = null;
  });
}

function buildTrayMenu(): Menu {
  const intervals: MenuItemConstructorOptions[] = [30, 60, 120, 300].map((seconds) => ({
    label: `${seconds} сек`,
    type: 'radio',
    checked: settings.refreshSeconds === seconds,
    click: () => {
      persist({ refreshSeconds: seconds });
      schedule();
    },
  }));

  const updateSection: MenuItemConstructorOptions[] = [];
  if (updaterEnabled) {
    updateSection.push({
      label: 'Проверить обновления',
      click: () => {
        void autoUpdater.checkForUpdates().catch(() => undefined);
      },
    });
  }
  if (updateReady) {
    updateSection.push({
      label: 'Перезапустить и установить обновление',
      click: () => autoUpdater.quitAndInstall(),
    });
  }
  if (updateSection.length > 0) updateSection.push({ type: 'separator' });

  return Menu.buildFromTemplate([
    { label: 'OpenCode Go · лимиты', enabled: false },
    { type: 'separator' },
    {
      label: 'Показать / скрыть',
      click: () => {
        if (win && win.isVisible()) win.hide();
        else win?.show();
      },
    },
    { label: 'Обновить сейчас', click: () => void update() },
    ...updateSection,
    { type: 'separator' },
    {
      label: 'Всегда поверх окон',
      type: 'checkbox',
      checked: !!settings.alwaysOnTop,
      click: (item) => persist({ alwaysOnTop: item.checked }),
    },
    {
      label: 'Клики сквозь виджет',
      type: 'checkbox',
      checked: !!settings.clickThrough,
      click: (item) => persist({ clickThrough: item.checked }),
    },
    {
      label: 'Автозапуск с Windows',
      type: 'checkbox',
      checked: !!settings.autoLaunch,
      click: (item) => persist({ autoLaunch: item.checked }),
    },
    { label: 'Интервал опроса', submenu: intervals },
    { type: 'separator' },
    {
      label: 'Открыть файл настроек',
      click: () => {
        persist({});
        void shell.openPath(settingsPath());
      },
    },
    { label: 'Выход', click: () => app.quit() },
  ]);
}

function createTray(): void {
  const icon = nativeImage.createFromPath(path.join(APP_ROOT, 'assets', 'tray.png'));
  tray = new Tray(icon.isEmpty() ? nativeImage.createEmpty() : icon);
  tray.setToolTip('OpenCode Go · использование лимитов');
  tray.setContextMenu(buildTrayMenu());
  tray.on('click', () => {
    if (win && win.isVisible()) win.hide();
    else win?.show();
  });
}

ipcMain.handle('settings:get', () => settings);
ipcMain.handle('usage:get', () => lastState);
ipcMain.on('widget:ready', () => {
  if (win && !win.isDestroyed()) win.webContents.send('usage:update', lastState);
});

app.whenReady().then(() => {
  loadSettings();
  createTray();
  createWindow();
  applySettings();
  void update();
  schedule();
  setupUpdater();
});

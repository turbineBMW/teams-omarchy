const { execFile, spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, webContents } = require('electron');
const config = require('./config.cjs');
const palette = require('./palette.cjs');

const home = os.homedir();
const cssPath = path.join(home, '.local/state/omarchy/current/theme/teams.css');
const styleId = 'omarchy-teams-live-theme';
let css = '';
let reading = false;
const applied = new WeakMap();
const pending = new WeakSet();

// While the system power profile is power-saver the sidebars are drawn opaque,
// like Bubo, Rustle and Nautilus: appended after the theme, so the template's
// own opacity is left as it is and comes back when the profile changes.
const powerSaverCss = '\n/* Power saver: opaque sidebars (teams-omarchy) */\n' +
  ':root { --teams-sidebar-opacity: 1 !important; }\n';
// power-profiles-daemon owns the first name from 0.20 on; older ones only the
// second. Each name is also its interface's name.
const powerDaemons = [
  ['org.freedesktop.UPower.PowerProfiles', '/org/freedesktop/UPower/PowerProfiles'],
  ['net.hadess.PowerProfiles', '/net/hadess/PowerProfiles'],
];
let powerSaver = false;
let powerMonitor = null;

function themeCss() {
  return css && powerSaver ? css + powerSaverCss : css;
}

function isThemedFrame(url) {
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:') return false;
    if (['teams.microsoft.com', 'teams.cloud.microsoft', 'teams.live.com'].some(
      host => u.hostname === host || u.hostname.endsWith('.' + host))) return true;
    if (u.hostname === 'outlook.office.com') return u.pathname.startsWith('/hosted/calendar/');
    // The OneDrive app's file browser and the Copilot app.
    if (u.hostname.endsWith('.sharepoint.com')) return u.pathname.endsWith('/_layouts/15/filebrowser.aspx');
    return u.hostname === 'm365copilotapp.svc.cloud.microsoft';
  } catch { return false; }
}

async function applyFrame(frame, force = false) {
  const next = themeCss();
  if (!next || !isThemedFrame(frame.url) || pending.has(frame)) return;
  if (!force && applied.get(frame) === next) return;
  pending.add(frame);
  try {
    // JSON encoding preserves arbitrary CSS without turning it into executable JS.
    const result = await frame.executeJavaScript(`(() => {
      if (!document.head) return false;
      let style = document.getElementById(${JSON.stringify(styleId)});
      if (!style) {
        style = document.createElement('style');
        style.id = ${JSON.stringify(styleId)};
        document.head.appendChild(style);
      }
      style.textContent = ${JSON.stringify(next)};
      const provider = document.querySelector('.fui-FluentProvider') || document.body;
      return {
        origin: location.origin,
        providers: document.querySelectorAll('.fui-FluentProvider').length,
        background: getComputedStyle(provider).getPropertyValue('--colorNeutralBackground1').trim(),
        accent: getComputedStyle(provider).getPropertyValue('--colorBrandBackground').trim(),
        styleCount: document.querySelectorAll('#' + ${JSON.stringify(styleId)}).length,
      };
    })()`);
    if (result) {
      applied.set(frame, next);
      console.info('[Omarchy theme] Applied', JSON.stringify(result));
    }
  } catch {
    // Navigating or detached frames are retried after their next load.
  } finally { pending.delete(frame); }
}

function applyContent(content, force = false) {
  if (content.isDestroyed()) return;
  try {
    for (const frame of content.mainFrame.framesInSubtree) {
      void applyFrame(frame, force);
    }
  } catch { /* A window can close while enumerating frames. */ }
}

async function refresh() {
  if (reading) return;
  reading = true;
  try {
    // Reopen the path: Omarchy swaps the entire directory on theme changes.
    const theme = await fs.promises.readFile(cssPath, 'utf8');
    if (theme.trim() && !theme.includes('{{')) {
      // The sidebar's opacity is teams-omarchy's own setting, stated after
      // the theme's stylesheet so the theme can't override it. Read every
      // tick, so `config.cjs on|off|70%` applies within a second.
      // The ink and hairline opacity are computed from the palette the way
      // Bubo does (see palette.cjs), and stated after the theme as well.
      const next = theme + palette.css(theme, path.dirname(cssPath)) +
        config.css(config.ensure(theme, home));
      if (next !== css) {
        css = next;
        console.info('[Omarchy theme] Loaded current palette');
      }
    }
    applyAll();
  } catch (error) {
    if (error.code !== 'ENOENT') console.warn('[Omarchy theme]', error.message);
  } finally { reading = false; }
}

function applyAll() {
  for (const content of webContents.getAllWebContents()) applyContent(content);
}

// The daemon's ActiveProfile, or null when it isn't running. busctl never
// starts the daemon for us.
function readProfile([name, objectPath]) {
  return new Promise(resolve => {
    execFile('busctl', ['get-property', '--system', '--auto-start=no', name, objectPath, name, 'ActiveProfile'],
      { timeout: 5000 }, (error, stdout) => resolve(error ? null : /^s "(.*)"$/m.exec(stdout)?.[1] ?? null));
  });
}

function setPowerSaver(next) {
  if (next === powerSaver) return;
  powerSaver = next;
  console.info(`[Omarchy theme] Power saver ${next ? 'on: opaque sidebars' : 'off: see-through sidebars'}`);
  applyAll();
}

// Follow the profile without polling: gdbus monitor prints a line when the
// profile changes and when the daemon comes or goes, and each line rereads it.
// Without the daemon, busctl or gdbus, Teams looks the way it always has.
async function watchPowerProfile() {
  let daemon = powerDaemons[0];
  for (const candidate of powerDaemons) {
    const profile = await readProfile(candidate);
    if (profile !== null) { daemon = candidate; setPowerSaver(profile === 'power-saver'); break; }
  }
  let reads = 0;
  const reread = async () => {
    const read = ++reads;
    const profile = await readProfile(daemon);
    if (read === reads) setPowerSaver(profile === 'power-saver');
  };
  try {
    powerMonitor = spawn('gdbus', ['monitor', '--system', '--dest', daemon[0], '--object-path', daemon[1]],
      { stdio: ['ignore', 'pipe', 'ignore'] });
  } catch { return; }
  powerMonitor.on('error', () => {});
  powerMonitor.stdout.on('data', () => { void reread(); });
}

app.on('web-contents-created', (_event, content) => {
  content.on('dom-ready', () => applyContent(content, true));
  content.on('did-frame-finish-load', () => applyContent(content, true));
});
app.whenReady().then(() => {
  void refresh();
  void watchPowerProfile();
  const timer = setInterval(() => { void refresh(); }, 1000);
  timer.unref();
  app.once('will-quit', () => {
    clearInterval(timer);
    powerMonitor?.kill();
  });
});

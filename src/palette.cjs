// The two colours Bubo computes from the Omarchy palette rather than taking
// as written, ported from Bubo's src/omarchy/palette.rs so both apps spend a
// theme the same way:
//
//  - the ink: a light theme's `foreground` is its terminal ink, often a
//    saturated mid-tone. As every label in a window it reads as a colour
//    cast, so it keeps its hue but is desaturated and deepened until it
//    holds INK_CONTRAST against the background. Dark themes and light themes
//    already written in ink come back exactly as written.
//  - the hairline opacity: dividers are the ink at --omarchy-border-opacity,
//    libadwaita's 15%, raised until the line shows on both the content and
//    the sidebar background.
//
// The template can't compute either (Omarchy renders it by plain {{ key }}
// substitution), so live-theme.cjs appends what this returns after the theme.
const fs = require('node:fs');
const path = require('node:path');

const INK_MAX_SATURATION = 0.30;
const INK_CONTRAST = 7.0;
const INK_STEP = 0.005;
const BORDER_OPACITY = 15;
const BORDER_OPACITY_MAX = 40;
const BORDER_CONTRAST = 1.4;

function rgb(hex) {
  const match = /^#([0-9a-f]{6})$/i.exec(String(hex).trim());
  if (!match) return null;
  const n = parseInt(match[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

const toHex = channels => '#' + channels.map(c => c.toString(16).padStart(2, '0')).join('');

function mix(start, end, amount) {
  const s = rgb(start);
  const e = rgb(end);
  if (!s || !e) return null;
  const a = Math.min(1, Math.max(0, amount));
  return toHex(s.map((c, i) => Math.floor(c * (1 - a) + e[i] * a + 0.5)));
}

function luminance(color) {
  const channels = rgb(color);
  if (!channels) return null;
  const [r, g, b] = channels.map(channel => {
    const c = channel / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a, b) {
  const la = luminance(a);
  const lb = luminance(b);
  if (la === null || lb === null) return null;
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function hsl(color) {
  const channels = rgb(color);
  if (!channels) return null;
  const [r, g, b] = channels.map(c => c / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const lightness = (max + min) / 2;
  const chroma = max - min;
  if (chroma === 0) return [0, 0, lightness];
  let hue;
  if (max === r) hue = (((g - b) / chroma) % 6 + 6) % 6;
  else if (max === g) hue = (b - r) / chroma + 2;
  else hue = (r - g) / chroma + 4;
  return [hue / 6, chroma / (1 - Math.abs(2 * lightness - 1)), lightness];
}

function fromHsl(hue, saturation, lightness) {
  const chroma = (1 - Math.abs(2 * lightness - 1)) * saturation;
  const h = hue * 6;
  const second = chroma * (1 - Math.abs((h % 2 + 2) % 2 - 1));
  const sector = Math.floor(h);
  const [r, g, b] = sector === 0 ? [chroma, second, 0]
    : sector === 1 ? [second, chroma, 0]
    : sector === 2 ? [0, chroma, second]
    : sector === 3 ? [0, second, chroma]
    : sector === 4 ? [second, 0, chroma]
    : [chroma, 0, second];
  const base = lightness - chroma / 2;
  const channel = value => Math.min(255, Math.max(0, Math.round((value + base) * 255)));
  return toHex([channel(r), channel(g), channel(b)]);
}

// A light theme's foreground as the ink a window can write every label with.
function ink(fg, bg) {
  const parts = hsl(fg);
  if (!parts) return fg;
  const [hue, saturation, start] = parts;
  const reaches = color => { const c = contrast(color, bg); return c === null || c >= INK_CONTRAST; };
  if (saturation <= INK_MAX_SATURATION && reaches(fg)) return fg;
  const capped = Math.min(saturation, INK_MAX_SATURATION);
  for (let lightness = start; ; lightness = Math.max(0, lightness - INK_STEP)) {
    const candidate = fromHsl(hue, capped, lightness);
    if (lightness <= 0 || reaches(candidate)) return candidate;
  }
}

// The lowest opacity, in percent, at which `fg` over every surface reaches
// BORDER_CONTRAST. Colours that aren't hex keep the stock opacity.
function borderOpacity(fg, surfaces) {
  for (let opacity = BORDER_OPACITY; opacity <= BORDER_OPACITY_MAX; opacity++) {
    const shows = surfaces.every(surface => {
      const line = mix(surface, fg, opacity / 100);
      const c = line && contrast(line, surface);
      return c === null || c >= BORDER_CONTRAST;
    });
    if (shows) return opacity;
  }
  return BORDER_OPACITY_MAX;
}

// `mode`, then the legacy `theme_type`, then a light.mode file beside
// colors.toml, then the background's brightness -- Bubo's order.
function isLight(colorsToml, lightModeFile, background) {
  for (const key of ['mode', 'theme_type']) {
    const match = new RegExp(`^\\s*${key}\\s*=\\s*["']?([A-Za-z]+)`, 'm').exec(colorsToml || '');
    if (match) return match[1].toLowerCase() === 'light';
  }
  if (lightModeFile) return true;
  const channels = rgb(background);
  return channels ? channels[0] + channels[1] + channels[2] > 382 : false;
}

// The palette the rendered teams.css was made from, as the template states it.
function paletteIn(themeCss) {
  const value = name => new RegExp(`--omarchy-palette-${name}:\\s*(#[0-9a-fA-F]{6})`).exec(themeCss)?.[1] ?? null;
  return { foreground: value('foreground'), background: value('background'), chrome: value('chrome') };
}

// CSS to append after the theme: the ink and hairline opacity for the
// rendered stylesheet, or '' when it doesn't state its palette.
function css(themeCss, themeDir) {
  const { foreground, background, chrome } = paletteIn(themeCss);
  if (!foreground || !background) return '';
  let colorsToml = '';
  try { colorsToml = fs.readFileSync(path.join(themeDir, 'colors.toml'), 'utf8'); } catch {}
  const lightModeFile = fs.existsSync(path.join(themeDir, 'light.mode'));
  const fg = isLight(colorsToml, lightModeFile, background) ? ink(foreground, background) : foreground;
  const opacity = borderOpacity(fg, chrome ? [background, chrome] : [background]);
  return '\n/* teams-omarchy: ink and hairline opacity, computed as Bubo does. */\n' +
    `:root { --omarchy-fg: ${fg} !important; --omarchy-border-opacity: ${opacity}% !important; }\n`;
}

module.exports = {
  INK_CONTRAST, INK_MAX_SATURATION, BORDER_OPACITY, BORDER_OPACITY_MAX,
  rgb, mix, contrast, hsl, fromHsl, ink, borderOpacity, isLight, paletteIn, css,
};

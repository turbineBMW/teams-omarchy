const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const palette = require('../src/palette.cjs');

// The same cases as Bubo's src/omarchy/palette.rs, so both apps agree.
test('a light theme ink is deepened only when it has to be', () => {
  for (const [fg, bg] of [
    ['#4c4f69', '#eff1f5'], // catppuccin-latte
    ['#100F0F', '#FFFCF0'], // flexoki-light, casing and all
    ['#212121', '#fafafa'], // lupine
    ['#000000', '#ffffff'],
    ['rgb(1, 2, 3)', '#ffffff'],
  ]) {
    assert.equal(palette.ink(fg, bg), fg, `${fg} was rewritten`);
  }

  // Tokyo Night Day's terminal ink keeps its hue and loses the cast.
  const deepened = palette.ink('#3760bf', '#e1e2e7');
  const [hue, saturation] = palette.hsl(deepened);
  assert.ok(palette.contrast(deepened, '#e1e2e7') >= palette.INK_CONTRAST, deepened);
  assert.ok(saturation <= palette.INK_MAX_SATURATION + Number.EPSILON, deepened);
  assert.ok(Math.abs(hue - palette.hsl('#3760bf')[0]) < 0.01, deepened);
  // Dimmed to 55% over the background it is a grey, not a pastel.
  assert.ok(palette.hsl(palette.mix('#e1e2e7', deepened, 0.55))[1] < 0.2);
});

test('hairlines are strengthened until they show', () => {
  const dark = palette.borderOpacity('#a9b1d6', ['#1a1b26', '#13141c']);
  const light = palette.borderOpacity('#3760bf', ['#e1e2e7', '#d4d6e0']);
  assert.ok(dark >= palette.BORDER_OPACITY && dark <= 20, String(dark));
  assert.ok(light > dark && light < palette.BORDER_OPACITY_MAX, String(light));
  assert.ok(palette.borderOpacity('#000000', ['#ffffff']) <= 20);
  assert.equal(palette.borderOpacity('rgb(1, 2, 3)', ['#ffffff']), palette.BORDER_OPACITY);
});

test('hsl round-trips through the channels', () => {
  for (const color of ['#3760bf', '#e1e2e7', '#000000', '#ffffff', '#7f7f7f']) {
    assert.equal(palette.fromHsl(...palette.hsl(color)), color);
  }
  assert.equal(palette.hsl('rgb(1, 2, 3)'), null);
});

test('light themes are detected by mode, then light.mode, then luminance', () => {
  assert.equal(palette.isLight('mode = "light"\n', false, '#111c18'), true);
  assert.equal(palette.isLight('theme_type = "light"\n', false, '#111c18'), true);
  assert.equal(palette.isLight('', false, '#eff1f5'), true);
  assert.equal(palette.isLight('', false, '#111c18'), false);
  assert.equal(palette.isLight('', true, '#111c18'), true);
  assert.equal(palette.isLight('mode = "dark"\n', true, '#eff1f5'), false);
});

function themeDir(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'teams-palette-'));
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text);
  return dir;
}
const rendered = (fg, bg, chrome) =>
  `:root {\n  --omarchy-palette-foreground: ${fg};\n  --omarchy-palette-background: ${bg};\n` +
  `  --omarchy-palette-chrome: ${chrome};\n  --omarchy-fg: ${fg};\n}\n`;

test('css states the ink and hairline opacity for the rendered palette', t => {
  const light = themeDir({ 'colors.toml': 'mode = "light"\n' });
  t.after(() => fs.rmSync(light, { recursive: true, force: true }));
  const css = palette.css(rendered('#3760bf', '#e1e2e7', '#d4d6e0'), light);
  const ink = palette.ink('#3760bf', '#e1e2e7');
  const opacity = palette.borderOpacity(ink, ['#e1e2e7', '#d4d6e0']);
  assert.match(css, new RegExp(`:root \\{ --omarchy-fg: ${ink} !important; --omarchy-border-opacity: ${opacity}% !important; \\}`));

  // A dark theme's foreground is spent as written.
  const dark = themeDir({ 'colors.toml': 'mode = "dark"\n' });
  t.after(() => fs.rmSync(dark, { recursive: true, force: true }));
  assert.match(palette.css(rendered('#C1C497', '#111c18', '#0d1512'), dark), /--omarchy-fg: #C1C497 !important;/);

  // A stylesheet that doesn't state its palette gets nothing appended.
  assert.equal(palette.css(':root { --omarchy-fg: #ffffff; }', dark), '');
});

test('the template states the palette css() reads', () => {
  const template = fs.readFileSync(path.join(__dirname, '../themes/teams.css.tpl'), 'utf8');
  const filled = template
    .replace(/\{\{ foreground \}\}/g, '#3760bf')
    .replace(/\{\{ background \}\}/g, '#e1e2e7')
    .replace(/\{\{ dark_background \}\}/g, '#d4d6e0');
  assert.deepEqual(palette.paletteIn(filled), { foreground: '#3760bf', background: '#e1e2e7', chrome: '#d4d6e0' });
});

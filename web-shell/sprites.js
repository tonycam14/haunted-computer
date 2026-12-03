// Pixel sprite renderer for the HOLLOW II canvas games.
// Sprites are tiny pixel grids drawn with fillRect at an integer scale, giving
// crisp nearest-neighbor pixel art without external assets. Palette keys map to
// phosphor-friendly colors so everything reads on a green CRT.
import { settings } from "./core.js";

// ---- canvas text settings: READABLE drops the glow, CONTRAST swaps inks ----
// Mirrors the body.readable / body.high-contrast rules in styles.css.
const HIGH_CONTRAST_INK = {
  "#4dff7a": "#ffffff", "#6dffa0": "#ffffff", "#7dffa0": "#ffffff",
  "#58b87a": "#d6d6d6", "#1f7a3a": "#d6d6d6",
  "#ffb000": "#ffe14d", "#ff4136": "#ff8a80",
};
export const canvasInk = (color) => (settings.highContrast ? HIGH_CONTRAST_INK[color] ?? color : color);
export const canvasGlow = (blur) => (settings.readable || settings.highContrast ? 0 : blur);
export const canvasBackground = () => (settings.highContrast ? "#000000" : "#04120a");

export const PALETTE = {
  ".": null,            // transparent
  G: "#4dff7a",         // phosphor green
  g: "#1f7a3a",         // dim green
  W: "#d8ffe4",         // near white highlight
  O: "#ffb000",         // amber
  R: "#ff4136",         // danger red
  P: "#c86bff",         // pumpkin/eerie purple
  K: "#0a1a10",         // dark
};

// Each sprite is an array of strings; one char per pixel.
export const SPRITES = {
  // Player base creature (8x8) - a little costumed muncher.
  player: [
    "..GGGG..",
    ".GWWWWG.",
    "GWKWWKWG",
    "GWWWWWWG",
    "GWKWWKWG",
    ".GWWWWG.",
    "..G..G..",
    ".G....G.",
  ],
  player_vampire: [
    "GG.GG.GG",
    ".GGGGGG.",
    "GWKWWKWG",
    "GWWWWWWG",
    "GWWRRWWG",
    ".GWWWWG.",
    "..WG.GW.",
    ".G....G.",
  ],
  player_ghost: [
    "..WWWW..",
    ".WWWWWW.",
    "WWGWWGWW",
    "WWKWWKWW",
    "WWWWWWWW",
    "WWWWWWWW",
    "WWWWWWWW",
    "W.W.W.W.",
  ],
  player_pumpkin: [
    "...gg...",
    "..OOOO..",
    ".OOOOOO.",
    "OKOOOOKO",
    "OOOKKOOO",
    "OKOOOOKO",
    ".OKKKKO.",
    "..G..G..",
  ],
  player_mummy: [
    "..WWWW..",
    ".WgWWgW.",
    "WGWWWWGW",
    "WWgWWgWW",
    "WgWWWWgW",
    ".WWgWgW.",
    "..WG.GW.",
    ".G....G.",
  ],
  skeleton_warn: [
    "W.WWWW.W",
    "W.WRRW.W",
    ".WWWWWW.",
    "..WWWW..",
    ".W.WW.W.",
    "WWWWWWWW",
    ".W.WW.W.",
    ".W....W.",
  ],
  trap: [
    "........",
    "........",
    "..W..W..",
    ".WgWWgW.",
    "WgWWWWgW",
    ".WgWWgW.",
    "..W..W..",
    "........",
  ],
  // Sheet ghost enemy (8x8).
  ghost: [
    "..WWWW..",
    ".WWWWWW.",
    "WWKWWKWW",
    "WWWWWWWW",
    "WWWWWWWW",
    "WWWWWWWW",
    "WWWWWWWW",
    "W.W.W.W.",
  ],
  // Pumpkin stalker (8x8).
  pumpkin: [
    "...OO...",
    "..gOOg..",
    ".OOOOOO.",
    "OKOOKOOO",
    "OOKOOKOO",
    "OOOOOOOO",
    ".OKKKKO.",
    "..OOOO..",
  ],
  // Bandage beast (8x8).
  mummy: [
    "..WWWW..",
    ".WgWWgW.",
    "WWRWWRWW",
    "WgWWWWgW",
    "WWgWWgWW",
    "WgWWWWgW",
    "WWgWWgWW",
    ".WW..WW.",
  ],
  // Skeleton pursuer for Crypt Runner (8x8).
  skeleton: [
    "..WWWW..",
    ".WKWWKW.",
    ".WWWWWW.",
    "..WWWW..",
    ".W.WW.W.",
    "WWWWWWWW",
    ".W.WW.W.",
    ".W....W.",
  ],

};

// Crypt tiles (8x8) keyed by cell type.
export const TILES = {
  solid: [
    "gggggggg",
    "gGGGGGGg",
    "gGggggGg",
    "gGgGGgGg",
    "gGgGGgGg",
    "gGggggGg",
    "gGGGGGGg",
    "gggggggg",
  ],
  ladder: [
    ".O....O.",
    ".O....O.",
    ".OOOOOO.",
    ".O....O.",
    ".O....O.",
    ".OOOOOO.",
    ".O....O.",
    ".O....O.",
  ],
  candle: [
    "...O....",
    "..OWO...",
    "...O....",
    "...G....",
    "..GGG...",
    "..GWG...",
    "..GGG...",
    "..GGG...",
  ],
  exit: [
    "GGGGGGGG",
    "G......G",
    "G.WWWW.G",
    "G.W..W.G",
    "G.W..W.G",
    "G.WWWW.G",
    "G......G",
    "GGGGGGGG",
  ],
};

export function drawSprite(ctx, sprite, x, y, scale) {
  for (let row = 0; row < sprite.length; row++) {
    const line = sprite[row];
    for (let col = 0; col < line.length; col++) {
      const color = PALETTE[line[col]];
      if (!color) continue;
      ctx.fillStyle = color;
      ctx.fillRect(x + col * scale, y + row * scale, scale, scale);
    }
  }
}

// Draws a number/expression tile as glowing text centered in a cell.
export function drawTextTile(ctx, text, cx, cy, size, color, valid) {
  const ink = canvasInk(color);
  ctx.save();
  ctx.font = `bold ${size}px "Courier New", monospace`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.shadowColor = ink;
  ctx.shadowBlur = canvasGlow(valid ? 8 : 3);
  ctx.fillStyle = ink;
  ctx.fillText(text, cx, cy);
  ctx.restore();
}

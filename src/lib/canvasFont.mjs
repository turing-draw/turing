// Canvas font preference for Excalidraw diagrams (UI chrome/cards already use sans-serif).
export const CANVAS_FONT_KEY = 'turing.font';
export const DEFAULT_CANVAS_FONT = 'hand';
export const CANVAS_FONT_STYLES = Object.freeze(['hand', 'normal']);

// Matches @excalidraw/excalidraw FONT_FAMILY: 5 = Excalifont (+ Xiaolai CJK), 6 = Nunito (+ system sans CJK).
export const CANVAS_FONT_FAMILY = Object.freeze({
  hand: 5,
  normal: 6,
});

const FONT_SPECS = Object.freeze({
  hand: Object.freeze([
    Object.freeze({ family: 'Excalifont', descriptor: '20px Excalifont' }),
    Object.freeze({ family: 'Xiaolai', descriptor: '20px Xiaolai' }),
  ]),
  normal: Object.freeze([
    Object.freeze({ family: 'Nunito', descriptor: '500 20px Nunito' }),
  ]),
});

export function normalizeCanvasFont(value) {
  return value === 'normal' ? 'normal' : DEFAULT_CANVAS_FONT;
}

// Read storage inside try: even accessing localStorage can throw in restricted contexts.
export function readCanvasFont(getStorage = () => globalThis.localStorage) {
  try {
    return normalizeCanvasFont(getStorage()?.getItem(CANVAS_FONT_KEY));
  } catch {
    return DEFAULT_CANVAS_FONT;
  }
}

export function writeCanvasFont(style, getStorage = () => globalThis.localStorage) {
  try {
    getStorage()?.setItem(CANVAS_FONT_KEY, normalizeCanvasFont(style));
  } catch { /* Storage is optional. */ }
}

export function canvasFontFamily(style = DEFAULT_CANVAS_FONT) {
  return CANVAS_FONT_FAMILY[normalizeCanvasFont(style)];
}

export function canvasFontSpecs(style = DEFAULT_CANVAS_FONT) {
  return FONT_SPECS[normalizeCanvasFont(style)];
}

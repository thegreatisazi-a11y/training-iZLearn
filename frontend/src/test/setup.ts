// Node 25+ has its own Web Storage globals. Without --localstorage-file Node's
// `localStorage` is undefined, and it hides the one jsdom provides, so every test that
// touches storage fails. Point both names back at jsdom's own (per-document) storage.
// `jsdom` is the JSDOM instance Vitest exposes in the jsdom environment.
declare const jsdom: { window: Window } | undefined;

if (typeof jsdom !== 'undefined') {
  for (const name of ['localStorage', 'sessionStorage'] as const) {
    Object.defineProperty(globalThis, name, { configurable: true, get: () => jsdom!.window[name] });
  }
}

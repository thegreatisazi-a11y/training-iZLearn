import fs from 'fs';
import path from 'path';
import { PARKED_PERMISSION_MODULES, PERMISSION_CATALOG } from '@izlearn/shared';

/**
 * Permission catalog v2: every route guard names a REAL catalog toggle. A guard on a
 * legacy flag (read/write/...) or a retired key would either be unreachable or be
 * re-opened by unrelated toggles — the "toggle off but still allowed" bug.
 */
const ROUTES = path.resolve(__dirname, '../routes');
const catalog = new Map(PERMISSION_CATALOG.map((m) => [m.module, new Set(m.actions.map((a) => a.key))]));

function guards(): Array<{ file: string; module: string; action: string }> {
  const out: Array<{ file: string; module: string; action: string }> = [];
  for (const file of fs.readdirSync(ROUTES).filter((f) => f.endsWith('.ts'))) {
    const src = fs.readFileSync(path.join(ROUTES, file), 'utf8')
      .split(/\r?\n/).filter((l) => !l.trim().startsWith('//')).join('\n');
    const re = /require(?:Exact|Any)?Permission(?:IfActiveChanges)?\(\s*'([A-Za-z]+)'\s*,\s*(\[[^\]]*\]|'[a-z_]+')/g;
    for (let m = re.exec(src); m; m = re.exec(src)) {
      const actions = m[2].startsWith('[') ? Array.from(m[2].matchAll(/'([a-z_]+)'/g), (x) => x[1]) : [m[2].slice(1, -1)];
      for (const action of actions) out.push({ file, module: m[1], action });
    }
  }
  return out;
}

it('finds the route guards', () => {
  expect(guards().length).toBeGreaterThan(150);
});

it('no route checks a legacy blanket flag', () => {
  const bad = guards().filter((g) => g.action === 'read' || g.action === 'write');
  expect(bad).toEqual([]);
});

it('every route guard is a catalog toggle', () => {
  // Parked modules (Bundles) keep their routes and stored flags but are not in the catalog.
  const bad = guards().filter((g) => !PARKED_PERMISSION_MODULES.includes(g.module) && !catalog.get(g.module)?.has(g.action)).map((g) => `${g.file}: ${g.module}:${g.action}`);
  expect(bad).toEqual([]);
});

import { describe, expect, it } from 'vitest';
import { MemoryFs } from '@bh/fs';
import { createNodePythonService } from '../src/node.js';

// Braucht Netz (PyPI) oder die Wheels im Pyodide-Verzeichnis; sonst übersprungen.
const online = await fetch('https://pypi.org/simple/openpyxl/', { method: 'HEAD' }).then((r) => r.ok).catch(() => false);

describe.skipIf(!online)('openpyxl in der Sandbox', () => {
  it('schreibt und liest Excel über openpyxl und pandas.read_excel', async () => {
    const py = createNodePythonService({ network: true });
    const fs = new MemoryFs('P');
    try {
      const r1 = await py.run("import openpyxl\nwb = openpyxl.Workbook()\nws = wb.active\nws.append(['Betrag'])\nfor v in (480, 299, 512.5):\n    ws.append([v])\nwb.save('t.xlsx')\nprint('ok')", { fs, timeoutMs: 120_000 });
      expect(r1.error).toBeUndefined();
      expect(r1.stdout).toContain('ok');
      const r2 = await py.run("import pandas as pd\nprint(round(pd.read_excel('t.xlsx')['Betrag'].sum(), 2))", { fs, timeoutMs: 120_000 });
      expect(r2.error).toBeUndefined();
      expect(r2.stdout.trim()).toBe('1291.5');
    } finally {
      py.dispose?.();
    }
  }, 180_000);
});

/// <reference types="office-js" />
import type { HostKind, OfficeHost } from './host.js';
import { OfficeExcel } from './excel.js';
import { createMockHost } from './mock.js';
import { OfficeOutlook } from './outlook.js';
import { OfficePowerPoint } from './powerpoint.js';
import { OfficeWord } from './word.js';

/** Dateiname aus der Dokument-URL (leer bei ungespeicherten Dokumenten) */
function nameFromUrl(url: string | null | undefined): string {
  if (!url) return '';
  const last = decodeURIComponent(url.split(/[\\/]/).pop() ?? '');
  return last.split('?')[0] ?? '';
}

export function hasOffice(): boolean {
  return typeof Office !== 'undefined' && typeof Office.context !== 'undefined' && !!Office.context.host;
}

/** Erkennt das Office-Programm; null, wenn die Seite nicht in Office läuft. */
export function detectKind(): HostKind | null {
  if (!hasOffice()) return null;
  switch (Office.context.host) {
    case Office.HostType.Word: return 'word';
    case Office.HostType.Excel: return 'excel';
    case Office.HostType.PowerPoint: return 'powerpoint';
    case Office.HostType.Outlook: return 'outlook';
    default: return null;
  }
}

export function createOfficeHost(kind: HostKind): OfficeHost {
  switch (kind) {
    case 'word':
      return {
        kind,
        demo: false,
        word: new OfficeWord(),
        documentName: async () => nameFromUrl(Office.context.document?.url) || 'Dokument',
      };
    case 'excel':
      return {
        kind,
        demo: false,
        excel: new OfficeExcel(),
        documentName: async () => {
          try {
            return await Excel.run(async (ctx) => {
              ctx.workbook.load('name');
              await ctx.sync();
              return ctx.workbook.name;
            });
          } catch {
            return nameFromUrl(Office.context.document?.url) || 'Arbeitsmappe';
          }
        },
      };
    case 'powerpoint':
      return {
        kind,
        demo: false,
        powerpoint: new OfficePowerPoint(),
        documentName: async () => nameFromUrl(Office.context.document?.url) || 'Präsentation',
      };
    case 'outlook': {
      const mail = new OfficeOutlook();
      return {
        kind,
        demo: false,
        mail,
        documentName: async () => {
          try {
            return (await mail.read()).subject || 'E-Mail';
          } catch {
            return 'E-Mail';
          }
        },
      };
    }
  }
}

/** Demo-Host für den Browser; ?host=excel|powerpoint|outlook wählt ein anderes Programm. */
export function createDemoHost(): OfficeHost {
  const q = new URLSearchParams(typeof location !== 'undefined' ? location.search : '').get('host');
  const kind: HostKind = q === 'excel' || q === 'powerpoint' || q === 'outlook' ? q : 'word';
  return createMockHost(kind);
}

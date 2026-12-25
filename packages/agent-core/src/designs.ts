/**
 * Eingebaute Office-Gestaltungen für neue Word-, Excel- und PowerPoint-Dateien.
 * Eine Quelle für Dokument-Erzeugung (@bh/documents) und Vorschau-Kacheln in den Einstellungen (@bh/web).
 */
export const DESIGN_NAMES = [
  'klar',
  'sachlich',
  'tinte',
  'nordisch',
  'sand',
  'wald',
  'koralle',
  'nacht',
  'graphit',
  'obsidian',
] as const;

export type DesignName = (typeof DESIGN_NAMES)[number];

export interface DesignPalette {
  dark: boolean;
  /** Farben als RRGGBB */
  background: string;
  text: string;
  /** Nebensächliches: Untertitel, Quellen */
  muted: string;
  /** Flächen hinter Karten und Tabellen */
  surface: string;
  /** Titelfolie und Abschnitte */
  cover: string;
  accents: [string, string, string, string, string, string];
}

export interface DesignCatalogEntry extends DesignPalette {
  name: DesignName;
  label: string;
  description: string;
}

export const DESIGN_PALETTES: Record<DesignName, DesignPalette> = {
  klar: { dark: false, background: 'FFFFFF', text: '0F172A', muted: '51607A', surface: 'EFF3FA', cover: '0F2A5F', accents: ['2563EB', '0E9AA7', '7C3AED', 'F59E0B', 'E5484D', '16A34A'] },
  sachlich: { dark: false, background: 'FFFFFF', text: '1F2933', muted: '566270', surface: 'F1F4F7', cover: '1F3A5F', accents: ['1F4E79', 'B08D57', '4F7F8C', 'A44A3F', '6B8E7F', '7A6C9C'] },
  tinte: { dark: false, background: 'FFFFFF', text: '111315', muted: '525866', surface: 'F4F4F6', cover: '111315', accents: ['4338CA', '059669', 'D97706', '0284C7', 'DC2626', '7C3AED'] },
  nordisch: { dark: false, background: 'F8FAFC', text: '0F172A', muted: '475569', surface: 'EBF1F6', cover: '0F3D3E', accents: ['0F766E', '0284C7', 'C27849', '6366F1', 'E11D48', '15803D'] },
  sand: { dark: false, background: 'FAF7F2', text: '261E19', muted: '6B5E54', surface: 'F1EAE0', cover: '3D2B1F', accents: ['B45309', '3F6212', '1D4ED8', '9F1239', '0E7490', '6D28D9'] },
  wald: { dark: false, background: 'FBFAF5', text: '1D2B24', muted: '56655C', surface: 'ECF0E4', cover: '1B4636', accents: ['2F6B4F', 'D9A441', 'C8663F', '3D7C8C', '7FA650', '8A6F4D'] },
  koralle: { dark: false, background: 'FFFBF7', text: '2B1B2E', muted: '6B5870', surface: 'FBECE2', cover: '43204A', accents: ['DB4C26', 'F3A712', '15897F', '5B2A57', '3B5BA5', 'D1495B'] },
  nacht: { dark: true, background: '0B1324', text: 'F4F7FB', muted: 'A9B6CA', surface: '19253D', cover: '0B1324', accents: ['38BDF8', 'A78BFA', '34D399', 'FBBF24', 'FB7185', '60A5FA'] },
  graphit: { dark: true, background: '1B1E23', text: 'F5F5F2', muted: 'B4B8BF', surface: '2B2F37', cover: '1B1E23', accents: ['F5B82E', '4FD1C5', 'FF7A59', '9AA5FF', '7ED957', 'F472B6'] },
  obsidian: { dark: true, background: '0F1115', text: 'F4F5F7', muted: '9CA3AF', surface: '1B1F27', cover: '0F1115', accents: ['818CF8', '2DD4BF', 'FB7185', 'FBBF24', '38BDF8', 'A78BFA'] },
};

const DESIGN_META: Record<DesignName, { label: string; description: string }> = {
  klar: { label: 'Klar', description: 'Hell, klares Blau – der Standard' },
  sachlich: { label: 'Sachlich', description: 'Nüchternes Marineblau und Messing' },
  tinte: { label: 'Tinte', description: 'Minimalistisch: Weiß, Schwarz und Indigo' },
  nordisch: { label: 'Nordisch', description: 'Skandinavisch kühl mit Petrol und Schiefer' },
  sand: { label: 'Sand', description: 'Warmes Papier, Espresso und Terrakotta' },
  wald: { label: 'Wald', description: 'Elfenbein mit Tannengrün und Gold' },
  koralle: { label: 'Koralle', description: 'Warmes Creme, Pflaume und Koralle' },
  nacht: { label: 'Nacht', description: 'Dunkles Nachtblau mit Himmelblau' },
  graphit: { label: 'Graphit', description: 'Dunkelgrau mit Bernstein-Akzent' },
  obsidian: { label: 'Obsidian', description: 'Tiefes Kohleschwarz mit Indigo und Mint' },
};

export const DESIGN_CATALOG: DesignCatalogEntry[] = DESIGN_NAMES.map((name) => ({
  name,
  ...DESIGN_META[name],
  ...DESIGN_PALETTES[name],
}));

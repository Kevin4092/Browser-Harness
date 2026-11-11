/** Firmen-Skills aus dem Ordner skills/<name>/SKILL.md (Frontmatter mit name und description). */
import fs from 'node:fs';
import path from 'node:path';
import type { Skill, SkillInfo } from '@bh/model-client';

const NAME_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const MAX_FILE = 256 * 1024;
const MAX_FILES = 50;

export function parseFrontmatter(text: string): { meta: Record<string, string>; body: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!m) return { meta: {}, body: text };
  const meta: Record<string, string> = {};
  for (const line of m[1]!.split(/\r?\n/)) {
    const kv = /^([A-Za-z][\w-]*)\s*:\s*(.*)$/.exec(line);
    if (kv) meta[kv[1]!] = kv[2]!.trim().replace(/^(["'])([\s\S]*)\1$/, '$2');
  }
  return { meta, body: m[2]! };
}

function readSkillFile(dir: string, name: string): { info: SkillInfo; body: string } | null {
  try {
    const { meta, body } = parseFrontmatter(fs.readFileSync(path.join(dir, name, 'SKILL.md'), 'utf8'));
    return { info: { name: meta.name || name, description: meta.description ?? '', source: 'company' }, body };
  } catch {
    return null;
  }
}

export function listSkills(dir: string): SkillInfo[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((e) => e.isDirectory() && NAME_RE.test(e.name))
    .map((e) => readSkillFile(dir, e.name)?.info)
    .filter((s): s is SkillInfo => !!s)
    .sort((a, b) => a.name.localeCompare(b.name));
}

function collectFiles(root: string, sub = '', out: Record<string, string> = {}): Record<string, string> {
  for (const e of fs.readdirSync(path.join(root, sub), { withFileTypes: true })) {
    const rel = sub ? `${sub}/${e.name}` : e.name;
    if (e.isDirectory()) collectFiles(root, rel, out);
    else if (e.isFile() && rel !== 'SKILL.md' && Object.keys(out).length < MAX_FILES) {
      const full = path.join(root, rel);
      if (fs.statSync(full).size <= MAX_FILE) {
        const buf = fs.readFileSync(full);
        if (!buf.includes(0)) out[rel] = buf.toString('utf8'); // nur Textdateien
      }
    }
  }
  return out;
}

export function loadSkill(dir: string, name: string): Skill | null {
  if (!NAME_RE.test(name)) return null;
  const found = readSkillFile(dir, name);
  if (!found) return null;
  const files = collectFiles(path.join(dir, name));
  return { ...found.info, content: found.body.trim(), ...(Object.keys(files).length ? { files } : {}) };
}

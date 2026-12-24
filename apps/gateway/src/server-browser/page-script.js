/*
 * Läuft in einer isolierten Welt der Seite (Page.createIsolatedWorld): gleiches DOM, aber eigene Globals,
 * die Skripte der Seite nicht verändern können. Liest sichtbaren Inhalt, vergibt Kennungen und bereitet
 * Eingaben vor. Werte von Passwort-, Einmalcode- und Kartenfeldern verlassen dieses Skript nie.
 */
(() => {
  if (globalThis.__bh) return;

  const ids = new WeakMap();
  const els = new Map();
  const names = new WeakMap();
  const secrets = new WeakMap();
  let next = 1;

  const norm = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
  const cut = (s, n) => (s.length > n ? `${s.slice(0, n)}…` : s);
  const view = (el) => el.ownerDocument.defaultView;
  const style = (el) => view(el).getComputedStyle(el);
  const attr = (el, a) => el.getAttribute(a) ?? '';
  const tagOf = (el) => el.localName;

  // ───────────── Baum: offene Shadow-Roots und gleich-ursprüngliche Rahmen einbeziehen ─────────────

  function frameDoc(el) {
    if (el.localName !== 'iframe' && el.localName !== 'frame') return null;
    try {
      return el.contentDocument;
    } catch {
      return null;
    }
  }

  function* walk(root) {
    for (const el of root.querySelectorAll('*')) {
      yield el;
      if (el.shadowRoot) yield* walk(el.shadowRoot);
      const d = frameDoc(el);
      if (d) yield* walk(d);
    }
  }

  const parentOf = (el) => el.parentElement ?? el.getRootNode?.().host ?? view(el)?.frameElement ?? null;

  function contains(outer, inner) {
    for (let n = inner; n; n = parentOf(n)) if (n === outer) return true;
    return false;
  }

  function closest(el, pred) {
    for (let n = el; n; n = parentOf(n)) if (pred(n)) return n;
    return null;
  }

  function visible(el) {
    if (!el.getClientRects().length) return false;
    if (el.checkVisibility && !el.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return false;
    const frame = view(el)?.frameElement;
    return frame ? visible(frame) : true;
  }

  // ───────────── Schutzbedürftige Felder ─────────────

  const PASSWORD_HINT = /pass(wor[dt]|wd|code|phrase)|kennwort|\bpwd\b/i;
  const OTP_HINT = /\b(otp|totp|mfa|2fa|tan)\b|one.?time|einmal.?(code|kennwort|passwort)|verification.?code|best(ä|ae)tigungscode|sicherheitscode|authenticator/i;
  const CARD_HINT = /card.?(number|num|no)\b|kartennummer|\bcvc\b|\bcvv\b|pr(ü|ue)fziffer/i;

  const KEY_HINT = /\bapi.?(key|schl(ü|ue)ssel|token)\b|\b(access|auth|bearer|refresh|zugriffs|zugangs).?token\b|\btoken\b|\b(client.?)?secret\b|private.?key|geheim(er|en)?.?schl(ü|ue)ssel|\b(pin|puk)\b/i;

  function secretKind(el) {
    const tag = tagOf(el);
    if (tag !== 'input' && tag !== 'textarea') return null;
    // Wird ein Passwortfeld sichtbar geschaltet (type=text), bleibt es eines
    if (secrets.has(el)) return secrets.get(el);
    const type = (attr(el, 'type') || 'text').toLowerCase();
    if (['hidden', 'button', 'submit', 'checkbox', 'radio', 'image', 'reset', 'file'].includes(type)) return null;
    const auto = attr(el, 'autocomplete').toLowerCase();
    const hint = [attr(el, 'name'), el.id, attr(el, 'aria-label'), attr(el, 'placeholder'), ...[...(el.labels ?? [])].map((l) => l.textContent)].join(' ').replace(/[_-]/g, ' ');
    let kind = null;
    if (type === 'password' || /current-password|new-password/.test(auto)) kind = 'password';
    else if (auto.includes('one-time-code')) kind = 'otp';
    else if (/(^|\s)cc-/.test(auto) || CARD_HINT.test(hint)) kind = 'card';
    else if (type !== 'search' && type !== 'email' && PASSWORD_HINT.test(hint)) kind = 'password';
    else if (type !== 'search' && type !== 'email' && OTP_HINT.test(hint)) kind = 'otp';
    else if (type !== 'search' && type !== 'email' && KEY_HINT.test(hint)) kind = 'key';
    if (kind) secrets.set(el, kind);
    return kind;
  }

  /** true, wenn ein sichtbares Passwort- oder Einmalcode-Feld auf der Seite ist */
  function sensitive() {
    for (const el of walk(document)) {
      const k = secretKind(el);
      if ((k === 'password' || k === 'otp') && visible(el)) return true;
    }
    return false;
  }

  // ───────────── Rolle, Name, Zustand ─────────────

  const INPUT_ROLES = { checkbox: 'checkbox', radio: 'radio', button: 'button', submit: 'button', reset: 'button', image: 'button', range: 'slider', number: 'spinbutton', search: 'searchbox', file: 'datei', date: 'datum', 'datetime-local': 'datum', month: 'datum', week: 'datum', time: 'zeit', color: 'farbe' };
  const ROLES = new Set(['button', 'link', 'checkbox', 'radio', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'option', 'switch', 'combobox', 'textbox', 'searchbox', 'slider', 'spinbutton', 'treeitem']);

  const editableHost = (el) => el.isContentEditable && !el.parentElement?.isContentEditable;

  function roleOf(el) {
    const explicit = attr(el, 'role').split(' ')[0];
    if (explicit && ROLES.has(explicit)) return explicit;
    const tag = tagOf(el);
    if (tag === 'a' && el.hasAttribute('href')) return 'link';
    if (tag === 'button' || tag === 'summary') return 'button';
    if (tag === 'input') return INPUT_ROLES[(attr(el, 'type') || 'text').toLowerCase()] ?? 'textbox';
    if (tag === 'select') return 'auswahl';
    if (tag === 'textarea') return 'textbox';
    if (editableHost(el)) return 'editor';
    return explicit || 'klickbar';
  }

  function textOf(el) {
    return norm(el.innerText ?? el.textContent);
  }

  function labelText(el) {
    const by = attr(el, 'aria-labelledby');
    if (by) {
      const root = el.getRootNode();
      const t = norm(by.split(/\s+/).map((id) => root.getElementById?.(id)?.textContent ?? '').join(' '));
      if (t) return t;
    }
    const aria = norm(attr(el, 'aria-label'));
    if (aria) return aria;
    if (el.labels?.length) {
      const t = norm([...el.labels].map((l) => textWithout(l, el)).join(' '));
      if (t) return t;
    }
    return '';
  }

  /** Beschriftung eines umschließenden <label> ohne den Inhalt des Feldes selbst */
  function textWithout(label, field) {
    if (!label.contains(field)) return label.textContent;
    let out = '';
    for (const c of label.childNodes) if (c !== field && !(c.nodeType === 1 && c.contains(field))) out += ` ${c.textContent}`;
    return out;
  }

  function nameOf(el) {
    const label = labelText(el);
    if (label) return cut(label, 150);
    const tag = tagOf(el);
    const role = roleOf(el);
    if (tag === 'input' && ['button', 'submit', 'reset'].includes(el.type)) return cut(norm(el.value) || (el.type === 'submit' ? 'Absenden' : ''), 150);
    if (!['textbox', 'searchbox', 'editor', 'auswahl', 'combobox', 'spinbutton', 'slider', 'datum', 'zeit'].includes(role)) {
      const t = textOf(el) || norm([...el.querySelectorAll('img[alt],svg[aria-label],[title]')].map((x) => attr(x, 'alt') || attr(x, 'aria-label') || attr(x, 'title')).join(' '));
      if (t) return cut(t, 150);
    }
    return cut(norm(attr(el, 'title') || attr(el, 'placeholder') || attr(el, 'alt') || attr(el, 'name') || (role === 'editor' ? el.ownerDocument.title || attr(view(el)?.frameElement ?? el, 'title') : '')), 150);
  }

  const INTERACTIVE = 'a[href],button,input:not([type=hidden]),select,textarea,summary,[onclick],[tabindex]:not([tabindex="-1"]),' + [...ROLES].map((r) => `[role~="${r}"]`).join(',');

  function interactive(el) {
    if (el.matches(INTERACTIVE) || editableHost(el)) return true;
    // Selbst gebaute Bedienelemente erkennt man nur am Zeiger
    const tag = tagOf(el);
    if (tag === 'html' || tag === 'body' || tag === 'label') return false;
    if (style(el).cursor !== 'pointer') return false;
    const p = parentOf(el);
    if (p && style(p).cursor === 'pointer') return false;
    return !el.querySelector(INTERACTIVE) && !!(textOf(el) || attr(el, 'title') || attr(el, 'aria-label'));
  }

  function idFor(el) {
    let id = ids.get(el);
    if (!id) {
      id = `e${next++}`;
      ids.set(el, id);
      els.set(id, el);
    }
    names.set(el, nameOf(el));
    return id;
  }

  const DIALOG = (n) => n.localName === 'dialog' || /^(alert)?dialog$/.test(attr(n, 'role')) || attr(n, 'aria-modal') === 'true';

  function dialogName(el) {
    const d = closest(el, DIALOG);
    if (!d) return null;
    return cut(labelText(d) || norm(d.querySelector('h1,h2,h3,[class*=title]')?.textContent) || 'Dialog', 80);
  }

  function stateOf(el) {
    const out = [];
    const role = roleOf(el);
    const secret = secretKind(el);
    if (el.disabled || attr(el, 'aria-disabled') === 'true') out.push('deaktiviert');
    if (el.readOnly || attr(el, 'aria-readonly') === 'true') out.push('nur lesbar');
    if (el.required || attr(el, 'aria-required') === 'true') out.push('Pflichtfeld');
    if (role === 'checkbox' || role === 'radio' || role === 'switch') out.push(el.checked || attr(el, 'aria-checked') === 'true' ? 'angehakt' : 'nicht angehakt');
    if (attr(el, 'aria-selected') === 'true') out.push('ausgewählt');
    if (attr(el, 'aria-expanded')) out.push(attr(el, 'aria-expanded') === 'true' ? 'aufgeklappt' : 'zugeklappt');
    if (el.matches('[aria-invalid=true]') || (el.willValidate && el.value && !el.validity.valid)) out.push('ungültig');
    if (secret) out.push('geschützt, Wert wird nicht gelesen');
    else if (tagOf(el) === 'select') {
      const opts = [...el.options].map((o) => cut(norm(o.label), 40));
      out.push(`Wert: ${[...el.selectedOptions].map((o) => norm(o.label)).join(', ') || '(leer)'}`);
      out.push(`Optionen: ${opts.slice(0, 40).join(' | ')}${opts.length > 40 ? ` | … (${opts.length} insgesamt)` : ''}`);
    } else if ((tagOf(el) === 'input' && !['button', 'submit', 'reset', 'checkbox', 'radio', 'file', 'image'].includes(el.type)) || tagOf(el) === 'textarea') {
      if (el.value) out.push(`Wert: „${cut(norm(el.value), 100)}“`);
    }
    return out;
  }

  // ───────────── Sichtbarer Inhalt als Text ─────────────

  const SKIP = new Set(['script', 'style', 'noscript', 'template', 'head', 'meta', 'link', 'datalist']);

  function inline(el) {
    return norm(render(el, 0).replace(/\n+/g, ' '));
  }

  function children(el) {
    if (el.shadowRoot) return el.shadowRoot.childNodes;
    if (el.localName === 'slot') {
      const a = el.assignedNodes();
      if (a.length) return a;
    }
    return el.childNodes;
  }

  function tableRows(el, cellText) {
    const rows = [];
    const rowEls = tagOf(el) === 'table' ? [...el.rows] : [...el.querySelectorAll('[role=row]')];
    for (const tr of rowEls) {
      if (!visible(tr) && !tr.getClientRects().length) continue;
      const cells = tagOf(tr) === 'tr' ? [...tr.cells] : [...tr.querySelectorAll('[role=cell],[role=gridcell],[role=columnheader],[role=rowheader]')];
      const row = [];
      for (const c of cells) {
        if (style(c).display === 'none') continue;
        row.push(cellText(c));
        for (let i = 1; i < (c.colSpan || 1); i++) row.push('');
      }
      if (row.length) rows.push(row);
    }
    return rows;
  }

  const TABLE = 'table,[role=table],[role=grid],[role=treegrid]';

  /** Alle sichtbaren Tabellen als reiner Text, ohne die, in denen nur andere Tabellen liegen */
  function tables() {
    if (sensitive()) return { auth: true };
    const out = [];
    for (const el of walk(document)) {
      if (!el.matches(TABLE) || !visible(el) || el.querySelector(TABLE)) continue;
      const rows = tableRows(el, (c) => (c.querySelector('input,select,textarea') ? inline(c).replace(/\[Feld e\d+(?:: )?|\]\(e\d+\)|[[\]]/g, '').trim() : textOf(c)));
      const width = rows.reduce((n, r) => Math.max(n, r.length), 0);
      if (width < 2 || rows.length < 2) continue;
      // Überschrift: Beschriftung der Tabelle, sonst die nächste Überschrift davor
      let title = norm(el.caption?.textContent ?? '') || norm(attr(el, 'aria-label'));
      for (let n = el; n && !title; n = parentOf(n)) {
        for (let p = n.previousElementSibling; p && !title; p = p.previousElementSibling) {
          const h = /^h[1-6]$/.test(p.localName) ? p : [...p.querySelectorAll('h1,h2,h3,h4,h5,h6')].at(-1);
          if (h) title = textOf(h);
        }
      }
      out.push({ title: cut(title, 80), rows: rows.map((r) => Array.from({ length: width }, (_, i) => cut(r[i] ?? '', 2000))) });
    }
    return { auth: false, lang: (document.documentElement.lang || 'de').slice(0, 5), tables: out };
  }

  function table(el) {
    const rows = tableRows(el, (c) => inline(c).replace(/\|/g, '\\|'));
    if (!rows.length) return '';
    // Einspaltige Tabellen dienen meist nur dem Layout
    const width = Math.max(...rows.map((r) => r.length));
    if (width < 2) return `\n${rows.map((r) => r[0]).filter(Boolean).join('\n')}\n`;
    const line = (r) => `| ${Array.from({ length: width }, (_, i) => r[i] ?? '').join(' | ')} |`;
    const caption = norm(el.caption?.textContent ?? attr(el, 'aria-label'));
    return `\n\n${caption ? `Tabelle: ${caption}\n` : ''}${line(rows[0])}\n|${' --- |'.repeat(width)}\n${rows.slice(1).map(line).join('\n')}\n\n`;
  }

  function render(node, depth) {
    if (node.nodeType === 3) {
      const p = node.parentElement;
      if (p && style(p).visibility === 'hidden') return '';
      return node.textContent.replace(/\s+/g, ' ');
    }
    if (node.nodeType !== 1) return '';
    const el = node;
    const tag = tagOf(el);
    if (SKIP.has(tag)) return '';
    const s = style(el);
    if (s.display === 'none') return '';
    if (tag === 'br') return '\n';
    if (tag === 'img') return attr(el, 'alt') ? ` [Bild: ${norm(attr(el, 'alt'))}] ` : '';
    if (tag === 'svg' || tag === 'canvas') {
      const label = norm(attr(el, 'aria-label'));
      const box = el.getBoundingClientRect();
      if (box.width < 120 || box.height < 80 || !visible(el)) return label ? ` [${label}] ` : '';
      const texts = tag === 'svg' ? cut(norm([...el.querySelectorAll('text')].map((t) => t.textContent).join(' · ')), 600) : '';
      return `\n[Grafik${label ? ` „${label}“` : ''}${texts ? `: ${texts}` : ''}; Inhalt nur als Bild zu sehen]\n`;
    }
    if (tag === 'iframe' || tag === 'frame') {
      const d = frameDoc(el);
      if (!d?.body) return visible(el) ? '\n[Eingebetteter Inhalt einer anderen Quelle, nicht lesbar]\n' : '';
      if (editableHost(d.body)) return `\n[Editor ${idFor(d.body)}]\n${render(d.body, depth)}\n[Ende Editor]\n`;
      return `\n${render(d.body, depth)}\n`;
    }
    if (DIALOG(el) && !visible(el)) return '';
    if (tag === 'table' || /^(table|grid|treegrid)$/.test(attr(el, 'role'))) {
      const t = table(el);
      if (t) return t;
    }
    const inner = () => [...children(el)].map((c) => render(c, tag === 'ul' || tag === 'ol' ? depth + 1 : depth)).join('');
    if (tag === 'input' || tag === 'select' || tag === 'textarea') {
      if (tag === 'input' && el.type === 'hidden') return '';
      const role = roleOf(el);
      const id = idFor(el);
      if (role === 'checkbox' || role === 'radio') return ` [${el.checked ? 'x' : ' '}](${id}) `;
      if (role === 'button') return ` [${nameOf(el)}](${id}) `;
      const value = secretKind(el) ? '***' : tag === 'select' ? [...el.selectedOptions].map((o) => norm(o.label)).join(', ') : cut(norm(el.value), 200);
      return ` [Feld ${id}${value ? `: ${value}` : ''}] `;
    }
    if (el.matches('a[href],button,summary,[role=button],[role=link],[role=tab],[role=menuitem],[role=option]') && visible(el)) {
      const t = norm(inner().replace(/\n+/g, ' ')) || nameOf(el);
      const marker = attr(el, 'aria-selected') === 'true' || attr(el, 'aria-current') ? ' (ausgewählt)' : '';
      const out = ` [${t}](${idFor(el)})${marker} `;
      return s.display === 'block' || s.display === 'list-item' || tag === 'li' ? `\n${out}\n` : out;
    }
    const h = /^h([1-6])$/.exec(tag);
    if (h) return `\n\n${'#'.repeat(Number(h[1]))} ${norm(inner().replace(/\n+/g, ' '))}\n\n`;
    if (tag === 'li') {
      const list = el.parentElement;
      const items = list?.localName === 'ol' ? [...list.children].filter((c) => c.localName === 'li') : null;
      return `\n${'  '.repeat(Math.max(0, depth - 1))}${items ? `${(list.start ?? 1) + items.indexOf(el)}.` : '-'} ${inner().trim()}`;
    }
    if (tag === 'pre') return `\n\`\`\`\n${el.innerText}\n\`\`\`\n`;
    const body = inner();
    if (editableHost(el) && el !== el.ownerDocument.body) return `\n[Editor ${idFor(el)}]\n${body}\n[Ende Editor]\n`;
    if (DIALOG(el)) return `\n\n[Dialog „${dialogName(el)}“]\n${body}\n[Ende Dialog]\n\n`;
    const block = !/^(inline|contents)/.test(s.display);
    return block ? `\n${body}\n` : body;
  }

  const tidy = (s) =>
    s
      .split('\n')
      .map((l) => (l.startsWith('|') ? l : l.replace(/[ \t]+/g, ' ').trimEnd().replace(/^ (?! )/, '')))
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();

  function elementList() {
    const all = [];
    for (const el of walk(document)) {
      if (!interactive(el)) continue;
      const inputLike = tagOf(el) === 'input' && (el.type === 'checkbox' || el.type === 'radio' || el.type === 'file');
      // Versteckte Kästchen mit sichtbarer Beschriftung bleiben bedienbar
      if (!visible(el) && !(inputLike && [...(el.labels ?? [])].some(visible))) continue;
      const role = roleOf(el);
      const name = nameOf(el);
      const state =
        role === 'datei'
          ? [
              ...(el.files?.length ? [`gewählt: ${[...el.files].map((f) => f.name).join(', ')}`] : ['Datei-Upload mit BrowserUpload']),
              ...(el.multiple ? ['mehrere möglich'] : []),
              ...(el.accept ? [`erlaubt: ${cut(el.accept, 60)}`] : []),
            ]
          : stateOf(el);
      all.push({ dialog: dialogName(el), line: `${idFor(el)} ${role}${name ? ` "${name}"` : ''}${state.length ? ` (${state.join('; ')})` : ''}` });
    }
    // Was in einem Dialog liegt, ist meist das, worum es gerade geht
    all.sort((a, b) => (b.dialog ? 1 : 0) - (a.dialog ? 1 : 0));
    return all.map((x) => (x.dialog ? `${x.line} [im Dialog „${x.dialog}“]` : x.line));
  }

  function snapshot(start) {
    next = Math.max(next, start);
    if (sensitive()) return { auth: true, next };
    const text = tidy(document.body ? render(document.body, 0) : '');
    const elements = elementList();
    for (const [id, el] of els) if (!el.isConnected) els.delete(id);
    return { auth: false, text, elements, next };
  }

  // ───────────── Bedienen ─────────────

  function resolve(ref) {
    const el = els.get(ref);
    if (!el || !el.isConnected || !view(el)) return null;
    const was = names.get(el);
    // Wird ein Knoten mit anderer Beschriftung weiterverwendet (Einzelseiten-Anwendungen), ist die Kennung veraltet
    if (was !== undefined && /^(button|link|tab|menuitem|option|klickbar|treeitem)$/.test(roleOf(el)) && nameOf(el) !== was) return null;
    return el;
  }

  function submits(el) {
    const tag = tagOf(el);
    if (tag === 'input') return el.type === 'submit' || el.type === 'image' || el.type === 'reset';
    return tag === 'button' && !!el.form && el.type !== 'button';
  }

  function searchForm(el) {
    const marked = (n) => attr(n, 'role') === 'search' || n.localName === 'search';
    const f = el.form ?? closest(el, (n) => n.localName === 'form' || marked(n));
    if (!f) return roleOf(el) === 'searchbox';
    // Nur ein Formular, das allein aus der Suche besteht. Ein Suchfeld in einem Formular mit weiteren Eingaben macht es nicht harmlos.
    const fields = [...(f.elements ?? f.querySelectorAll('input,textarea,select'))].filter((n) => n.localName === 'textarea' || (n.localName === 'input' && !['hidden', 'submit', 'button', 'image', 'reset', 'checkbox', 'radio'].includes(n.type)));
    if (fields.length > 1 || fields.some((n) => n.localName === 'textarea' || n.type === 'password' || n.type === 'file')) return false;
    if (closest(f, marked)) return true;
    return (f.method ?? 'get') === 'get' && fields[0]?.type === 'search';
  }

  function describe(el) {
    const tag = tagOf(el);
    const role = roleOf(el);
    const button = ['button', 'link', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'option', 'tab', 'switch', 'klickbar', 'checkbox', 'radio', 'treeitem'].includes(role);
    const labels = [nameOf(el), norm(attr(el, 'aria-label')), norm(attr(el, 'title'))];
    // „ja“ und „on“ sind bei Kästchen nur der technische Wert, keine Beschriftung
    if (button && !((role === 'checkbox' || role === 'radio') && /^(ja|yes|on|true|\d+)$/i.test(el.value ?? ''))) labels.push(cut(tag === 'input' ? norm(el.value) : textOf(el), 200));
    for (const img of el.querySelectorAll('img[alt]')) labels.push(norm(attr(img, 'alt')));
    let href = '';
    if (tag === 'a' && el.hasAttribute('href')) href = el.href;
    return {
      tag,
      role,
      type: tag === 'input' || tag === 'button' ? el.type : '',
      name: nameOf(el),
      labels: [...new Set(labels.filter(Boolean))],
      inForm: !!(el.form ?? el.closest('form')),
      search: searchForm(el),
      submit: submits(el),
      href,
      editable: el.isContentEditable ? 'rich' : tag === 'textarea' || (tag === 'input' && !['checkbox', 'radio', 'button', 'submit', 'reset', 'file', 'image'].includes(el.type)) ? 'plain' : null,
      multiline: tag === 'textarea' || el.isContentEditable,
      secret: secretKind(el),
      disabled: !!el.disabled || attr(el, 'aria-disabled') === 'true',
      readOnly: !!el.readOnly,
      dialog: dialogName(el),
    };
  }

  function offset(el) {
    let x = 0;
    let y = 0;
    for (let f = view(el)?.frameElement; f; f = view(f)?.frameElement) {
      const r = f.getBoundingClientRect();
      const s = style(f);
      x += r.left + f.clientLeft + parseFloat(s.paddingLeft || '0');
      y += r.top + f.clientTop + parseFloat(s.paddingTop || '0');
    }
    return { x, y };
  }

  /** Was wirklich unter dem Punkt liegt, durch Shadow-Roots und Rahmen hindurch */
  function hitAt(x, y) {
    let root = document;
    let hit = null;
    for (let i = 0; i < 20; i++) {
      const el = root.elementFromPoint(x, y);
      if (!el || el === hit) break;
      hit = el;
      if (el.shadowRoot) root = el.shadowRoot;
      else {
        const d = frameDoc(el);
        if (!d) break;
        const r = el.getBoundingClientRect();
        const s = style(el);
        x -= r.left + el.clientLeft + parseFloat(s.paddingLeft || '0');
        y -= r.top + el.clientTop + parseFloat(s.paddingTop || '0');
        root = d;
      }
    }
    return hit;
  }

  function locate(ref) {
    const el = resolve(ref);
    if (!el) return { error: 'stale' };
    let target = el;
    if (!visible(target)) target = [...(el.labels ?? [])].find(visible) ?? el;
    if (!visible(target)) return { error: 'hidden' };
    target.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    const rects = [...target.getClientRects()].filter((r) => r.width > 0 && r.height > 0);
    let covered = null;
    for (const r of rects) {
      for (const [fx, fy] of [[0.5, 0.5], [0.2, 0.5], [0.8, 0.5], [0.5, 0.2], [0.5, 0.8]]) {
        const o = offset(target);
        const x = o.x + r.left + r.width * fx;
        const y = o.y + r.top + r.height * fy;
        const hit = hitAt(x, y);
        if (!hit) continue;
        const label = closest(hit, (n) => n.localName === 'label');
        if (contains(target, hit) || (label && label.control === el)) {
          const inner = closest(hit, (n) => n === el || n.matches('a[href],button,input,summary,[role=button],[role=link]'));
          return { x, y, info: describe(el), hit: inner && inner !== el ? describe(inner) : null };
        }
        covered = hit;
      }
    }
    if (!covered) return { error: 'hidden' };
    const top = closest(covered, DIALOG) ?? closest(covered, interactive) ?? covered;
    return { error: 'covered', by: DIALOG(top) ? `Dialog „${dialogName(top)}“` : cut(nameOf(top) || top.localName, 60) };
  }

  /** Wo ein Element gerade zu sehen ist, für den Rahmen in der Oberfläche; versteckte Kästchen über ihre Beschriftung */
  function spot(ref) {
    const el = resolve(ref);
    const target = el && (visible(el) ? el : [...(el.labels ?? [])].find(visible));
    if (!target) return null;
    const r = target.getBoundingClientRect();
    if (r.top < 0 || r.left < 0 || r.bottom > innerHeight || r.right > innerWidth) target.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
    const b = target.getBoundingClientRect();
    const o = offset(target);
    return { x: o.x + b.left, y: o.y + b.top, width: b.width, height: b.height };
  }

  function deepActive() {
    let el = document.activeElement;
    for (let i = 0; el && i < 20; i++) {
      if (el.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
      else {
        const d = frameDoc(el);
        if (d?.activeElement) el = d.activeElement;
        else break;
      }
    }
    return el;
  }

  const marks = new WeakMap();

  function focusInfo() {
    const el = deepActive();
    if (!el || el === document.body) return null;
    if (!marks.has(el)) marks.set(el, Math.random().toString(36).slice(2));
    const focus = marks.get(el);
    if (el.localName === 'iframe') return { foreign: true, focus };
    return { ...describe(el), focus };
  }

  function focus(el) {
    view(el)?.frameElement?.focus();
    view(el)?.focus();
    el.focus({ preventScroll: false });
    el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
  }

  /** Für Tasten: nur wenn genau dieses Element danach den Fokus hat, sonst träfe die Taste ein anderes */
  function focusRef(ref) {
    const el = resolve(ref);
    if (!el) return 'stale';
    focus(el);
    return deepActive() === el ? 'ok' : 'nofocus';
  }

  /** Feld fokussieren und die Einfügestelle setzen; mode: replace | append | cursor */
  function prepare(ref, mode) {
    const el = resolve(ref);
    if (!el) return { error: 'stale' };
    const info = describe(el);
    if (info.secret) return { error: 'secret' };
    if (info.disabled || info.readOnly) return { error: 'disabled' };
    if (!info.editable) return { error: 'noteditable' };
    focus(el);
    const active = deepActive();
    if (active !== el && !(info.editable === 'rich' && active?.isContentEditable && active.contains(el))) return { error: 'focus' };
    if (info.editable === 'rich') {
      const doc = el.ownerDocument;
      const sel = doc.getSelection();
      const inside = sel.rangeCount && el.contains(sel.anchorNode);
      if (mode === 'replace' || mode === 'append' || !inside) {
        const range = doc.createRange();
        range.selectNodeContents(el);
        if (mode !== 'replace') {
          // Ans Ende des letzten Absatzes, nicht dahinter
          let last = el.lastElementChild;
          while (last && !/^(br|img|input)$/.test(last.localName) && /^(p|h[1-6]|div|li|ul|ol|blockquote)$/.test(last.localName)) {
            range.selectNodeContents(last);
            last = last.lastElementChild;
          }
          range.collapse(false);
        }
        sel.removeAllRanges();
        sel.addRange(range);
      }
    } else if (mode === 'replace') el.select?.();
    else if (mode === 'append') {
      try {
        el.setSelectionRange(el.value.length, el.value.length);
      } catch {
        /* z. B. E-Mail-Felder kennen keine Auswahl */
      }
    }
    return { kind: info.editable, type: info.type, value: info.editable === 'plain' ? el.value : '' };
  }

  /** Am Seitenende steht oft eine Liste oder Tabelle: Neues gehört dahinter, nicht in den letzten Punkt */
  function leaveBlock() {
    const el = deepActive();
    if (!el?.isContentEditable) return;
    const doc = el.ownerDocument;
    const at = () => {
      const n = doc.getSelection()?.anchorNode;
      return n && el.contains(n) ? closest(n.nodeType === 1 ? n : n.parentElement, (x) => x === el || /^(li|td|th)$/.test(x.localName)) : el;
    };
    // Ein leerer Listenpunkt wird mit einem weiteren Umbruch zum Absatz, wie beim Tippen
    const separator = doc.queryCommandValue('defaultParagraphSeparator');
    doc.execCommand('defaultParagraphSeparator', false, 'p');
    for (let i = 0; i < 8 && at()?.localName === 'li'; i++) if (!doc.execCommand('insertParagraph')) break;
    if (separator) doc.execCommand('defaultParagraphSeparator', false, separator);
    if (at() === el) return;
    const p = doc.createElement('p');
    p.append(doc.createElement('br'));
    el.append(p);
    doc.getSelection().collapse(p, 0);
  }

  function pasteTarget() {
    const el = deepActive();
    if (!el) return null;
    const sel = el.ownerDocument.getSelection();
    let n = sel?.rangeCount ? sel.anchorNode : null;
    if (n && n.nodeType === 3) n = n.parentElement;
    return n && el.contains(n) ? n : el;
  }

  /** Skripte, Handler und javascript:-Verweise entfernen, bevor HTML in die Seite kommt */
  function clean(html) {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    for (const x of doc.querySelectorAll('script,style,iframe,frame,object,embed,form,meta,link,base,svg,math')) x.remove();
    for (const x of doc.body.querySelectorAll('*')) {
      for (const a of [...x.attributes]) {
        if (a.name.startsWith('on') || a.name === 'srcdoc' || (/^(href|src|action|formaction|xlink:href)$/.test(a.name) && /^(javascript|data|vbscript):/i.test(a.value.replace(/[\u0000-\u0020]/g, '')))) x.removeAttribute(a.name);
      }
    }
    return doc.body.innerHTML;
  }

  /** Einfüge-Ereignis, damit Editoren (ProseMirror, TinyMCE, CKEditor …) ihre eigene Übernahme benutzen */
  function paste(rawHtml, text) {
    const target = pasteTarget();
    if (!target || target.localName === 'iframe') return { handled: false, inserted: false };
    // In Passwort- und Kartenfelder wird nie auf diesem Weg geschrieben
    if (secretKind(deepActive())) return { handled: false, inserted: false, secret: true };
    const html = rawHtml ? clean(rawHtml) : '';
    const data = new DataTransfer();
    data.setData('text/plain', text);
    if (html) data.setData('text/html', html);
    const handled = !target.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true, composed: true }));
    if (handled) return { handled, inserted: true };
    if (target.isContentEditable && html) return { handled, inserted: target.ownerDocument.execCommand('insertHTML', false, html) };
    return { handled, inserted: false };
  }

  /** Falls das Einfüge-Ereignis verschluckt wurde, ohne etwas zu ändern */
  function insertHtml(html) {
    const target = pasteTarget();
    if (!target?.isContentEditable || secretKind(deepActive())) return false;
    return target.ownerDocument.execCommand('insertHTML', false, clean(html));
  }

  function content(ref) {
    const el = (ref && els.get(ref)?.isConnected ? els.get(ref) : null) ?? deepActive();
    if (!el || secretKind(el)) return null;
    return {
      text: el.value !== undefined && !el.isContentEditable ? el.value : el.innerText,
      headings: el.querySelectorAll?.('h1,h2,h3,h4,h5,h6').length ?? 0,
      items: el.querySelectorAll?.('li').length ?? 0,
    };
  }

  /** Eine Suche für Prüfung und Auswahl: Beschriftung, dann Wert, dann ein eindeutiger Teil der Beschriftung */
  function findOption(el, wanted) {
    const w = norm(wanted).toLowerCase();
    const opts = [...el.options];
    const label = (o) => norm(o.label).toLowerCase();
    const partial = w ? opts.filter((o) => label(o).includes(w)) : [];
    return opts.find((o) => label(o) === w) ?? opts.find((o) => o.value.toLowerCase() === w) ?? (partial.length === 1 ? partial[0] : null);
  }

  const optionInfo = (o) => ({ label: norm(o.label), value: o.value, index: o.index });
  const optionNames = (el) => [...el.options].map((o) => norm(o.label)).slice(0, 60);

  function option(ref, wanted) {
    const el = resolve(ref);
    if (!el || tagOf(el) !== 'select') return { found: null, options: [] };
    const found = findOption(el, wanted);
    return { found: found ? optionInfo(found) : null, options: optionNames(el) };
  }

  function select(ref, wanted, expected) {
    const el = resolve(ref);
    if (!el) return { error: 'stale' };
    if (tagOf(el) !== 'select') return { error: 'noselect' };
    if (el.disabled) return { error: 'disabled' };
    const same = (o) => !!o && !!expected && JSON.stringify(optionInfo(o)) === JSON.stringify(expected);
    let found = findOption(el, wanted);
    if (!found) return { error: 'nooption', options: optionNames(el) };
    if (!same(found)) return { error: 'changed' };
    focus(el);
    // Ein Handler beim Fokussieren kann die Liste umbauen
    found = findOption(el, wanted);
    if (!same(found)) return { error: 'changed' };
    // Über den Eintrag selbst, nicht über el.value: Werte können doppelt vorkommen
    found.selected = true;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return { value: norm(found.label) };
  }

  /** Zustand eines Felds, wie er in der Elementliste steht */
  function fieldState(ref) {
    const el = resolve(ref);
    if (!el) return null;
    const role = roleOf(el);
    const shown = role === 'combobox' && tagOf(el) !== 'input' && tagOf(el) !== 'select' ? [`Wert: „${cut(textOf(el), 100)}“`] : [];
    return `${ref} ${role} "${nameOf(el)}" (${[...stateOf(el).filter((s) => !s.startsWith('Optionen')), ...shown].join('; ')})`;
  }

  const checked = (ref) => {
    const el = resolve(ref);
    return !!el && (el.checked === true || attr(el, 'aria-checked') === 'true');
  };

  /** Auswahlpunkt derselben Gruppe mit dieser Beschriftung */
  function radio(ref, wanted) {
    const el = resolve(ref);
    if (!el) return null;
    const w = norm(wanted).toLowerCase();
    const group = tagOf(el) === 'input' && el.name ? [...(el.form ?? document).querySelectorAll('input[type=radio]')].filter((r) => r.name === el.name && r.form === el.form) : [...(closest(el, (n) => attr(n, 'role') === 'radiogroup') ?? document).querySelectorAll('[role=radio]')];
    const hit = group.find((r) => nameOf(r).toLowerCase() === w) ?? group.find((r) => String(r.value ?? '').toLowerCase() === w);
    return { ref: hit ? idFor(hit) : null, options: group.map(nameOf) };
  }

  /** Eintrag einer aufgeklappten, selbst gebauten Auswahlliste */
  function choice(ref, wanted) {
    const field = els.get(ref);
    const w = norm(wanted).toLowerCase();
    const items = [...walk(document)].filter((el) => el !== field && (/^(option|treeitem|menuitemradio)$/.test(attr(el, 'role')) || (el.localName === 'li' && closest(el, (n) => attr(n, 'role') === 'listbox'))) && visible(el));
    const same = items.filter((el) => textOf(el).toLowerCase() === w);
    const part = items.filter((el) => textOf(el).toLowerCase().includes(w));
    const hit = same[0] ?? (w && part.length === 1 ? part[0] : null);
    return { ref: hit ? idFor(hit) : null, options: items.slice(0, 40).map((el) => cut(textOf(el), 60)) };
  }

  const usable = (el) => visible(el) && !el.disabled && attr(el, 'aria-disabled') !== 'true' && !/(^|[\s_-])disabled([\s_-]|$)/i.test(`${attr(el, 'class')} ${attr(el.parentElement ?? el, 'class')}`);

  /** Knopf zum Weiterblättern: Kennung oder Beschriftung; nach dem Neuladen einer Seite gilt nur noch die Beschriftung */
  function pager(wanted) {
    const w = norm(wanted).toLowerCase();
    let el = resolve(wanted);
    if (!el) {
      const all = [...walk(document)].filter((n) => interactive(n) && nameOf(n));
      const plain = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}>›»→]+/gu, ' ').trim();
      el = all.find((n) => nameOf(n).toLowerCase() === w) ?? (plain(w) ? all.find((n) => plain(nameOf(n)) === plain(w)) : null) ?? null;
    }
    if (!el) return { missing: true };
    return { ref: idFor(el), name: nameOf(el), usable: usable(el) };
  }

  /** Alle Verweise, die gebaut sind wie dieser: gleiche Stelle im Aufbau, Adresse nur an einer Stelle anders */
  function similarLinks(wanted, pattern) {
    if (sensitive()) return { auth: true };
    const p = pattern ? {} : pager(wanted);
    const a = p.ref && closest(resolve(p.ref), (n) => tagOf(n) === 'a' && n.href);
    if (!a && !pattern) return { missing: true };
    const parts = (href) => {
      const u = new URL(href);
      return [u.origin, ...u.pathname.split('/'), ...[...u.searchParams].flat(), '#', ...u.hash.slice(1).split(/[/?&=]/)];
    };
    const place = (el) => {
      const cell = closest(el, (n) => /^(td|th)$/.test(n.localName));
      const chain = [];
      for (let n = el.parentElement; n && chain.length < 3; n = n.parentElement) chain.push(n.localName);
      return `${chain.join('<')} ${cell?.cellIndex ?? ''}`;
    };
    // Auf den folgenden Seiten der Liste gilt das Muster der ersten
    const { href, at } = pattern ?? { href: a.href, at: place(a) };
    const base = parts(href);
    const seen = new Set();
    const out = [];
    for (const el of walk(document)) {
      if (tagOf(el) !== 'a' || !el.href || !/^https?:/.test(el.href) || !visible(el) || place(el) !== at || seen.has(el.href)) continue;
      const q = parts(el.href);
      if (q[0] !== base[0] || q.length !== base.length || q.filter((x, i) => x !== base[i]).length > 1) continue;
      seen.add(el.href);
      const row = closest(el, (n) => n.localName === 'tr');
      const t = row && closest(row, (n) => n.localName === 'table');
      const rows = t ? tableRows(t, textOf) : [];
      const cells = row ? [...row.cells].map(textOf) : [];
      out.push({ name: cut(nameOf(el) || textOf(el), 200), href: el.href, head: cells.length && rows[0]?.length === cells.length && rows[0].join() !== cells.join() ? rows[0] : null, cells });
    }
    return { links: out, pattern: { href, at }, lang: (document.documentElement.lang || 'de').slice(0, 5) };
  }

  /** Größte Gruppe gleichartiger Verweise außerhalb der Navigation: vermutlich eine Liste mit Unterseiten */
  function detailGroup() {
    if (sensitive()) return null;
    const groups = new Map();
    for (const el of walk(document)) {
      if (tagOf(el) !== 'a' || !el.href || !/^https?:/.test(el.href) || el.href.split('#')[0] === location.href.split('#')[0] || !visible(el)) continue;
      if (closest(el, (n) => /^(nav|header|footer|aside)$/.test(n.localName) || /^(navigation|banner|contentinfo|menu|menubar|tablist)$/.test(attr(n, 'role')))) continue;
      const u = new URL(el.href);
      if (u.origin !== location.origin) continue;
      const key = `${u.pathname.replace(/[^/]*$/, '')} ${[...u.searchParams.keys()]} ${el.parentElement?.localName} ${closest(el, (n) => /^(td|th)$/.test(n.localName))?.cellIndex ?? ''}`;
      const g = groups.get(key) ?? new Map();
      g.set(el.href, el);
      groups.set(key, g);
    }
    const best = [...groups.values()].sort((a, b) => b.size - a.size)[0];
    // Reine Seitenzahlen einer Blätterleiste sind keine Unterseiten
    if (!best || best.size < 4 || [...best.values()].every((el) => /^\W*\d{0,4}\W*$/.test(textOf(el)))) return null;
    return { ref: idFor(best.values().next().value), count: best.size };
  }

  /** Angaben einer Einzelseite als Beschriftung und Wert */
  function pairs(fields) {
    if (sensitive()) return { auth: true };
    const out = [];
    const add = (k, v) => {
      const key = cut(norm(k).replace(/\s*[:*]+$/, ''), 60);
      if (key && !out.some((x) => x[0] === key)) out.push([key, cut(norm(v), 2000)]);
    };
    const inside = (el) => closest(el, (n) => /^(nav|header|footer)$/.test(n.localName) || /^(navigation|banner|contentinfo)$/.test(attr(n, 'role')));
    for (const el of walk(document)) {
      if (!visible(el) || inside(el)) continue;
      const tag = tagOf(el);
      if (tag === 'dt') {
        const dd = el.nextElementSibling;
        if (dd?.localName === 'dd') add(textOf(el), textOf(dd));
      } else if (tag === 'tr') {
        if (el.cells.length === 2 && el.cells[1].localName === 'td' && !el.querySelector('table') && [...el.closest('table').rows].every((r) => r.cells.length <= 2) && el.closest('table').rows[0].querySelectorAll('th').length < 2) add(textOf(el.cells[0]), textOf(el.cells[1]));
      } else if (/^(input|select|textarea)$/.test(tag)) {
        if (secretKind(el) || /^(hidden|submit|button|search|reset|image|file)$/.test(el.type)) continue;
        const value = el.type === 'checkbox' ? (el.checked ? 'ja' : 'nein') : el.type === 'radio' ? null : tag === 'select' ? (el.selectedOptions[0]?.label ?? '') : el.value;
        if (value !== null && nameOf(el)) add(nameOf(el), value);
      } else if (/^(p|li|div|span)$/.test(tag) && !el.querySelector('p,li,div,table,ul,ol,dl,input,select,textarea')) {
        for (const line of String(el.innerText ?? '').split('\n')) {
          const m = /^\s*([^:]{2,40}):\s+(\S.{0,1900})$/.exec(line);
          if (m && !/^https?$/i.test(m[1])) add(m[1], m[2]);
        }
      }
    }
    // Ausdrücklich gewünschte Angaben, die nur optisch nebeneinander stehen
    for (const f of fields ?? []) {
      const w = norm(f).toLowerCase();
      if (out.some(([k]) => k.toLowerCase() === w)) continue;
      for (const el of walk(document)) {
        if (el.children.length || norm(el.textContent).replace(/\s*:$/, '').toLowerCase() !== w || !visible(el) || inside(el)) continue;
        const next = el.nextElementSibling ?? el.parentElement?.nextElementSibling;
        if (next && visible(next) && !next.querySelector('input[type=password]')) {
          add(f, textOf(next));
          break;
        }
      }
    }
    return { pairs: out.slice(0, 60) };
  }

  /** Vor einem Bild: geschützte Felder und fremde Rahmen kurz ausblenden */
  let hidden = [];
  function cover() {
    uncover();
    for (const el of walk(document)) {
      const frame = (el.localName === 'iframe' || el.localName === 'frame') && !frameDoc(el);
      if (!frame && !(secretKind(el) && el.value)) continue;
      hidden.push([el, el.style.getPropertyValue('visibility'), el.style.getPropertyPriority('visibility')]);
      el.style.setProperty('visibility', 'hidden', 'important');
    }
    return hidden.length;
  }
  function uncover() {
    for (const [el, value, priority] of hidden) {
      if (value) el.style.setProperty('visibility', value, priority);
      else el.style.removeProperty('visibility');
    }
    hidden = [];
  }

  /** Datums-, Zeit- und ähnliche Felder nehmen keine getippten Zeichen, sondern nur den Wert */
  function setValue(ref, value) {
    const el = resolve(ref);
    if (!el) return { error: 'stale' };
    if (secretKind(el)) return { error: 'secret' };
    let v = String(value).trim();
    const de = /^(\d{1,2})\.(\d{1,2})\.(\d{4})(.*)$/.exec(v);
    if (de && (el.type === 'date' || el.type === 'datetime-local')) v = `${de[3]}-${de[2].padStart(2, '0')}-${de[1].padStart(2, '0')}${de[4] ? `T${de[4].trim()}` : ''}`;
    focus(el);
    el.value = v;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return el.value ? { value: el.value } : { error: 'format' };
  }

  const scrollable = (el) => el.scrollHeight > el.clientHeight + 4 && /(auto|scroll)/.test(style(el).overflowY);

  function scroll(ref, direction) {
    let box = null;
    if (ref) {
      const el = resolve(ref);
      if (!el) return { error: 'stale' };
      box = closest(el, scrollable);
    }
    const root = document.scrollingElement;
    if (!box && root && root.scrollHeight > root.clientHeight + 4) box = root;
    if (!box) {
      let best = 0;
      for (const el of walk(document)) {
        const area = el.clientWidth * el.clientHeight;
        if (area > best && scrollable(el)) {
          best = area;
          box = el;
        }
      }
    }
    if (!box) return { moved: false };
    const before = box.scrollTop + box.scrollLeft;
    const h = box.clientHeight * 0.85;
    if (direction === 'top') box.scrollTo({ top: 0, behavior: 'instant' });
    else if (direction === 'bottom') box.scrollTo({ top: box.scrollHeight, behavior: 'instant' });
    else if (direction === 'left' || direction === 'right') box.scrollBy({ left: (direction === 'left' ? -1 : 1) * box.clientWidth * 0.85, behavior: 'instant' });
    else box.scrollBy({ top: direction === 'up' ? -h : h, behavior: 'instant' });
    return { moved: box.scrollTop + box.scrollLeft !== before, atEnd: box.scrollTop + box.clientHeight >= box.scrollHeight - 4 };
  }

  const has = (ref) => !!els.get(ref)?.isConnected;

  /** Wartet, bis sich die Seite eine Weile nicht mehr ändert */
  const quiet = (idle, max) =>
    new Promise((done) => {
      let timer;
      const finish = () => {
        observer.disconnect();
        clearTimeout(timer);
        clearTimeout(limit);
        done(true);
      };
      const arm = () => {
        clearTimeout(timer);
        timer = setTimeout(finish, idle);
      };
      const observer = new MutationObserver(arm);
      const options = { subtree: true, childList: true, characterData: true, attributes: true };
      observer.observe(document, options);
      for (const el of walk(document)) {
        const d = frameDoc(el);
        if (d) observer.observe(d, options);
      }
      const limit = setTimeout(finish, max);
      arm();
    });

  // ───────────── Für die Bedienung durch den Nutzer ─────────────

  function cursorAt(x, y) {
    const el = hitAt(x, y);
    if (!el) return 'default';
    const c = style(el).cursor;
    if (c !== 'auto') return c.startsWith('url(') ? 'default' : c;
    if (el.isContentEditable || el.localName === 'textarea' || (el.localName === 'input' && !['button', 'submit', 'checkbox', 'radio', 'range', 'color', 'file'].includes(el.type))) return 'text';
    return closest(el, (n) => n.localName === 'a' && n.hasAttribute('href')) ? 'pointer' : 'default';
  }

  function selection() {
    const el = deepActive();
    if (el && (el.localName === 'input' || el.localName === 'textarea')) {
      if (secretKind(el)) return { text: '', html: '' };
      return { text: el.value.slice(el.selectionStart ?? 0, el.selectionEnd ?? 0), html: '', editable: !el.readOnly && !el.disabled };
    }
    const doc = el?.ownerDocument ?? document;
    const sel = doc.getSelection();
    if (!sel || sel.isCollapsed) return { text: '', html: '' };
    const box = doc.createElement('div');
    for (let i = 0; i < sel.rangeCount; i++) box.append(sel.getRangeAt(i).cloneContents());
    for (const x of box.querySelectorAll('script,style,input')) x.remove();
    const anchor = sel.anchorNode?.nodeType === 1 ? sel.anchorNode : sel.anchorNode?.parentElement;
    return { text: sel.toString(), html: box.innerHTML, editable: !!anchor?.isContentEditable };
  }

  /** Dateien in ein <input type="file"> setzen (ohne gemeinsamen Dateisystemzugriff) */
  function upload(ref, files) {
    const el = resolve(ref);
    if (!el) return { error: 'stale' };
    if (tagOf(el) !== 'input' || el.type !== 'file') return { error: 'not-file' };
    if (el.disabled) return { error: 'disabled' };
    if (files.length > 1 && !el.multiple) return { error: 'single-only' };
    const dt = new DataTransfer();
    for (const f of files) {
      const bin = atob(f.data);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      dt.items.add(new File([bytes], f.name, { type: f.type || 'application/octet-stream' }));
    }
    el.files = dt.files;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return { ok: true, names: [...el.files].map((f) => f.name) };
  }

  /** Datei (blob: oder gleiche Herkunft) mit den Cookies des Tabs laden */
  async function fetchBlob(url, maxBytes) {
    try {
      const res = await fetch(url, { credentials: 'include' });
      if (!res.ok) return { error: `HTTP ${res.status}` };
      const len = Number(res.headers.get('content-length') || '0');
      if (len > maxBytes) return { error: 'too-large' };
      const buf = await res.arrayBuffer();
      if (buf.byteLength > maxBytes) return { error: 'too-large' };
      const bytes = new Uint8Array(buf);
      let bin = '';
      for (let i = 0; i < bytes.length; i += 16384) bin += String.fromCharCode(...bytes.subarray(i, i + 16384));
      const disp = res.headers.get('content-disposition') || '';
      const utf = /filename\*=UTF-8''([^;\s]+)/i.exec(disp)?.[1];
      const plain = /filename="([^"]+)"|filename=([^;\s]+)/i.exec(disp);
      const filename = utf ? decodeURIComponent(utf) : (plain?.[1] || plain?.[2] || '');
      const mime = (res.headers.get('content-type') || 'application/octet-stream').split(';')[0].trim();
      return { ok: true, data: btoa(bin), mime, filename, size: buf.byteLength };
    } catch (e) {
      return { error: String(e?.message || e || 'fetch-failed') };
    }
  }

  globalThis.__bh = { sensitive, snapshot, locate, spot, describeRef: (ref) => (resolve(ref) ? describe(resolve(ref)) : null), focusRef, focusInfo, prepare, paste, insertHtml, quiet, content, select, option, setValue, scroll, has, cursorAt, selection, tables, leaveBlock, fieldState, checked, radio, choice, pager, similarLinks, detailGroup, pairs, cover, uncover, upload, fetchBlob };
})();

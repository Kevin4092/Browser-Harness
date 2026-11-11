// Pyodide-Kern: läuft innerhalb eines Workers (Browser: Web Worker, Node: worker_threads).
// Bewusst als reines JavaScript (mit Typdatei python.core.d.mts), damit derselbe Code ohne
// Build-Stufe in beiden Umgebungen geladen werden kann (Node lädt keine .ts-Dateien im Worker).

export const WORK = '/work';

/** Importname → PyPI-Name der Pakete, die als Wheel aus dem eigenen Pyodide-Verzeichnis kommen */
const EXTRA_DISTS = {
  docx: 'python-docx',
  pptx: 'python-pptx',
  xlsxwriter: 'XlsxWriter',
  openpyxl: 'openpyxl',
  et_xmlfile: 'et-xmlfile',
};
/** Abhängigkeiten der Extra-Pakete, die Pyodide selbst mitbringt */
const EXTRA_DEPS = {
  'python-docx': ['lxml', 'typing-extensions'],
  'python-pptx': ['lxml', 'pillow', 'typing-extensions'],
  XlsxWriter: [],
  openpyxl: [],
  'et-xmlfile': [],
};

const HARNESS = `
import sys, os, io, json, base64, traceback

_INTERNAL = ('/_pyodide/', 'pyodide/code.py', 'pyodide/webloop.py', '/asyncio/', '<exec>')

def _bh_format_error(e):
    try:
        tb = traceback.TracebackException.from_exception(e)
        frames = [f for f in tb.stack if not any(m in (f.filename or '') for m in _INTERNAL)]
        tb.stack = traceback.StackSummary.from_list(frames)
        lines = ''.join(tb.format()).rstrip().splitlines()
    except Exception:
        lines = [f'{type(e).__name__}: {e}']
    if len(lines) > 40:
        lines = lines[:6] + ['  ... (gekürzt) ...'] + lines[-30:]
    return '\\n'.join(lines)

def _bh_collect_images():
    out = []
    plt = sys.modules.get('matplotlib.pyplot')
    if plt is None:
        return out
    try:
        for n in list(plt.get_fignums()):
            buf = io.BytesIO()
            plt.figure(n).savefig(buf, format='png', dpi=100, bbox_inches='tight')
            out.append('data:image/png;base64,' + base64.b64encode(buf.getvalue()).decode('ascii'))
        plt.close('all')
    except Exception as ex:
        print('Hinweis: Diagramm konnte nicht erzeugt werden: ' + str(ex), file=sys.stderr)
    return out

def _bh_setup_matplotlib():
    os.environ['MPLBACKEND'] = 'Agg'
    try:
        import matplotlib
        matplotlib.use('Agg', force=True)
        import matplotlib.pyplot as plt
        plt.show = lambda *a, **k: None
    except Exception:
        pass

async def __bh_run(code, cwd, argv, wants_mpl):
    from pyodide.code import eval_code_async
    sys.dont_write_bytecode = True
    old_path = list(sys.path)
    sys.argv = list(argv)
    result = None
    error = None
    try:
        os.chdir(cwd)
        sys.path.insert(0, cwd)
        if wants_mpl:
            _bh_setup_matplotlib()
        ns = {'__name__': '__main__'}
        r = await eval_code_async(code, ns, filename='<skript>')
        if r is not None:
            result = repr(r)
    except SystemExit as e:
        if e.code not in (None, 0):
            error = 'SystemExit: ' + str(e.code)
    except BaseException as e:
        error = _bh_format_error(e)
    finally:
        try:
            sys.stdout.flush()
            sys.stderr.flush()
        except Exception:
            pass
    images = _bh_collect_images()
    sys.path[:] = old_path
    for name, mod in list(sys.modules.items()):
        f = getattr(mod, '__file__', None)
        if isinstance(f, str) and f.startswith('/work/'):
            sys.modules.pop(name, None)
    try:
        os.chdir('/work')
    except Exception:
        pass
    return json.dumps({'result': result, 'error': error, 'images': images})
`;

function mtimeOf(st) {
  const m = st.mtime;
  return m instanceof Date ? m.getTime() : Number(m);
}

/** Alle Dateien und Ordner unter /work: Pfad → "Größe:mtime" */
function scan(FS) {
  const files = new Map();
  const dirs = new Set();
  const walk = (dir, rel) => {
    let names;
    try {
      names = FS.readdir(dir);
    } catch {
      return;
    }
    for (const name of names) {
      if (name === '.' || name === '..') continue;
      const full = `${dir}/${name}`;
      const r = rel ? `${rel}/${name}` : name;
      let st;
      try {
        st = FS.lstat(full);
      } catch {
        continue;
      }
      if (FS.isDir(st.mode)) {
        dirs.add(r);
        walk(full, r);
      } else if (FS.isFile(st.mode)) {
        files.set(r, `${st.size}:${mtimeOf(st)}`);
      }
    }
  };
  walk(WORK, '');
  return { files, dirs };
}

function rmTree(FS, path) {
  let st;
  try {
    st = FS.lstat(path);
  } catch {
    return;
  }
  if (FS.isDir(st.mode)) {
    for (const n of FS.readdir(path)) if (n !== '.' && n !== '..') rmTree(FS, `${path}/${n}`);
    try {
      FS.rmdir(path);
    } catch {}
  } else {
    try {
      FS.unlink(path);
    } catch {}
  }
}

function normName(file) {
  return file.toLowerCase().replace(/[-.]/g, '_');
}

/**
 * Erzeugt den Host. `env`:
 *  - loadPyodide(options): Pyodide-Ladefunktion
 *  - indexURL: Ort der Pyodide-Dateien
 *  - packages: beim Start vorzuladende Pakete
 *  - fetchBytes(url): Uint8Array oder null (nicht gefunden)
 *  - post(msg, transfer?): Nachricht an den Haupt-Thread
 */
export function createPythonHost(env) {
  let pyodide = null;
  let micropipReady = false;
  const installed = new Set();
  let currentId = 0;
  let wheelManifest; // undefined = noch nicht geladen, null = nicht vorhanden

  const post = (msg, transfer) => env.post(msg, transfer);
  const warn = (text) => post({ type: 'output', id: currentId, stream: 'stderr', text });

  // Ladehinweise von Pyodide („Loading micropip …“) nicht in die Ausgabe des Nutzers mischen
  const QUIET = { messageCallback: () => {}, errorCallback: (m) => post({ type: 'output', id: currentId, stream: 'stderr', text: `${m}\n` }) };

  async function init() {
    pyodide = await env.loadPyodide({ indexURL: env.indexURL });
    pyodide.setStdout({ batched: (text) => post({ type: 'output', id: currentId, stream: 'stdout', text: `${text}\n` }) });
    pyodide.setStderr({ batched: (text) => post({ type: 'output', id: currentId, stream: 'stderr', text: `${text}\n` }) });
    pyodide.setStdin({ stdin: () => undefined });
    pyodide.FS.mkdirTree(WORK);
    pyodide.runPython(HARNESS);
    if (env.packages?.length) await pyodide.loadPackage(env.packages, QUIET);
  }

  async function ensureMicropip() {
    if (micropipReady) return;
    await pyodide.loadPackage('micropip', QUIET);
    micropipReady = true;
  }

  async function readManifest() {
    if (wheelManifest !== undefined) return wheelManifest;
    try {
      const bytes = await env.fetchBytes(`${env.indexURL}wheels/manifest.json`);
      wheelManifest = bytes ? JSON.parse(new TextDecoder().decode(bytes)) : null;
    } catch {
      wheelManifest = null;
    }
    return wheelManifest;
  }

  /** Installiert ein Zusatzpaket: erst Wheel aus dem eigenen Verzeichnis, sonst PyPI. */
  async function installExtra(dist) {
    if (installed.has(dist)) return;
    await ensureMicropip();
    const deps = EXTRA_DEPS[dist] ?? [];
    if (deps.length) await pyodide.loadPackage(deps, QUIET);
    if (dist === 'python-pptx') await installExtra('XlsxWriter');
    if (dist === 'openpyxl') await installExtra('et-xmlfile');
    const micropip = pyodide.pyimport('micropip');
    try {
      const manifest = await readManifest();
      const wanted = normName(dist) + '_';
      const file = manifest?.wheels?.find((w) => normName(w).startsWith(wanted));
      if (file) {
        const bytes = await env.fetchBytes(`${env.indexURL}wheels/${file}`);
        if (!bytes) throw new Error(`Wheel ${file} nicht erreichbar`);
        pyodide.FS.mkdirTree('/tmp/wheels');
        pyodide.FS.writeFile(`/tmp/wheels/${file}`, bytes);
        await micropip.install(`emfs:/tmp/wheels/${file}`, { deps: false });
      } else {
        await micropip.install(dist, { deps: false });
      }
      installed.add(dist);
    } finally {
      micropip.destroy?.();
    }
  }

  async function ensurePackages(code) {
    try {
      await pyodide.loadPackagesFromImports(code, QUIET);
    } catch (e) {
      warn(`Hinweis: Pakete konnten nicht geladen werden: ${e?.message ?? e}\n`);
    }
    const wanted = new Set();
    const re = /^[ \t]*(?:from|import)[ \t]+([A-Za-z_][\w]*)/gm;
    for (let m; (m = re.exec(code)); ) {
      const dist = EXTRA_DISTS[m[1].toLowerCase()];
      if (dist) wanted.add(dist);
    }
    // pandas braucht openpyxl für Excel, ohne dass es im Code importiert wird
    if (/read_excel|to_excel|ExcelWriter|ExcelFile/.test(code)) wanted.add('openpyxl');
    for (const dist of wanted) {
      try {
        await installExtra(dist);
      } catch (e) {
        warn(`Hinweis: Paket ${dist} konnte nicht installiert werden (kein Wheel im Pyodide-Verzeichnis und PyPI nicht erreichbar): ${e?.message ?? e}\n`);
      }
    }
  }

  function applySync(msg) {
    const FS = pyodide.FS;
    if (msg.reset) {
      for (const n of FS.readdir(WORK)) if (n !== '.' && n !== '..') rmTree(FS, `${WORK}/${n}`);
    }
    for (const p of msg.remove ?? []) rmTree(FS, `${WORK}/${p}`);
    for (const d of msg.removeDirs ?? []) rmTree(FS, `${WORK}/${d}`);
    for (const d of msg.dirs ?? []) FS.mkdirTree(`${WORK}/${d}`);
    for (const f of msg.put ?? []) {
      const full = `${WORK}/${f.path}`;
      const i = full.lastIndexOf('/');
      FS.mkdirTree(full.slice(0, i));
      try {
        const st = FS.lstat(full);
        if (FS.isDir(st.mode)) rmTree(FS, full);
      } catch {}
      FS.writeFile(full, f.data);
      if (f.mtime) FS.utime(full, f.mtime, f.mtime);
    }
  }

  async function run(msg) {
    currentId = msg.id;
    const FS = pyodide.FS;
    applySync(msg);
    const before = scan(FS);
    const wantsMpl = /\b(matplotlib|pylab|seaborn)\b/.test(msg.code);
    await ensurePackages(msg.code);

    const cwd = msg.cwd ? `${WORK}/${msg.cwd}` : WORK;
    try {
      FS.mkdirTree(cwd);
    } catch {}
    let parsed = { result: null, error: null, images: [] };
    try {
      const fn = pyodide.globals.get('__bh_run');
      const argv = pyodide.toPy(msg.argv ?? ['-c']);
      try {
        parsed = JSON.parse(await fn(msg.code, cwd, argv, wantsMpl));
      } finally {
        argv.destroy?.();
        fn.destroy?.();
      }
    } catch (e) {
      parsed = { result: null, error: String(e?.message ?? e), images: [] };
    }

    const after = scan(FS);
    const changes = [];
    const transfer = [];
    for (const [p, sig] of after.files) {
      const old = before.files.get(p);
      if (old === sig) continue;
      const data = FS.readFile(`${WORK}/${p}`);
      changes.push({ path: p, change: old === undefined ? 'created' : 'modified', data });
      transfer.push(data.buffer);
    }
    for (const p of before.files.keys()) {
      if (!after.files.has(p)) changes.push({ path: p, change: 'deleted' });
    }
    const dirsCreated = [...after.dirs].filter((d) => !before.dirs.has(d));
    const dirsRemoved = [...before.dirs].filter((d) => !after.dirs.has(d));
    post(
      {
        type: 'done',
        id: msg.id,
        result: parsed.result ?? undefined,
        error: parsed.error ?? undefined,
        images: parsed.images?.length ? parsed.images : undefined,
        changes,
        dirsCreated,
        dirsRemoved,
      },
      transfer,
    );
  }

  return {
    async handle(msg) {
      try {
        if (msg.type === 'init') {
          await init();
          post({ type: 'ready' });
        } else if (msg.type === 'run') {
          await run(msg);
        }
      } catch (e) {
        post({ type: msg.type === 'init' ? 'init-error' : 'done', id: msg.id, error: String(e?.stack ?? e?.message ?? e), changes: [], dirsCreated: [], dirsRemoved: [] });
      }
    },
  };
}

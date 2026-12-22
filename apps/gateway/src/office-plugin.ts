/**
 * Kleines Plugin im Office-Editor: nimmt Befehle der Web-App entgegen und führt sie im offenen Dokument aus.
 * Es läuft unsichtbar in einem Rahmen im Editor, spricht nur mit dem obersten Fenster und nur, wenn dieses vom selben
 * Ursprung stammt. Den Code, den der Editor beim Start zum Auswerten schickt, führt es bewusst nicht aus.
 */
export const PLUGIN_GUID = 'asc.{5C1D6B2E-8A47-4C93-9E0B-7F1A2B3C4D5E}';

export const PLUGIN_CONFIG = {
  name: 'Browser Harness',
  guid: PLUGIN_GUID,
  version: '1.0.0',
  variations: [
    {
      description: 'Verbindung zum Browser Harness',
      url: 'index.html',
      icons: [],
      isViewer: true,
      EditorsSupport: ['word', 'cell', 'slide'],
      type: 'system',
      isVisual: false,
      isModal: false,
      isInsideMode: false,
      isSystem: true,
      initDataType: 'none',
      initData: '',
      buttons: [],
    },
  ],
};

export const PLUGIN_HTML = '<!doctype html><html lang="de"><head><meta charset="utf-8"><title>Browser Harness</title><script src="plugin.js"></script></head><body></body></html>';

export const PLUGIN_JS = `(() => {
  'use strict';
  const guid = ${JSON.stringify(PLUGIN_GUID)};
  const app = location.origin;
  let info = null;
  let busy = null;
  const queue = [];
  const toEditor = (m) => parent.postMessage(JSON.stringify(Object.assign({}, info, { guid }, m)), '*');
  const toApp = (m) => top.postMessage(Object.assign({ bhOffice: true }, m), app);
  const next = () => {
    if (busy || !info || !queue.length) return;
    busy = queue.shift();
    if (busy.method) toEditor({ type: 'method', methodName: busy.method, data: busy.params || [] });
    else toEditor({ type: 'command', data: busy.code, recalculate: busy.recalculate !== false });
  };
  const done = (result) => {
    if (!busy) return;
    toApp({ id: busy.id, result });
    busy = null;
    next();
  };
  addEventListener('message', (e) => {
    if (e.source === top && e.origin === app && e.data && e.data.bhOffice) {
      queue.push(e.data);
      return next();
    }
    if (e.source !== parent || typeof e.data !== 'string') return;
    let m;
    try { m = JSON.parse(e.data); } catch { return; }
    if (m.guid !== guid) return;
    if (m.type === 'plugin_init') parent.postMessage(JSON.stringify({ guid, type: 'initialize_internal' }), '*');
    else if (m.type === 'init') { info = m; delete info.data; toApp({ ready: true }); next(); }
    else if (m.type === 'onCommandCallback') done(m.commandReturnData);
    else if (m.type === 'onMethodReturn') done(m.methodReturnData);
  });
  addEventListener('load', () => parent.postMessage(JSON.stringify({ guid, type: 'initialize' }), '*'));
})();
`;

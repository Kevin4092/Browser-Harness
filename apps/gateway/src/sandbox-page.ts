/**
 * Vorschauseite für HTML, Diagramme und Formeln im Chat. Die Web-App bettet sie als
 * <iframe sandbox="allow-scripts" src="/sandbox/html"> ein (ohne allow-same-origin: opaker Ursprung,
 * kein Zugriff auf Cookies oder die App). Eigene, bewusst lockere CSP nur für diese Route.
 *
 * WebRTC und WebTransport gehen an der CSP vorbei (die Direktive webrtc setzt Chromium noch nicht um). Die Sperre
 * unten läuft deshalb vor document.write und entfernt die Konstruktoren unüberschreibbar. Unterrahmen hätten eigene,
 * ungesperrte Konstruktoren und werden darum sofort wieder entfernt; blob:-Adressen gibt es nur für Medien, sonst
 * ließe sich der Rahmen auf ein frisches Dokument ohne Sperre leiten.
 */
export const SANDBOX_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  'img-src data: blob:',
  'font-src data:',
  "connect-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
  "webrtc 'block'",
  "frame-ancestors 'self'",
].join('; ');

export const SANDBOX_HTML = `<!doctype html>
<html lang="de">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Vorschau</title>
<style>html,body{margin:0;padding:0;background:transparent}</style>
<script>
(function () {
  var call = Function.prototype.call;
  var define = Object.defineProperty;
  function lock(target, name, value) {
    define(target, name, { value: value, writable: false, configurable: false });
  }
  Object.getOwnPropertyNames(window).forEach(function (name) {
    if (/^(webkit|moz)?(RTC|WebTransport)/.test(name)) lock(window, name, undefined);
  });
  ['RTCPeerConnection', 'webkitRTCPeerConnection', 'mozRTCPeerConnection', 'RTCDataChannel', 'WebTransport'].forEach(function (name) {
    lock(window, name, undefined);
  });
  if (Element.prototype.setHTMLUnsafe) lock(Element.prototype, 'setHTMLUnsafe', undefined);
  if (window.ShadowRoot && ShadowRoot.prototype.setHTMLUnsafe) lock(ShadowRoot.prototype, 'setHTMLUnsafe', undefined);
  if (Document.parseHTMLUnsafe) lock(Document, 'parseHTMLUnsafe', undefined);

  // blob:-Adressen nur für Bilder, Töne, Videos und Schriften
  var test = call.bind(RegExp.prototype.test);
  var blobType = call.bind(Object.getOwnPropertyDescriptor(Blob.prototype, 'type').get);
  var createUrl = URL.createObjectURL;
  lock(URL, 'createObjectURL', function (blob) {
    if (!(blob instanceof Blob) || !test(/^(image\\/(png|jpeg|gif|webp|bmp)|audio\\/|video\\/|font\\/)/, blobType(blob))) return '';
    return createUrl(blob);
  });

  // Unterrahmen sofort entfernen, bevor sie laden (auch in Schattenbäumen)
  var FRAMES = 'iframe,frame,object,embed,fencedframe,portal';
  function getter(proto, name) {
    return call.bind(Object.getOwnPropertyDescriptor(proto, name).get);
  }
  var added = getter(MutationRecord.prototype, 'addedNodes');
  var count = getter(NodeList.prototype, 'length');
  var type = getter(Node.prototype, 'nodeType');
  var matches = call.bind(Element.prototype.matches);
  var remove = call.bind(Element.prototype.remove);
  var find = call.bind(Element.prototype.querySelectorAll);
  var observe = call.bind(MutationObserver.prototype.observe);
  var watcher = new MutationObserver(function (records) {
    for (var i = 0; i < records.length; i++) {
      var nodes = added(records[i]);
      for (var j = 0; j < count(nodes); j++) {
        var node = nodes[j];
        if (type(node) !== 1) continue;
        if (matches(node, FRAMES)) {
          remove(node);
          continue;
        }
        var inner = find(node, FRAMES);
        for (var k = count(inner) - 1; k >= 0; k--) remove(inner[k]);
      }
    }
  });
  var tree = { childList: true, subtree: true };
  observe(watcher, document, tree);
  var attach = call.bind(Element.prototype.attachShadow);
  lock(Element.prototype, 'attachShadow', function (options) {
    var root = attach(this, options);
    observe(watcher, root, tree);
    return root;
  });

  // Deklarative (geschlossene) Schattenbäume sähe der Wächter nicht: Attribut unkenntlich machen.
  // Das Leerzeichen am Ende verhindert, dass es sich aus mehreren write-Aufrufen zusammensetzt.
  var replace = call.bind(String.prototype.replace);
  function defuse(html) {
    return replace(String(html), /shadowroot/gi, 'data-gesperrt');
  }
  var write = call.bind(Document.prototype.write);
  var join = call.bind(Array.prototype.join);
  lock(Document.prototype, 'write', function () {
    write(this, defuse(join(arguments, '')) + ' ');
  });
  lock(Document.prototype, 'writeln', function () {
    write(this, defuse(join(arguments, '')) + '\\n');
  });

  var last = -1;
  var observer = null;
  function report() {
    var h = Math.ceil(Math.max(document.documentElement ? document.documentElement.scrollHeight : 0, document.body ? document.body.scrollHeight : 0));
    if (h !== last) {
      last = h;
      parent.postMessage({ type: 'height', value: h }, '*');
    }
  }
  function onMessage(e) {
    if (e.source !== window.parent) return;
    var d = e.data;
    if (!d || d.type !== 'render' || typeof d.html !== 'string') return;
    if (observer) observer.disconnect();
    last = -1;
    document.open();
    document.write(d.html); // die gesperrte Fassung von oben
    document.close();
    // document.open() entfernt die Zuhörer: neu anmelden
    window.addEventListener('message', onMessage);
    window.addEventListener('load', report);
    if (window.ResizeObserver && document.documentElement) {
      observer = new ResizeObserver(report);
      observer.observe(document.documentElement);
    }
    setTimeout(report, 0);
    setTimeout(report, 300);
  }
  window.addEventListener('message', onMessage);
  parent.postMessage({ type: 'ready' }, '*');
  report();
})();
</script>
</head>
<body></body>
</html>
`;

/**
 * Vorschauseite für HTML, Diagramme und Formeln im Chat. Die Web-App bettet sie als
 * <iframe sandbox="allow-scripts" src="/sandbox/html"> ein (ohne allow-same-origin: opaker Ursprung,
 * kein Zugriff auf Cookies oder die App). Eigene, bewusst lockere CSP nur für diese Route.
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
    document.write(d.html);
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

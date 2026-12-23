# Plugins

Plugins sind eigener Servercode des Betreibers. Sie liegen in einem Ordner außerhalb des Quellcodes,
so bleiben Updates aus diesem Repository ohne Konflikte.

**Plugins sind vertrauenswürdiger Code.** Sie laufen im Gateway mit allen seinen Rechten (Daten, Geheimnisse,
Netz). Es gibt keine Abschottung. Lege nur ab, was du selbst geprüft hast. Das Gateway lädt nichts aus dem
Netz nach, und über die Oberfläche lässt sich nichts hochladen.

## Einschalten

| Variable | Bedeutung |
| --- | --- |
| `BH_PLUGINS_DIR` | Ordner mit den Plugins. Fehlt sie, sind Plugins aus. |
| `BH_PLUGINS_KEY` | Mindestens 32 Zeichen (`openssl rand -hex 32`), nötig für verschlüsselte Werte. |
| `BH_PLUGINS_DATA_DIR` | Speicherort der Werte. Standard: `<Datenordner>/plugins`. |

Je Plugin ein Unterordner:

```
plugins/
  hallo/
    plugin.json
    index.mjs
```

`plugin.json`:

```json
{ "name": "hallo", "version": "1.0.0", "apiVersion": 1, "main": "index.mjs" }
```

`index.mjs`:

```js
export default async function (api) {
  // Seite unter /plugins/hallo/ – ohne Angabe nur für Administratoren
  api.serve(async (request, { user, path }) => {
    if (path !== '/') return new Response('Nicht gefunden', { status: 404 });
    if (request.method === 'POST') {
      const form = await request.formData();
      await api.storage.set('gruss', String(form.get('gruss') ?? ''));
    }
    const gruss = (await api.storage.get('gruss')) ?? 'Hallo';
    const sicher = gruss.replace(/[&<>"]/g, (z) => `&#${z.charCodeAt(0)};`);
    return new Response(`<!doctype html><meta charset="utf-8"><p>${sicher}</p>
      <form method="post"><input name="gruss"><button>Speichern</button></form>`,
      { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
  });

  api.addModel({
    id: 'hallo-modell',
    label: 'Hallo-Modell',
    external: false,
    async send({ body, signal }) {
      return fetch('http://modellserver:8000/v1/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal,
      });
    },
  });
}
```

Plugins liegen außerhalb des Projekts und können deshalb keine Pakete des Gateways importieren.
Nutze die Bordmittel von Node, oder lege eigene `node_modules` in den Plugin-Ordner.

## Schnittstelle (Version 1)

- `api.addModel({ id, label, model?, profile?, external?, allowed?, send })`: Die Liste steht nach dem Start fest.
  `send` wird je Anfrage aufgerufen, ein Zugangsschlüssel kann sich also zur Laufzeit ändern.
  - `external` ist standardmäßig `true`: Die Bezeichnung bekommt den Zusatz „(extern)“.
  - `allowed(user)` schränkt ein, wer das Modell sieht und nutzen darf.
  - `send({ body, user, signal })` liefert eine `Response` im OpenAI-Format. Fehler als
    `{"error":{"message":"…"}}` mit passendem Status; die Meldung sieht der Nutzer. Bei 429 und ab 500
    versucht die Web-App es erneut. Kein 401 verwenden, das gilt der Anmeldung am Gateway.
- `api.serve(handler, { access: 'admin' | 'user' })`: Seiten und Endpunkte unter `/plugins/<name>/`,
  immer mit Anmeldung. Schreibende Anfragen brauchen die eigene Herkunft (`Origin`). Es gelten die
  Sicherheitskopfzeilen der App: Skripte nur als eigene Datei, keine Inline-Skripte.
- `api.storage.get/set/delete`: kleiner Speicher je Plugin (asynchron, bis 64 KB je Wert),
  mit `{ secret: true }` verschlüsselt. Gedacht für eine Gateway-Instanz.
- `api.log(text)`: Zeile im Protokoll. Keine Geheimnisse und keine Gesprächsinhalte protokollieren.

Modelle aus Plugins werden nie Standard-, Klein- oder Planmodell. Hintergrundaufgaben nutzen ein externes
Modell nur, wenn der Nutzer es selbst gewählt hat und kein `smallModel` eingestellt ist. Wer das ausschließen
will, stellt ein lokales `smallModel` ein.

Ein Plugin, das nicht lädt (Fehler, falsche Version, doppelte Modell-ID, Start über 10 Sekunden), wird
mit einer Meldung übersprungen. Eine Endlosschleife beim Start kann das Gateway nicht abfangen.

## Empfohlener Weg

1. Den Mirror dieses Repositorys unverändert lassen.
2. Plugins in einem eigenen Repository oder einem eigenen Branch halten.
3. Beim Image-Bau dazulegen:

```dockerfile
ARG BASE
FROM ${BASE}
COPY plugins /app/plugins
ENV BH_PLUGINS_DIR=/app/plugins
```

Ein Update ist dann: Mirror nachziehen, Gateway-Image bauen, abgeleitetes Image neu bauen.

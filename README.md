# Browser Harness

Ein KI-Agent im Browser für die ganze Firma: Mitarbeiter öffnen eine interne Webseite,
geben einen Ordner auf ihrem Rechner frei und arbeiten mit dem firmeneigenen Modell an
ihren Dateien — ohne Installation.

Technische Grundlage ist die File System Access API von Chrome/Edge, der Agent-Kern
läuft im Browser, ein schlankes Gateway auf dem Firmenserver übernimmt Anmeldung,
Modellzugang und Serverwerkzeuge (Websuche, OCR, Embeddings).

**Stand:** Konzeptphase, noch kein Code. Der vollständige Plan steht in [PLAN.md](PLAN.md).

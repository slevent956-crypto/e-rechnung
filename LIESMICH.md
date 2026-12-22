# E-Rechnung

Web-App für Mac und iPhone: ZUGFeRD-PDFs und XRechnung-XML öffnen, lesen, drucken und als PDF, Text oder XML sichern.
Rechnungen werden nur auf dem Gerät verarbeitet und gespeichert. Der Webserver liefert nur die App selbst aus.

## Bereitstellen
Alle Dateien dieses Ordners unverändert auf einen beliebigen Webspace mit **https** legen. Es gibt nichts zu bauen oder zu installieren.
Ein Doppelklick auf `index.html` reicht nicht, weil Browser die App nur von einer Webadresse vollständig ausführen.

Lokal ausprobieren: in diesem Ordner `python3 -m http.server 8123 --bind 127.0.0.1` starten und `http://localhost:8123` öffnen.

## Installieren
- **iPhone:** Adresse in Safari öffnen → Teilen → „Zum Home-Bildschirm“.
- **Mac:** Adresse in Safari öffnen → Ablage → „Zum Dock hinzufügen“.

## Rechnung aus einer E-Mail öffnen (iPhone)
Anhang in Mail antippen → Teilen → „In Dateien sichern“. Dann in der App auf „Rechnungen öffnen“ tippen und die Datei wählen.

## Aufbau
`invoice.js` liest die Rechnungsdaten, `import.js` erkennt Dateien und holt die XML aus dem PDF, `export.js` erzeugt PDF, Text und ZIP,
`app.js` ist die Oberfläche, `sw.js` macht die App offline nutzbar. **Nach jeder Änderung `VERSION` in `sw.js` erhöhen**, sonst bleibt die alte Fassung auf den Geräten.

Fremde Bausteine (liegen bei): pdf.js, jsPDF, Schrift Noto Sans.

## Grenzen
Die App zeigt Rechnungen an, prüft sie aber nicht rechtlich oder steuerlich. Zum Aufbewahren zählt die Originaldatei.

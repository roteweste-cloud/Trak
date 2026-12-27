# Trak – Videoanalyse

Bewegung filmen, Maßstab antippen, Diagramm ablesen. Für Mechanik in Klasse 10, läuft im Browser: [lireo.de/trak](https://lireo.de/trak/)

**1 Video · 2 Messen · 3 Verfolgen · 4 Auswerten**

- **Direkt filmen:** im Browser, mit so vielen Bildern pro Sekunde, wie das Gerät hergibt (iPad Air 2: 30).
- **Slo-Mo filmen:** iPad und iPhone filmen in der Kamera-App mit 120 oder 240 Bildern/s, Trak rechnet die Zeitlupe in echte Zeit um.
- **Genauer auswerten:** Kurven übereinander, bis zu 4 Objekte, Energie und Impuls, eigene Funktion, Tabelle und Bild.

Punkte im Diagramm sind echte Bilder, die Linie ist mit 120 Werten je Sekunde gerechnet. Videos verlassen das Gerät nie; sie werden mit der nächsten Messung gelöscht, spätestens nach einem Tag.

**Schul-iPads:** einmal „Teilen → Zum Home-Bildschirm“. Dann startet Trak im Vollbild, auch ohne Internet.
**Neues Gerät testen:** `lireo.de/trak/?check` misst Kamera und Tempo, das Ergebnis lässt sich kopieren.

## Entwickeln

| Befehl | Zweck |
|---|---|
| `npm run dev` | Entwicklungsserver |
| `npm run dev:ipad` | dasselbe mit HTTPS im WLAN, damit die Kamera auf dem iPad geht |
| `npm test` | Rechenkern: Zeiten, Kurven, Energie, Formeln |
| `npm run build` | bauen und auf Safari 15 prüfen |
| `npm run test:app` | Durchläufe mit Touch in Chrome und Edge (vorher bauen) |
| `npm run bench:clips`, `npm run bench:vision` | Prüfstand der Verfolgung mit 64 nachgestellten Versuchen |
| `node scripts/make-assets.ts` | Symbole und Beispielvideos neu erzeugen |
| `bash scripts/deploy.sh` | veröffentlichen |

| Ordner | Inhalt |
|---|---|
| `src/camera` | Browser-Aufnahme, Sprung in die Slo-Mo-Kamera |
| `src/media` | Bildzeiten aus MP4 und WebM, Zeitlupe, Bilder einlesen |
| `src/vision` | Kameraruhe, Hintergrund, Objektsuche, Verfolgung (läuft im Worker) |
| `src/physics` | Bewegungsart, glatte Kurven, Ausgleich, Energie, eigene Funktion |
| `src/ui`, `src/state` | Oberfläche und Zustand |

`src/lireo-theme.css` und `src/ui/lireo-*.js` sind erzeugte Kopien aus Lireo und werden nicht von Hand geändert.
Trak 2 liegt im Zweig `archive/v2`.

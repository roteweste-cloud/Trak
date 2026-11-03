# Trak – Videoanalyse für den Physikunterricht

Webseite (PWA) zum Messen von Bewegungen im Video, gedacht als schülerfreundlicher Ersatz für Viana 2.
Oberfläche auf Deutsch, Touch zuerst. Videos bleiben auf dem Gerät, es gibt keinen Server und keine Konten.

## Starten

```bash
npm install
npm run dev          # Entwicklung im Browser
npm run dev:ipad     # im Schulnetz mit https (Kamera braucht eine sichere Verbindung)
npm run build        # statischer Ordner dist/, läuft auf jedem https-Host
```

Prüfen: `npm run typecheck`, `npm test`, `npm run bench:tracker`.

## iPad-App

Für den App Store gibt es eine native Hülle (`ios/`): Oberfläche und Auswertung bleiben diese Web-App, Aufnahme (120/240 B/s),
Bildzeiten, Springen und Verfolgen laufen nativ in Swift. Bauen, Prüfen und Einreichen: [ios/README.md](ios/README.md).
Die Swift-Fassung des Trackers wird in der CI gegen diesen hier geprüft (`npm run fixtures:native`).

## Aufbau

```
src/core/       gemeinsame Typen (Koordinatenräume, VideoMeta, Track, …)
src/analysis/   Mathematik ohne DOM: Koordinaten, Glättung/Ableitungen, Formelparser, Fits, CSV
src/tracking/   Tracker ohne DOM: Erkennung per Tipp, Kalman, Pyramiden-Korrelation, Hintergrundmodell
src/media/      MP4-Zeitleiste, Bildquellen (Video-Element, Beispiel), Kamera und Aufnahme
src/sim/        synthetische Szenen mit bekannter Bahn (Benchmark und eingebautes Beispiel)
src/chart/      Skalen, Diagramm mit Pinch-Zoom, Diagramm-Zustand
src/state/      Projektzustand (Signals), Rückgängig, Autosave in IndexedDB
src/ui/         Bildschirme: Start, Aufnahme, Geräte-Check, Arbeitsschritte, Tastenfeld
src/native/     Brücke zur iPad-App (nur aktiv, wenn sie vorhanden ist)
ios/            iPad-App: Swift-Tracker (TrakCore), App, Xcode-Projekt, CI
```

## Wie gemessen wird

- **Zeit:** Jedes Bild hat seine echte Zeit aus der Videodatei (`src/media/mp4.ts`), nie eine aus der Bildrate berechnete.
  Zeitlupen, die als 30-fps-Datei gespeichert sind, werden über „Wie schnell wurde gefilmt?“ korrigiert.
- **Tracker:** Tipp aufs Objekt → Erkennung → Verfolgen. Jeder Punkt hat einen Status (sicher, unsicher, überbrückt, verloren);
  bei „verloren“ hält der Lauf an und fragt nach. Rote Punkte sind unsicher.
- **Ableitungen:** Geschwindigkeit und Beschleunigung per lokaler Polynomregression über ein einstellbares Zeitfenster
  (einfache Differenzen würden das Rauschen bei 120/240 Hz stark verstärken).

## Prüfstand (ehrlich)

Geprüft und belegt:

- Analysis: 20 Tests (Formelparser, Koordinaten, Regression, Fits inkl. Monte-Carlo für Standardfehler, CSV).
- MP4-Zeitleiste: 6 Tests (VFR, B-Frames, Edit-Listen, fragmentiertes MP4).
- Tracker-Benchmark auf synthetischen Szenen mit bekannter Bahn (`npm run bench:tracker`): RMS-Fehler 0,04–0,7 px,
  keine stillen Fehler (jede Abweichung über 5 px ist als unsicher markiert), Verdeckung über 15 Bilder wird überbrückt,
  gleich aussehender Ablenker springt nur kurz und markiert das.
- Im Browser (Chromium): Beispiel durchgespielt, g = 9,80 m/s² aus der Parabel-Anpassung, Pinch-Zoom (x, y, beide),
  frei gewählte Skala, Funktionsplot, Autosave/Fortsetzen, echtes MP4 aus `MediaRecorder` (Zeiten und bildgenaues Springen).

**Nicht geprüft (nur auf einem echten iPad möglich):**

- ob Safari über `getUserMedia` überhaupt 120 fps liefert (die App misst und zeigt die tatsächliche Rate; Ausweg ist die Zeitlupe der Kamera-App),
- wie iOS eine Zeitlupe beim Auswählen aus „Fotos“ weitergibt,
- Geschwindigkeit und Bedienung auf alten iPads (Ziel: iPadOS 15.4),
- die Aufnahme selbst (die Kamera ist im Vorschau-Fenster gesperrt).

Der Tracker wurde auf gerenderten Bildern geprüft, nicht auf codec-komprimiertem Video.
Der Geräte-Check in der App (Startseite) zeigt, was ein Gerät wirklich kann.

## Bekannte Grenzen

- Bildquelle ist das Video-Element mit Prüfung über `requestVideoFrameCallback`; ein WebCodecs-Pfad ist nicht gebaut.
  Auf iPadOS 15 ohne diese Prüfung können Bildzeiten um ein Bild abweichen (die App warnt dann).
- Das Verfolgen läuft im Hauptthread (Bild für Bild mit Pausen), nicht in einem Worker.
- Keine Größenänderung des Objekts beim Verfolgen (kommt es deutlich näher, sinkt die Sicherheit).
- Kamera muss fest stehen; das Hintergrundmodell wird bei bewegter Kamera ungenau, der Tracker läuft dann ohne seine Hilfe weiter.

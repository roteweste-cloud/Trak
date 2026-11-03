# Trak für iPad (App Store)

Die App ist ein **Hybrid**: Oberfläche, Maßstab, Diagramme, Fits und CSV sind die Web-App (`src/`), sie läuft in einem
`WKWebView`. Was auf dem iPad nur nativ gut geht, macht Swift:

| Bereich | Web-App im Browser | iPad-App |
| --- | --- | --- |
| Aufnahme | `getUserMedia`, meist 30/60 B/s | `AVCaptureSession` mit Gerätformat: 120/240 B/s, Stabilisierung aus, kurze Belichtung wählbar, H.264 ohne B-Bilder, verlorene Bilder werden gezählt |
| Video aus „Fotos“ | `<input type=file>`, Zeitlupen oft nur 30 B/s | `PHPicker` mit Original (`.current`), volle Bildrate |
| Bildzeiten, Springen | MP4-Parser + `<video>` | `AVAssetReader` (echte Zeit je Bild), `AVAssetImageGenerator` mit Toleranz 0 |
| Tracking | Hauptthread, 960 px | Swift-Port des Trackers, 1280 px, Dekodieren und Verfolgen parallel |
| Speichern | IndexedDB | Dateien der App (Messungen), Dokumentenordner (Videos, in der Dateien-App sichtbar) |

```
ios/
  TrakCore/        Swift-Paket: Tracker (1:1 aus src/tracking), ohne UIKit, mit `swift test` prüfbar
  Trak/Sources/    App: Web-Host, Brücke, Medien, Tracking-Dienst, Kamera, Picker
  Trak/Web/        gebaute Web-Oberfläche (npm run build:ios, nicht im Git)
  project.yml      XcodeGen-Beschreibung des Xcode-Projekts
```

## Bauen (auf einem Mac)

```bash
npm ci
npm run build:ios            # schreibt die Oberfläche nach ios/Trak/Web
brew install xcodegen
cd ios && xcodegen generate  # erzeugt Trak.xcodeproj
open Trak.xcodeproj
```

In Xcode: Ziel *Trak* → *Signing & Capabilities* → eigenes Team und eine eigene Bundle-ID (in `project.yml`
steht `de.example.trak` als Platzhalter). Dann auf ein echtes iPad starten (die Kamera gibt es nicht im Simulator).

## Prüfen

- `npm run fixtures:native` erzeugt Bilder und alle Punkte des JS-Trackers (ca. 80 MB, nicht im Git).
- `cd ios/TrakCore && swift test -c release -Xswiftc -enable-testing` lässt den Swift-Tracker auf denselben Bildern laufen
  und vergleicht jeden Punkt (±0,01 px, gleicher Status) sowie die Genauigkeit gegen die bekannte Bahn.
- GitHub Actions (`.github/workflows/ios.yml`) macht beides bei jedem Push und baut die App für den Simulator.

## App Store / TestFlight

1. Apple-Developer-Konto, App in *App Store Connect* anlegen (Bundle-ID wie in Xcode).
2. In Xcode: *Product → Archive*, dann *Distribute App → App Store Connect → Upload*.
3. In App Store Connect: Build für TestFlight freigeben, Screenshots (iPad 13″ und 12,9″), Beschreibung, Altersfreigabe,
   Datenschutz: **keine Daten erhoben** (`PrivacyInfo.xcprivacy` ist beigelegt; es gibt keinen Server und kein Konto).
4. Datenschutz-URL und Support-URL werden verlangt: eine einfache Seite genügt.

## Auf dem iPad prüfen (nur dort möglich)

Ich konnte Swift auf dem Entwicklungsrechner (Windows) weder übersetzen noch ausführen. Der Code ist sorgfältig geschrieben,
aber **nicht übersetzt und nicht auf einem Gerät gelaufen**. Rechne beim ersten CI-Lauf mit Übersetzungsfehlern.
Danach auf einem echten iPad:

- [ ] App startet, Oberfläche erscheint (Skripte und Stile laden über `trak://app/`; die Seite zeigt die Startseite)
- [ ] Beispiel („Ball werfen“) lässt sich durchspielen (kein Native-Anteil, prüft nur die Oberfläche)
- [ ] **Aufnehmen:** Kamera-Erlaubnis, Vorschau, Menü „Bildrate“ zeigt 240/120/60/30; gemessene Rate oben entspricht der gewählten
- [ ] Aufnahme mit 240 B/s: Zahl „verloren“ bleibt 0 (sonst Datenrate/Auflösung senken)
- [ ] **Drehung:** Aufnahme im Querformat in beiden Haltungen (Home-Taste rechts und links) erscheint nach dem Öffnen richtig herum.
  Die Drehung wird aus der Gerätehaltung bestimmt (`MovieWriter.transform`), diese Zuordnung ist ungeprüft
- [ ] **Zeitlupe aus „Fotos“:** Video zeigt 120 bzw. 240 B/s unter „Bilder/s im Video“ (nicht 30)
- [ ] Springen mit dem Regler zeigt das richtige Bild; Zeiten der Messpunkte stimmen (Wurf: g ≈ 9,81 m/s²)
- [ ] Verfolgen: Tempo (Bilder pro Sekunde Verfolgungsleistung), Anhalten, „verloren“-Dialog, Rückwärts-Prüfung („Spur prüfen“)
- [ ] Fortsetzen der letzten Messung nach App-Neustart
- [ ] Alte Geräte (iPadOS 15): Aufnahme und Verfolgen

## Bekannte Grenzen

- Die Wasserwaage in der Aufnahme fehlt (die Zuordnung der Beschleunigungsachsen ist nicht geprüft; lieber keine als eine falsche).
- Videos lassen sich noch nicht aus der App in „Fotos“ speichern; sie liegen im Ordner *Trak* der Dateien-App.
- Die Kamera nimmt ohne Ton auf.
- Die Zeitleiste liest alle Bildzeiten beim Öffnen; sehr lange Videos (> 10 Minuten bei 240 B/s) brauchen dafür einige Sekunden.

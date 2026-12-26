# Trak v2 – Videoanalyse für den Physikunterricht (Klasse 10)

Maximal simple, 100 % lokale Browser-Videoanalysesoftware für den Schulalltag – gezielt gebaut für **iPad Air 2 (iPadOS 15.8 / Safari 15)** ohne App-Installation und ohne Server.

## Schwerpunkte

- **Direktaufnahme im Browser:** Schüler filmen direkt in Trak, schneiden Start & Ende zu und werten sofort aus (Import aus „Fotos“/„Dateien“ inkl. iPad-Zeitlupe bleibt als Zweitweg erhalten).
- **Safari-15-sichere Video-Pipeline:** Universeller Zero-Copy-MP4/fMP4-Retimer + einmalige sequenzielle Frame-Extraktion in ein strikt begrenztes RAM-Budget ($\le 45\,\text{MB}$ auf dem iPad Air 2).
- **Schulalltags-fester Tracker im Web Worker:** Automatische Kamera-Stabilisierung (Handwackel-Ausgleich), stabilisiertes Hintergrund-/Bewegungsmodell mit Auto-Objektvorschlag, adaptiver 4-Cue-Tracker (diskriminative Farbe, Vordergrund/Motion-Blur-Schwerpunkt, Y+Gradienten-Korrelation, 2D-Beschleunigungs-Kalman) und Verdeckungs-Überbrückung.
- **„Magie zuerst“-Bedienung (Klasse 10):** 3 schlanke Schritte (*Ausschnitt → Verfolgen → Maßstab & Diagramme*), 2,5× Finger-Lupe, Steigungsdreieck, Gerade/Parabel-Fit mit Klartext-Physik, PNG-Ergebnisbild und CSV-Export. Ein dezenter Schalter **„Oberstufe“** schaltet bei Bedarf Sinus-/Formel-Fits, Energie und Impuls zu.

## Entwicklung & Prüfung

```bash
npm install
npm run dev          # Entwicklung im Browser
npm run dev:ipad     # HTTPS im Schul-WLAN (für Kamera auf dem iPad)
npm run typecheck    # TypeScript-Prüfung
npm test             # Unit-Tests (Media, Physik, Fits, CSV)
npm run bench:vision # Realistischer 6-Szenen-Vision-Prüfstand
npm run build        # Produktions-Build nach dist/ (Target: safari15)
```

Veröffentlichen auf `lireo.de/trak/`: `bash scripts/deploy.sh`

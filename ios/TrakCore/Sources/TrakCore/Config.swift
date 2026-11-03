/** Einstellungen des Trackers (wie src/tracking/config.ts). Längen in Arbeits-Pixeln, Zeiten in Sekunden. */
public struct TrackerConfig {
    /** Rand um das Objekt in der Schablone (Anteil der Objektgröße). */
    public var templateMargin = 0.3
    /** Gewicht der Vorlage außerhalb des Objektrahmens (Hintergrund). */
    public var marginWeight = 0.3
    /** Suche in den ersten Bildern (Anteil der Bildbreite), solange noch keine Geschwindigkeit bekannt ist. */
    public var bootstrapRadius = 0.14
    public var bootstrapSteps = 3
    /** NCC ab der ein Bild als Treffer zählt. */
    public var matchThreshold = 0.55
    /** NCC für 'ok'. */
    public var okThreshold = 0.68
    /** Mindestabstand zur zweitbesten Spitze für 'ok'. */
    public var okDominance = 0.07
    /** Nach dieser Zeit ohne Treffer sucht der Tracker mit wachsendem Radius. */
    public var predictSec = 0.35
    /** Danach gilt das Objekt als verloren. */
    public var lostSec = 1.2
    /** Mindest-NCC zum Wiederfinden nach Verdeckung. */
    public var reacquireThreshold = 0.7
    /** Ruck in Objektgrößen pro s³ (Kalman-Prozessrauschen). */
    public var jerkSizeFactor = 25.0
    /** Messrauschen in Pixeln. */
    public var measurementSigma = 0.6
    /** Nachführrate der adaptiven Schablone. */
    public var adaptiveRate = 0.08
    /** Gewicht der Nähe zur Vorhersage in der Bewertung. */
    public var proximityWeight = 0.2
    /** Gewicht der Farbübereinstimmung. */
    public var colorWeight = 0.25

    public init() {}

    public static let `default` = TrackerConfig()
}

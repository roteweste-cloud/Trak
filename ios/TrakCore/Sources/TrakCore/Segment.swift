/**
 * Ein Verfolgungslauf in eine Richtung, wie `trackSegment` in src/state/project.ts.
 * Rückwärts wird die Zeit gespiegelt, damit sie für den Kalman-Filter steigt.
 */
public struct SegmentRequest {
    public var startFrame: Int
    /** +1 vorwärts, −1 rückwärts */
    public var direction: Int
    /** letztes Bild (einschließlich) */
    public var endFrame: Int
    /** Rahmen in Arbeits-Pixeln im Startbild */
    public var box: Rect
    public var kind: ObjectKind
    public var color: ObjectColor?

    public init(startFrame: Int, direction: Int, endFrame: Int, box: Rect, kind: ObjectKind, color: ObjectColor?) {
        self.startFrame = startFrame
        self.direction = direction
        self.endFrame = endFrame
        self.box = box
        self.kind = kind
        self.color = color
    }

    /** Bildnummern in Laufreihenfolge (ohne das Startbild). */
    public var frames: StrideThrough<Int> {
        stride(from: startFrame + direction, through: endFrame, by: direction)
    }
}

public enum SegmentEnd: Equatable {
    case finished
    case lost(frame: Int)
    case cancelled
}

/**
 * - frame: liefert das vorbereitete Bild zu einer Nummer (wird in Laufreihenfolge abgefragt)
 * - emit: jeder Messpunkt in Arbeits-Pixeln
 */
public func runSegment(
    _ req: SegmentRequest,
    first: Prepared,
    timestamps: [Double],
    background: Background?,
    config: TrackerConfig = .default,
    isCancelled: () -> Bool = { false },
    frame: (Int) throws -> Prepared,
    emit: (Int, StepResult) -> Void
) rethrows -> SegmentEnd {
    let tracker = Tracker(first, TrackerInit(box: req.box, kind: req.kind, color: req.color), t0: 0, background: background, config: config)
    let t0 = timestamps[req.startFrame]
    for i in req.frames {
        if isCancelled() { return .cancelled }
        let img = try frame(i)
        let t = req.direction == 1 ? timestamps[i] - t0 : t0 - timestamps[i]
        let r = tracker.step(img, t: t)
        emit(i, r)
        if r.lost { return .lost(frame: i) }
    }
    return .finished
}

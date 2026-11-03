import AVFoundation
import UIKit

/**
 * Aufnahme-Bildschirm. Zeigt die Vorschau, die wirklich gemessene Bildrate und die Zahl verlorener Bilder.
 * Ergebnis: Video in der Bibliothek (`completion(.success(id))`), oder `.success(nil)` bei Abbruch.
 */
final class CaptureViewController: UIViewController {
    private let camera = CameraController()
    private let state = CaptureState()
    private let preview = AVCaptureVideoPreviewLayer()
    private let completion: (Result<String?, Error>) -> Void

    private let statusLabel = UILabel()
    private let hintLabel = UILabel()
    private let shutter = UIButton(type: .custom)
    private let closeButton = UIButton(type: .system)
    private let modeButton = UIButton(type: .system)
    private let gridButton = UIButton(type: .system)
    private let exposureControl = UISegmentedControl(items: ["Auto", "1/250", "1/500", "1/1000"])
    private let gridLayer = CAShapeLayer()

    private var recording = false
    private var finished = false
    private var recordStart = Date()
    private var timer: Timer?

    init(completion: @escaping (Result<String?, Error>) -> Void) {
        self.completion = completion
        super.init(nibName: nil, bundle: nil)
        modalPresentationStyle = .fullScreen
    }

    required init?(coder: NSCoder) { fatalError() }

    override var prefersStatusBarHidden: Bool { true }
    override var supportedInterfaceOrientations: UIInterfaceOrientationMask { .landscape }

    // MARK: Aufbau

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .black
        preview.session = camera.session
        preview.videoGravity = .resizeAspect
        view.layer.addSublayer(preview)
        gridLayer.strokeColor = UIColor.white.withAlphaComponent(0.45).cgColor
        gridLayer.lineWidth = 1
        gridLayer.fillColor = nil
        view.layer.addSublayer(gridLayer)

        statusLabel.font = .monospacedDigitSystemFont(ofSize: 17, weight: .semibold)
        statusLabel.textColor = .white
        statusLabel.backgroundColor = UIColor.black.withAlphaComponent(0.55)
        statusLabel.layer.cornerRadius = 8
        statusLabel.clipsToBounds = true
        statusLabel.textAlignment = .center
        statusLabel.text = "Kamera wird gestartet …"

        hintLabel.font = .systemFont(ofSize: 15)
        hintLabel.textColor = .white
        hintLabel.numberOfLines = 2
        hintLabel.textAlignment = .center
        hintLabel.text = "Gerät ruhig halten. Tippen: scharfstellen. Lange tippen: Schärfe und Helligkeit festhalten."

        shutter.layer.cornerRadius = 36
        shutter.layer.borderWidth = 5
        shutter.layer.borderColor = UIColor.white.cgColor
        shutter.backgroundColor = UIColor.systemRed
        shutter.addTarget(self, action: #selector(toggleRecording), for: .touchUpInside)
        shutter.accessibilityLabel = "Aufnahme starten"

        for (b, t) in [(closeButton, "Abbrechen"), (gridButton, "Raster")] {
            b.setTitle(t, for: .normal)
            b.tintColor = .white
            b.titleLabel?.font = .systemFont(ofSize: 18, weight: .medium)
        }
        closeButton.addTarget(self, action: #selector(close), for: .touchUpInside)
        gridButton.addTarget(self, action: #selector(toggleGrid), for: .touchUpInside)

        modeButton.tintColor = .white
        modeButton.titleLabel?.font = .systemFont(ofSize: 18, weight: .medium)
        modeButton.showsMenuAsPrimaryAction = true

        exposureControl.selectedSegmentIndex = 0
        exposureControl.addTarget(self, action: #selector(exposureChanged), for: .valueChanged)
        exposureControl.overrideUserInterfaceStyle = .dark

        [statusLabel, hintLabel, shutter, closeButton, gridButton, modeButton, exposureControl].forEach { view.addSubview($0) }
        view.addGestureRecognizer(UITapGestureRecognizer(target: self, action: #selector(tapFocus(_:))))
        let long = UILongPressGestureRecognizer(target: self, action: #selector(longFocus(_:)))
        long.minimumPressDuration = 0.6
        view.addGestureRecognizer(long)
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        UIApplication.shared.isIdleTimerDisabled = true
        UIDevice.current.beginGeneratingDeviceOrientationNotifications()
        Task { await setup() }
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        UIApplication.shared.isIdleTimerDisabled = false
        UIDevice.current.endGeneratingDeviceOrientationNotifications()
        timer?.invalidate()
        camera.stop()
    }

    private func setup() async {
        guard await CameraController.authorize() else { return fail(CameraError.denied) }
        do {
            try camera.configure()
        } catch {
            return fail(error)
        }
        let st = state
        camera.onSample = { sb in st.process(sb) }
        camera.onDrop = { st.dropped() }
        camera.start()
        refreshModeMenu()
        timer = Timer.scheduledTimer(withTimeInterval: 0.25, repeats: true) { [weak self] _ in self?.refreshStatus() }
    }

    private func fail(_ error: Error) {
        guard !finished else { return }
        finished = true
        dismiss(animated: true) { self.completion(.failure(error)) }
    }

    // MARK: Layout

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        let b = view.bounds
        let safe = view.safeAreaInsets
        let top = max(safe.top, 12) + 4
        preview.frame = b
        if let c = preview.connection, c.isVideoOrientationSupported {
            let o = view.window?.windowScene?.interfaceOrientation ?? .landscapeRight
            c.videoOrientation = o == .landscapeLeft ? .landscapeLeft : .landscapeRight
        }
        statusLabel.frame = CGRect(x: (b.width - 360) / 2, y: top, width: 360, height: 36)
        closeButton.frame = CGRect(x: max(safe.left, 16) + 4, y: top, width: 110, height: 36)
        gridButton.frame = CGRect(x: b.width - max(safe.right, 16) - 90, y: top, width: 80, height: 36)
        modeButton.frame = CGRect(x: gridButton.frame.minX - 250, y: top, width: 240, height: 36)
        shutter.frame = CGRect(x: b.width - max(safe.right, 16) - 100, y: (b.height - 72) / 2, width: 72, height: 72)
        exposureControl.frame = CGRect(x: (b.width - 360) / 2, y: b.height - max(safe.bottom, 12) - 86, width: 360, height: 34)
        hintLabel.frame = CGRect(x: 40, y: b.height - max(safe.bottom, 12) - 46, width: b.width - 80, height: 40)
        layoutGrid()
    }

    private func layoutGrid() {
        let r = preview.frame
        let p = UIBezierPath()
        for i in 1...2 {
            let x = r.minX + r.width * CGFloat(i) / 3
            let y = r.minY + r.height * CGFloat(i) / 3
            p.move(to: CGPoint(x: x, y: r.minY)); p.addLine(to: CGPoint(x: x, y: r.maxY))
            p.move(to: CGPoint(x: r.minX, y: y)); p.addLine(to: CGPoint(x: r.maxX, y: y))
        }
        gridLayer.path = p.cgPath
    }

    @objc private func toggleGrid() { gridLayer.isHidden.toggle() }

    // MARK: Einstellungen

    private func refreshModeMenu() {
        let actions = camera.modes.map { m in
            UIAction(title: m.title, state: m == camera.mode ? .on : .off) { [weak self] _ in
                guard let self = self, !self.recording else { return }
                try? self.camera.apply(m)
                self.camera.setMaxExposure(self.exposureSeconds)
                self.state.resetMeasurement()
                self.refreshModeMenu()
            }
        }
        modeButton.menu = UIMenu(title: "Bildrate", children: actions)
        modeButton.setTitle(camera.mode?.title ?? "–", for: .normal)
    }

    private var exposureSeconds: Double? {
        [nil, 1.0 / 250, 1.0 / 500, 1.0 / 1000][exposureControl.selectedSegmentIndex]
    }

    @objc private func exposureChanged() { camera.setMaxExposure(exposureSeconds) }

    @objc private func tapFocus(_ g: UITapGestureRecognizer) { focus(g, lock: false) }
    @objc private func longFocus(_ g: UILongPressGestureRecognizer) { if g.state == .began { focus(g, lock: true) } }

    private func focus(_ g: UIGestureRecognizer, lock: Bool) {
        let p = g.location(in: view)
        if shutter.frame.insetBy(dx: -20, dy: -20).contains(p) || exposureControl.frame.contains(p) { return }
        camera.focus(at: preview.captureDevicePointConverted(fromLayerPoint: p), lock: lock)
        hintLabel.text = lock
            ? "Schärfe und Helligkeit sind festgehalten."
            : "Gerät ruhig halten. Tippen: scharfstellen. Lange tippen: Schärfe und Helligkeit festhalten."
    }

    // MARK: Anzeige

    private func refreshStatus() {
        let s = state.snapshot()
        let want = camera.mode?.fps ?? 0
        var text = s.fps > 0 ? String(format: "%.0f B/s", s.fps) : "Bildrate wird gemessen …"
        if s.recording {
            text = String(format: "● %.1f s · ", Date().timeIntervalSince(recordStart)).replacingOccurrences(of: ".", with: ",") + text
            if s.drops > 0 { text += " · \(s.drops) verloren" }
        } else if want > 0 && s.fps > 0 && s.fps < Double(want) * 0.9 {
            text += " (Ziel \(want))"
        }
        statusLabel.text = text
        statusLabel.backgroundColor = s.recording
            ? UIColor.systemRed
            : (s.fps >= 100 ? UIColor.systemGreen.withAlphaComponent(0.7) : UIColor.black.withAlphaComponent(0.55))
    }

    // MARK: Aufnahme

    @objc private func toggleRecording() {
        recording ? stopRecording() : startRecording()
    }

    private func startRecording() {
        guard let m = camera.mode else { return }
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("rec-\(UUID().uuidString).mov")
        do {
            let o = UIDevice.current.orientation
            let t = MovieWriter.transform(for: o.isValidInterfaceOrientation ? o : .landscapeLeft)
            state.begin(try MovieWriter(url: url, width: m.width, height: m.height, fps: m.fps, transform: t))
        } catch {
            return fail(error)
        }
        camera.lockForRecording(true)
        recording = true
        recordStart = Date()
        modeButton.isEnabled = false
        exposureControl.isEnabled = false
        closeButton.isEnabled = false
        shutter.layer.cornerRadius = 12
        shutter.accessibilityLabel = "Aufnahme beenden"
    }

    private func stopRecording() {
        recording = false
        camera.lockForRecording(false)
        shutter.isEnabled = false
        guard let w = state.end() else { return }
        statusLabel.text = "Wird gespeichert …"
        Task {
            do {
                let url = try await w.finish()
                let stamp = DateFormatter.localizedString(from: Date(), dateStyle: .short, timeStyle: .medium)
                    .replacingOccurrences(of: "[^0-9]+", with: "-", options: .regularExpression)
                let id = try VideoLibrary.shared.add(file: url, name: "Aufnahme-\(stamp)", move: true)
                finished = true
                dismiss(animated: true) { self.completion(.success(id)) }
            } catch {
                fail(error)
            }
        }
    }

    @objc private func close() {
        guard !finished, !recording else { return }
        finished = true
        dismiss(animated: true) { self.completion(.success(nil)) }
    }
}

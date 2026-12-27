// Trak im echten Safari 15 auf dem iPad Air 2 (Simulator, ohne Kamera). Bilder und Protokoll: /tmp/trak-sim
import XCTest

final class Tests: XCTestCase {
  let safari = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari")
  let out = "/tmp/trak-sim/"
  var web: XCUIElement { safari.webViews.firstMatch }

  override func setUp() { continueAfterFailure = true }

  func log(_ s: String) {
    let line = "[\(name)] \(s)\n"
    print(line)
    if !FileManager.default.fileExists(atPath: out + "log.txt") { FileManager.default.createFile(atPath: out + "log.txt", contents: nil) }
    if let h = FileHandle(forWritingAtPath: out + "log.txt") { h.seekToEndOfFile(); h.write(line.data(using: .utf8)!); h.closeFile() }
  }
  func shot(_ n: String) { try? XCUIScreen.main.screenshot().pngRepresentation.write(to: URL(fileURLWithPath: out + n + ".png")) }
  func texts() -> String { web.staticTexts.allElementsBoundByIndex.prefix(80).map { $0.label }.joined(separator: " | ") }
  func open(_ path: String) {
    safari.terminate()
    let app = XCUIApplication()
    app.launchEnvironment["ADRESSE"] = "http://localhost:4391/" + path
    app.launch()
    XCTAssert(safari.wait(for: .runningForeground, timeout: 30))
    sleep(3)
  }
  @discardableResult func button(_ n: String, wait: Double = 10) -> Bool {
    let b = web.buttons[n].firstMatch
    guard b.waitForExistence(timeout: wait) else { shot("fehlt-" + n); log("Knopf fehlt: \(n) · " + texts()); XCTFail("Knopf fehlt: \(n)"); return false }
    b.tap()
    return true
  }
  /** Im Vollbild gibt es keine Adressleiste */
  func isFull() -> Bool { web.frame.height >= safari.windows.firstMatch.frame.height - 1 }
  func seconds(_ what: String, _ limit: Double, _ e: XCUIElement) {
    let t = Date()
    let ok = e.waitForExistence(timeout: limit)
    log("\(what): \(ok ? "" : "NICHT ") nach \(String(format: "%.1f", Date().timeIntervalSince(t))) s")
    XCTAssert(ok, what)
  }
  func at(_ x: Double, _ y: Double) -> XCUICoordinate { safari.coordinate(withNormalizedOffset: CGVector(dx: x, dy: y)) }

  func test1Hauptweg() {
    open("")
    XCTAssert(web.buttons["Beispiel"].waitForExistence(timeout: 30))
    shot("10-start"); log("Webseite \(web.frame), Fenster \(safari.windows.firstMatch.frame) · " + texts())
    button("Beispiel"); sleep(2)
    shot("11-vollbild"); log("Vollbild nach erstem Tipp: \(isFull())")
    XCTAssert(isFull(), "Vollbild")
    button("Freier Fall")
    seconds("Maßstab bereit", 60, web.buttons["Ohne Maßstab"]); shot("12-messen")
    button("Ohne Maßstab")
    seconds("Diagramme da", 90, web.buttons["Nächster Versuch"]); sleep(1); shot("13-diagramme")
    button("Ausgleich"); sleep(1); shot("14-ausgleich"); log("Diagramme: " + texts())
    // Wischen durch die Zeit, erst über das Video, dann über das Diagramm
    at(0.1, 0.4).press(forDuration: 0.05, thenDragTo: at(0.35, 0.42)); sleep(1)
    at(0.55, 0.3).press(forDuration: 0.05, thenDragTo: at(0.9, 0.32)); sleep(1)
    shot("15-gewischt"); log("Vollbild nach waagerechtem Wischen: \(isFull())")
    XCTAssert(isFull(), "Vollbild nach Wischen")
    // Schnelles Tippen auf der Tastenleiste
    button("Genauer auswerten")
    let tab = web.descendants(matching: .any).matching(NSPredicate(format: "label == 'Funktion'")).firstMatch
    if tab.waitForExistence(timeout: 5) { tab.tap() } else { log("Reiter fehlt: " + texts()) }
    button("Eigene …"); sleep(1); shot("16-tasten")
    let keys = ["t", "1", "A", "2", "B", "3", "C", "4", "+", "5", "D", "6"].map { web.buttons[$0].firstMatch }
    let spots = keys.filter { $0.exists }.map { $0.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)) }
    log("Tasten gefunden: \(spots.count)")
    for _ in 0..<2 { for s in spots { s.tap() } }
    sleep(1); shot("17-getippt")
    log("Vollbild nach 24 Tastentipps: \(isFull()), Warnungen: \(safari.alerts.count)")
    button("Fertig")
    // Schnell nach unten wischen beendet Safaris Vollbild, der nächste Knopf holt es zurück
    at(0.7, 0.35).press(forDuration: 0.01, thenDragTo: at(0.7, 0.9), withVelocity: .fast, thenHoldForDuration: 0); sleep(2)
    log("Vollbild nach schnellem Wischen nach unten: \(isFull())"); shot("18-nach-unten")
    button("Steigung"); sleep(2)
    log("Vollbild nach dem nächsten Knopf: \(isFull())"); shot("19-steigung")
  }

  func test2Neustart() {
    open("")
    let last = web.buttons["Letzte Messung"]
    seconds("Letzte Messung angeboten", 20, last); shot("20-neustart")
    if last.exists { last.tap(); seconds("Messung wieder da", 60, web.buttons["Nächster Versuch"]); sleep(1); shot("21-wieder-da") }
  }

  func test3Check() {
    open("?check")
    XCTAssert(web.staticTexts["Geräte-Check"].waitForExistence(timeout: 30)); shot("30-check")
    let tempo = web.buttons.matching(NSPredicate(format: "label BEGINSWITH '1 Tempo'")).firstMatch
    if tempo.exists { tempo.tap() }
    for _ in 0..<45 { sleep(2); if tempo.isEnabled { break } }
    log("Tempo: " + texts()); shot("31-tempo")
  }

  /** Was liefert die Fotomediathek von iPadOS 15: das Original mit 120 Bildern/s oder umgerechnet? */
  func test4Mediathek() {
    open("?check")
    let pick = web.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'Slo-Mo-Video holen' OR label CONTAINS 'Video wählen'")).firstMatch
    XCTAssert(pick.waitForExistence(timeout: 30)); pick.tap(); sleep(2); shot("40-auswahl")
    let library = safari.descendants(matching: .any).matching(NSPredicate(format: "label == 'Photo Library'")).firstMatch
    guard library.waitForExistence(timeout: 10) else { log("Auswahl:\n" + safari.debugDescription); return XCTFail("Fotomediathek fehlt") }
    library.tap(); sleep(5); shot("41-mediathek")
    let film = safari.images.matching(NSPredicate(format: "label CONTAINS[c] 'video'")).firstMatch
    guard film.waitForExistence(timeout: 15) else { log("Mediathek:\n" + safari.debugDescription); return XCTFail("Video fehlt") }
    film.tap(); sleep(2); shot("42-gewaehlt")
    let add = safari.buttons["Add"].firstMatch
    if add.waitForExistence(timeout: 5) { add.tap() }
    sleep(25); shot("43-gelesen"); log("Aus der Mediathek: " + texts())
  }
}

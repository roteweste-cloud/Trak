// Öffnet eine Adresse in Safari. Mehr nicht.
import UIKit

@main
final class Opener: UIResponder, UIApplicationDelegate {
  func applicationDidBecomeActive(_ app: UIApplication) {
    if let s = ProcessInfo.processInfo.environment["ADRESSE"], let url = URL(string: s) { app.open(url) }
  }
}

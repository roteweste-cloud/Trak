import UIKit
import WebKit

/** Zeigt die Web-Oberfläche im ganzen Fenster. */
final class WebHostController: UIViewController {
    private let bridge = Bridge()
    private var webView: WKWebView!

    override var prefersStatusBarHidden: Bool { true }
    override var prefersHomeIndicatorAutoHidden: Bool { true }

    override func loadView() {
        let config = WKWebViewConfiguration()
        let handler = AppSchemeHandler(frames: bridge.frames) { [bridge] id in bridge.video(id) }
        config.setURLSchemeHandler(handler, forURLScheme: AppSchemeHandler.scheme)
        config.userContentController.addScriptMessageHandler(bridge, contentWorld: .page, name: "trak")
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []

        let web = WKWebView(frame: .zero, configuration: config)
        web.isOpaque = false
        web.backgroundColor = UIColor(red: 0.06, green: 0.12, blue: 0.18, alpha: 1)
        web.scrollView.backgroundColor = web.backgroundColor
        web.scrollView.bounces = false
        web.scrollView.contentInsetAdjustmentBehavior = .never
        web.allowsBackForwardNavigationGestures = false
        if #available(iOS 16.4, *) { web.isInspectable = true }
        webView = web
        bridge.webView = web
        bridge.host = self
        view = web
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        let url = URL(string: "\(AppSchemeHandler.scheme)://\(AppSchemeHandler.host)/index.html")!
        webView.load(URLRequest(url: url))
    }
}

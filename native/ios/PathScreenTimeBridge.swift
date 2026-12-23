import Foundation
import FamilyControls
import DeviceActivity
import WebKit

/**
 * Genuine iOS Screen Time bridge using FamilyControls authorization.
 *
 * Important Apple Privacy Note:
 * Apple restricts apps from reading raw usage totals out of the DeviceActivityReport
 * extension into arbitrary app memory or web JavaScript. Authorization is requested
 * via AuthorizationCenter.shared.requestAuthorization(for: .individual), and actual
 * usage totals are rendered inside the privacy-preserving DeviceActivityReportExtension
 * SwiftUI view (see PathDeviceActivityReport.swift).
 */
@available(iOS 16.0, *)
final class PathScreenTimeBridge: NSObject, WKScriptMessageHandler {

    private weak var webView: WKWebView?

    init(webView: WKWebView) {
        self.webView = webView
        super.init()
    }

    func userContentController(
        _ userContentController: WKUserContentController,
        didReceive message: WKScriptMessage
    ) {
        guard message.name == "pathScreenTime" else { return }
        guard let body = message.body as? [String: Any],
              let action = body["action"] as? String else { return }

        switch action {
        case "requestAuthorization":
            Task { @MainActor in
                await self.handleRequestAuthorization()
            }
        case "getStatus":
            let status = AuthorizationCenter.shared.authorizationStatus
            self.sendStatus(self.mapStatus(status))
        default:
            break
        }
    }

    @MainActor
    private func handleRequestAuthorization() async {
        do {
            try await AuthorizationCenter.shared.requestAuthorization(for: .individual)
            // Apple does not expose raw usage totals directly to WKWebView JS.
            // Signal the host app to present the DeviceActivityReport SwiftUI sheet.
            let payload: [String: Any] = [
                "status": "granted_extension_only",
                "period": "Previous 7 days",
                "message": "Screen Time access granted. Display totals inside the native DeviceActivityReport view."
            ]
            sendJSON(payload)
        } catch {
            sendStatus("denied")
        }
    }

    private func mapStatus(_ status: AuthorizationStatus) -> String {
        switch status {
        case .approved:
            return "granted_extension_only"
        case .denied:
            return "denied"
        case .notDetermined:
            return "not_requested"
        @unknown default:
            return "unavailable"
        }
    }

    private func sendStatus(_ status: String) {
        sendJSON(["status": status])
    }

    private func sendJSON(_ payload: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: payload),
              let json = String(data: data, encoding: .utf8),
              let webView = webView else { return }

        DispatchQueue.main.async {
            let js = "window.dispatchEvent(new CustomEvent('path-ios-screen-time', { detail: \(json) }));"
            webView.evaluateJavaScript(js, completionHandler: nil)
        }
    }
}

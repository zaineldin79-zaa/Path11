import Foundation
import WebKit
#if canImport(FamilyControls)
import FamilyControls
import ManagedSettings
import DeviceActivity
#endif

/**
 * Reference iOS WKWebView message handler for PATH LOCK using Apple's supported frameworks:
 * - FamilyControls (authorization + FamilyActivitySelection)
 * - ManagedSettings (full-app shields)
 * - DeviceActivity (optional scheduled monitoring)
 *
 * Entitlement required: com.apple.developer.family-controls
 *
 * Platform honesty note:
 * Apple's Screen Time APIs support shielding whole apps/categories via ManagedSettingsStore,
 * NOT selectively blocking individual screens inside Instagram, YouTube, or TikTok.
 * PATH LOCK must report selective in-app controls as unsupported on iOS.
 */
final class PathLockManager: NSObject, WKScriptMessageHandler {
    private weak var webView: WKWebView?

    init(webView: WKWebView) {
        self.webView = webView
        super.init()
    }

    func userContentController(
        _ userContentController: WKUserContentController,
        didReceive message: WKScriptMessage
    ) {
        guard let body = message.body as? [String: Any],
              let action = body["action"] as? String else { return }

        switch action {
        case "requestPermissions":
            requestAuthorization()
        case "applyRestrictions":
            applyRestrictions(payload: body["payload"] as? [String: Any])
        case "deactivateRestrictions":
            deactivateRestrictions()
        default:
            break
        }
    }

    private func requestAuthorization() {
        #if canImport(FamilyControls)
        if #available(iOS 16.0, *) {
            Task {
                do {
                    try await AuthorizationCenter.shared.requestAuthorization(for: .individual)
                    dispatchEvent(name: "path-ios-lock-permission", detail: [
                        "status": "granted",
                        "message": "Apple FamilyControls authorization granted."
                    ])
                } catch {
                    dispatchEvent(name: "path-ios-lock-permission", detail: [
                        "status": "denied",
                        "message": "Screen Time authorization was declined."
                    ])
                }
            }
            return
        }
        #endif

        dispatchEvent(name: "path-ios-lock-permission", detail: [
            "status": "unavailable",
            "message": "FamilyControls entitlement is required on iOS 16+."
        ])
    }

    private func applyRestrictions(payload: [String: Any]?) {
        // Apply ManagedSettingsStore.shield.applications ONLY using tokens selected
        // via Apple's FamilyActivityPicker. Never report selective in-app screens as active.
        dispatchEvent(name: "path-ios-lock-apply", detail: [
            "permissionStatus": "unavailable",
            "results": [],
            "message": "Connect FamilyActivityPicker tokens to enforce ManagedSettings shields."
        ])
    }

    private func deactivateRestrictions() {
        #if canImport(FamilyControls)
        let store = ManagedSettingsStore()
        store.shield.applications = nil
        store.shield.applicationCategories = nil
        #endif
        dispatchEvent(name: "path-ios-lock-deactivate", detail: [
            "ok": true,
            "message": "PATH LOCK shields have been removed."
        ])
    }

    private func dispatchEvent(name: String, detail: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: detail),
              let json = String(data: data, encoding: .utf8) else { return }
        let js = "window.dispatchEvent(new CustomEvent('\(name)', { detail: \(json) }));"
        DispatchQueue.main.async { [weak self] in
            self?.webView?.evaluateJavaScript(js, completionHandler: nil)
        }
    }
}

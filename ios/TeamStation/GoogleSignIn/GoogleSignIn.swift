import AuthenticationServices
import UIKit

/**
 * Google's sign-in page in the system's own sign-in sheet
 * (`ASWebAuthenticationSession`), which hands back the address the server
 * returns to through the app's own scheme. One sheet at a time.
 *
 * Every call is on the main queue, as `RCTGoogleSignIn` makes them.
 */
@objc(TSGoogleSignIn)
public class TSGoogleSignIn: NSObject, ASWebAuthenticationPresentationContextProviding {
  /// The open sheet, held until it answers: nothing else keeps it alive.
  private var session: ASWebAuthenticationSession?
  private var window: UIWindow?

  /// Answers `{status: returned, url}` or `{status: cancelled}`, or else a problem's code.
  @objc(open:scheme:completion:)
  public func open(
    _ address: String,
    scheme: String,
    completion: @escaping (NSDictionary?, NSString?) -> Void
  ) {
    guard let url = URL(string: address), url.scheme == "https", url.host?.isEmpty == false else {
      return completion(nil, "bad_address")
    }
    if session != nil { return completion(nil, "busy") }
    guard let window = Self.presentingWindow() else { return completion(nil, "no_window") }
    let opened = ASWebAuthenticationSession(url: url, callback: .customScheme(scheme)) { [weak self] returned, error in
      DispatchQueue.main.async {
        // A sheet that never started has already been answered for.
        guard let self, self.session != nil else { return }
        self.close()
        if let returned {
          completion(["status": "returned", "url": returned.absoluteString], nil)
        } else if (error as? ASWebAuthenticationSessionError)?.code == .canceledLogin {
          completion(["status": "cancelled"], nil)
        } else {
          completion(nil, "failed")
        }
      }
    }
    opened.presentationContextProvider = self
    self.window = window
    session = opened
    if !opened.start() {
      close()
      completion(nil, "failed")
    }
  }

  public func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
    window ?? ASPresentationAnchor()
  }

  private func close() {
    session = nil
    window = nil
  }

  /// The key window of a scene on screen, or nil when the app has none to show a sheet over.
  private static func presentingWindow() -> UIWindow? {
    UIApplication.shared.connectedScenes
      .compactMap { $0 as? UIWindowScene }
      .filter { $0.activationState == .foregroundActive || $0.activationState == .foregroundInactive }
      .flatMap(\.windows)
      .first { $0.isKeyWindow && !$0.isHidden }
  }
}

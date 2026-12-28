import AuthenticationServices
import ObjectiveC
import UIKit
import XCTest

/// `TSGoogleSignIn`'s one entry point, which the app declares; this bundle
/// takes no pods and cannot import the app, so the class is found by name.
@objc protocol GoogleSignInOpening {
  @objc(open:scheme:completion:)
  func open(_ address: String, scheme: String, completion: @escaping (NSDictionary?, NSString?) -> Void)
}

/// The module as React Native calls it.
@objc protocol GoogleSignInBridge {
  @objc static func moduleName() -> String
  @objc static func requiresMainQueueSetup() -> Bool
  @objc var methodQueue: DispatchQueue { get }
  @objc(open:scheme:resolve:reject:)
  func open(
    _ address: String, scheme: String, resolve: @escaping (Any?) -> Void,
    reject: @escaping (String?, String?, NSError?) -> Void)
}

/// What the module asked the system's sign-in sheet for, in place of the sheet itself.
private struct Sheet {
  let url: URL
  let callback: ASWebAuthenticationSession.Callback
  let finish: (URL?, NSError?) -> Void
  var session: ASWebAuthenticationSession?
}

/// The Google sign-in module, with `ASWebAuthenticationSession`'s own `init`
/// and `start` replaced: the system sheet asks a person, and loads a page.
final class GoogleSignInTests: XCTestCase {
  private static var sheets: [Sheet] = []
  private static var starts = true

  private typealias Finish = @convention(block) (NSURL?, NSError?) -> Void
  private typealias Init = @convention(c) (
    Unmanaged<AnyObject>, Selector, NSURL, ASWebAuthenticationSession.Callback, @escaping Finish
  ) -> Unmanaged<AnyObject>

  private let address = "https://accounts.example.test/authorize?state=abc&scope=openid%20email"
  private let initializer = NSSelectorFromString("initWithURL:callback:completionHandler:")
  private let start = NSSelectorFromString("start")
  private var originals: [(Method, IMP)] = []

  private lazy var signIn: GoogleSignInOpening = {
    let type = NSClassFromString("TSGoogleSignIn") as! NSObject.Type
    class_addProtocol(type, GoogleSignInOpening.self)
    return type.init() as! GoogleSignInOpening
  }()

  override func setUp() {
    super.setUp()
    Self.sheets = []
    Self.starts = true
    let made = class_getInstanceMethod(ASWebAuthenticationSession.self, initializer)!
    let original = unsafeBitCast(method_getImplementation(made), to: Init.self)
    let selector = initializer
    // `self` passes through unmanaged: an initializer consumes it and returns it owned.
    let replacement: @convention(block) (
      Unmanaged<AnyObject>, NSURL, ASWebAuthenticationSession.Callback, @escaping Finish
    ) -> Unmanaged<AnyObject> = { this, url, callback, finish in
      Self.sheets.append(
        Sheet(url: url as URL, callback: callback, finish: { finish($0 as NSURL?, $1) }))
      return original(this, selector, url, callback, finish)
    }
    replace(made, imp_implementationWithBlock(replacement))
    let started: @convention(block) (ASWebAuthenticationSession) -> Bool = { session in
      Self.sheets[Self.sheets.count - 1].session = session
      return Self.starts
    }
    replace(
      class_getInstanceMethod(ASWebAuthenticationSession.self, start)!,
      imp_implementationWithBlock(started))
  }

  override func tearDown() {
    for (method, implementation) in originals { method_setImplementation(method, implementation) }
    originals = []
    Self.sheets = []
    super.tearDown()
  }

  private func replace(_ method: Method, _ implementation: IMP) {
    originals.append((method, method_setImplementation(method, implementation)))
  }

  private final class Answer {
    var value: NSDictionary?
    var problem: String?
    var count = 0
  }

  /// Opens `url`, and holds what it answers.
  private func open(_ url: String? = nil, scheme: String = "teamstation") -> Answer {
    let answer = Answer()
    signIn.open(url ?? address, scheme: scheme) { value, problem in
      answer.value = value
      answer.problem = problem as String?
      answer.count += 1
    }
    return answer
  }

  /// Lets the module's hop back to the main queue run.
  private func settle() {
    let turned = expectation(description: "the main queue turned")
    DispatchQueue.main.async { turned.fulfill() }
    wait(for: [turned], timeout: 5)
  }

  private func failure(_ code: ASWebAuthenticationSessionError.Code) -> NSError {
    NSError(domain: ASWebAuthenticationSessionErrorDomain, code: code.rawValue)
  }

  func testEachSchemeComesBackWithItsReturnAddress() {
    let schemes = ["teamstation", "teamstation-develop"]
    for scheme in schemes {
      let answer = open(scheme: scheme)
      XCTAssertEqual(answer.count, 0, "answers only when the sheet does")
      let sheet = Self.sheets.last!
      XCTAssertEqual(sheet.url.absoluteString, address)
      for other in schemes {
        XCTAssertEqual(
          sheet.callback.matchesURL(URL(string: "\(other)://google-sign-in?request=1")!), other == scheme)
      }
      let returned = "\(scheme)://google-sign-in?request=gsi_1&code=a%20b"
      sheet.finish(URL(string: returned), nil)
      settle()
      XCTAssertEqual(answer.value, ["status": "returned", "url": returned])
      XCTAssertNil(answer.problem)
      XCTAssertEqual(answer.count, 1)
    }
    XCTAssertEqual(Self.sheets.count, 2, "a sheet that answered leaves room for the next")
  }

  func testTheSheetStandsOverTheAppsWindow() {
    _ = open()
    let session = Self.sheets.last!.session!
    let window = UIApplication.shared.connectedScenes
      .compactMap { ($0 as? UIWindowScene)?.keyWindow }.first!
    let provider = session.presentationContextProvider!
    XCTAssertTrue(provider.presentationAnchor(for: session) === window)
    XCTAssertFalse(session.prefersEphemeralWebBrowserSession, "Google's own sign-in is shared")
  }

  func testClosingTheSheetIsCancelled() {
    let answer = open()
    Self.sheets.last!.finish(nil, failure(.canceledLogin))
    settle()
    XCTAssertEqual(answer.value, ["status": "cancelled"])
    XCTAssertNil(answer.problem)
  }

  func testAnyOtherErrorFails() {
    let answer = open()
    Self.sheets.last!.finish(nil, failure(.presentationContextInvalid))
    settle()
    XCTAssertNil(answer.value)
    XCTAssertEqual(answer.problem, "failed")
  }

  func testASecondStartIsRefusedAndTheFirstStillAnswers() {
    let first = open()
    let second = open()
    XCTAssertEqual(second.problem, "busy")
    XCTAssertEqual(Self.sheets.count, 1)
    Self.sheets[0].finish(URL(string: "teamstation://google-sign-in"), nil)
    settle()
    XCTAssertEqual(first.value?["status"] as? String, "returned")
    XCTAssertEqual(second.count, 1)
  }

  func testASheetThatDoesNotStartFailsOnceAndLeavesRoom() {
    Self.starts = false
    let answer = open()
    XCTAssertEqual(answer.problem, "failed")
    Self.sheets.last!.finish(nil, failure(.presentationContextNotProvided))
    settle()
    XCTAssertEqual(answer.count, 1)
    Self.starts = true
    XCTAssertNil(open().problem)
  }

  func testNoWindowToPresentFrom() {
    let windows = UIApplication.shared.connectedScenes
      .compactMap { $0 as? UIWindowScene }.flatMap(\.windows).filter { !$0.isHidden }
    let key = windows.first { $0.isKeyWindow }
    windows.forEach { $0.isHidden = true }
    defer {
      windows.forEach { $0.isHidden = false }
      key?.makeKeyAndVisible()
    }
    XCTAssertEqual(open().problem, "no_window")
    XCTAssertTrue(Self.sheets.isEmpty)
  }

  func testTheBridgeResolvesAnAnswerAndRejectsAProblemByCode() {
    let type = NSClassFromString("RCTGoogleSignIn") as! NSObject.Type
    class_addProtocol(type, GoogleSignInBridge.self)
    let bridgeType = type as! GoogleSignInBridge.Type
    XCTAssertEqual(bridgeType.moduleName(), "TSGoogleSignIn")
    XCTAssertFalse(bridgeType.requiresMainQueueSetup())
    let bridge = type.init() as! GoogleSignInBridge
    XCTAssertTrue(bridge.methodQueue === DispatchQueue.main)
    var resolved: [NSDictionary] = []
    var rejected: [[String?]] = []
    let call = { [address] in
      bridge.open(
        address, scheme: "teamstation", resolve: { resolved.append($0 as! NSDictionary) },
        reject: { code, message, _ in rejected.append([code, message]) })
    }
    call()
    call()
    XCTAssertEqual(rejected, [["busy", "Google sign-in could not be shown"]], "one module, one sheet")
    Self.sheets.last!.finish(nil, failure(.canceledLogin))
    settle()
    XCTAssertEqual(resolved, [["status": "cancelled"]])
  }

  func testOnlyAnHttpsAddressIsOpened() {
    for bad in ["http://accounts.example.test/", "teamstation://google-sign-in", "https:///path", "", "not an address"] {
      XCTAssertEqual(open(bad).problem, "bad_address", bad)
    }
    XCTAssertTrue(Self.sheets.isEmpty)
  }
}

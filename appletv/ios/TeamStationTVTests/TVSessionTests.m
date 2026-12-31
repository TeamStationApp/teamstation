#import <XCTest/XCTest.h>
#import <Foundation/Foundation.h>
#import <Security/Security.h>

typedef void (^TVResolve)(id);
typedef void (^TVReject)(NSString *, NSString *, NSError *);
@interface TVSession : NSObject
+ (BOOL)requiresMainQueueSetup;
- (NSMutableDictionary *)query;
- (void)load:(TVResolve)resolve reject:(TVReject)reject;
- (void)save:(NSString *)value resolve:(TVResolve)resolve reject:(TVReject)reject;
- (void)clear:(TVResolve)resolve reject:(TVReject)reject;
@end
@interface IsolatedTVSession : TVSession
@end
@implementation IsolatedTVSession
- (NSMutableDictionary *)query {
  NSMutableDictionary *query = [super query];
  query[(__bridge id)kSecAttrService] = @"app.teamstation.tv.tests.session";
  return query;
}
@end
@interface InvalidTVSession : TVSession
@end
@implementation InvalidTVSession
- (NSMutableDictionary *)query {return [@{(__bridge id)kSecClass:@"invalid-class"} mutableCopy];}
@end
@interface NSObject (TVBundleURL)
- (NSURL *)bundleURL;
- (NSURL *)sourceURLForBridge:(id)bridge;
@end
@interface TVSessionTests : XCTestCase
@end
@implementation TVSessionTests
- (void)testEmbeddedApiAddress {
  NSString *address = [[NSBundle mainBundle] objectForInfoDictionaryKey:@"TVApiBaseUrl"];
  XCTAssertTrue([address isKindOfClass:[NSString class]]);
  NSURL *url = [NSURL URLWithString:address];
  XCTAssertEqualObjects(url.scheme, @"https");
  XCTAssertTrue(url.host.length > 0);
  XCTAssertEqualObjects(url.path, @"/api/v1");
  XCTAssertFalse([address containsString:@"$("]);
}
- (void)testDevelopmentBundleURL {
  id delegate = [NSClassFromString(@"TeamStationTV.ReactNativeDelegate") new];
  XCTAssertNotNil(delegate);
  const char *old = getenv("TV_METRO_URL");
  NSString *previous = old ? [NSString stringWithUTF8String:old] : nil;
  setenv("TV_METRO_URL", "http://localhost:8097/index.bundle", 1);
  XCTAssertEqualObjects([[delegate bundleURL] absoluteString], @"http://localhost:8097/index.bundle");
  XCTAssertEqualObjects([[delegate sourceURLForBridge:nil] absoluteString], @"http://localhost:8097/index.bundle");
  unsetenv("TV_METRO_URL");
  XCTAssertNotEqualObjects([[delegate bundleURL] absoluteString], @"http://localhost:8097/index.bundle");
  if (previous) setenv("TV_METRO_URL", previous.UTF8String, 1);
}
- (void)testPersistentSessionLifecycle {
  TVSession *store = [IsolatedTVSession new];
  XCTAssertNotEqualObjects([store query][(__bridge id)kSecAttrService], [[TVSession new] query][(__bridge id)kSecAttrService]);
  TVReject reject = ^(NSString *code, NSString *message, NSError *error) {XCTFail(@"%@ %@", code, message);};
  XCTAssertFalse([TVSession requiresMainQueueSetup]);
  [store clear:^(id value) {} reject:reject];
  [store load:^(id value) {XCTAssertNil(value);} reject:reject];
  [store save:@"fixture-first" resolve:^(id value) {} reject:reject];
  [store load:^(id value) {XCTAssertEqualObjects(value, @"fixture-first");} reject:reject];
  [store save:@"fixture-updated" resolve:^(id value) {} reject:reject];
  [[IsolatedTVSession new] load:^(id value) {XCTAssertEqualObjects(value, @"fixture-updated");} reject:reject];
  [store clear:^(id value) {} reject:reject];
  [store clear:^(id value) {} reject:reject];
  [store load:^(id value) {XCTAssertNil(value);} reject:reject];
}
- (void)testKeychainFailuresReject {
  TVSession *store = [InvalidTVSession new];
  __block NSInteger failures = 0;
  TVResolve resolve = ^(id value) {XCTFail(@"Invalid Keychain query succeeded");};
  TVReject reject = ^(NSString *code, NSString *message, NSError *error) {XCTAssertEqualObjects(code,@"storage");XCTAssertTrue(message.length>0);failures++;};
  [store load:resolve reject:reject];
  [store save:@"fixture" resolve:resolve reject:reject];
  [store clear:resolve reject:reject];
  XCTAssertEqual(failures,3);
}
@end

#import <GameController/GameController.h>
@interface TVRemote : NSObject
+ (BOOL)requiresMainQueueSetup;
- (dispatch_queue_t)methodQueue;
- (NSArray *)supportedEvents;
- (void)startObserving;
- (void)stopObserving;
- (void)attachPad:(GCMicroGamepad *)pad;
- (void)samplePad:(GCMicroGamepad *)pad x:(float)x y:(float)y;
- (void)sendEventWithName:(NSString *)name body:(id)body;
@end
@interface CapturedTVRemote : TVRemote
@property(nonatomic, strong) NSMutableArray *events;
@end
@implementation CapturedTVRemote
- (void)sendEventWithName:(NSString *)name body:(id)body { [self.events addObject:body]; }
@end
@interface TVRemoteTests : XCTestCase
@end
@implementation TVRemoteTests
- (void)testAbsoluteTouchLifecycle {
  CapturedTVRemote *remote = [CapturedTVRemote new]; remote.events = [NSMutableArray new];
  XCTAssertTrue([TVRemote requiresMainQueueSetup]);
  XCTAssertEqual([remote methodQueue], dispatch_get_main_queue());
  XCTAssertEqualObjects([remote supportedEvents], (@[@"tvEdgeSwipe"]));
  [remote startObserving];
  [remote attachPad:nil];
  [remote samplePad:nil x:0 y:0];
  GCController *controller = [GCController controllerWithMicroGamepad];
  GCMicroGamepad *pad = controller.microGamepad;
  pad.reportsAbsoluteDpadValues = NO;
  [remote attachPad:pad]; [remote attachPad:pad];
  [[NSNotificationCenter defaultCenter] postNotificationName:GCControllerDidConnectNotification object:controller];
  XCTAssertTrue(pad.reportsAbsoluteDpadValues);
  pad.dpad.valueChangedHandler(pad.dpad, -0.95, 0.1);
  pad.dpad.valueChangedHandler(pad.dpad, -0.8, 0.1);
  pad.dpad.valueChangedHandler(pad.dpad, 0.1, 0.1);
  pad.dpad.valueChangedHandler(pad.dpad, 0.8, 0.1);
  XCTAssertEqual(remote.events.count, 1);
  XCTAssertLessThan([remote.events[0][@"start"][@"x"] doubleValue], 0.1);
  [remote samplePad:pad x:0 y:0];
  [remote samplePad:pad x:0.9 y:0.2];
  [remote samplePad:pad x:-0.1 y:0.2];
  XCTAssertEqual(remote.events.count, 2);
  [remote stopObserving];
  XCTAssertFalse(pad.reportsAbsoluteDpadValues);
  XCTAssertNil(pad.dpad.valueChangedHandler);
  __block NSInteger restored = 0;
  pad.dpad.valueChangedHandler = ^(GCControllerDirectionPad *dpad, float x, float y) { restored++; };
  [remote startObserving]; [remote attachPad:pad]; [remote stopObserving];
  pad.dpad.valueChangedHandler(pad.dpad, 0, 0);
  XCTAssertEqual(restored, 1);
}
@end

#import <UIKit/UIKit.h>
#import <UIKit/UIGestureRecognizerSubclass.h>
@interface NSObject (TVBoundaryFactory)
- (UIView *)view;
@end
@interface TVPlaybackBoundaryView : UIView <UIGestureRecognizerDelegate>
@property(nonatomic) BOOL transportEnabled;
@property(nonatomic) BOOL scrubEnabled;
@property(nonatomic) BOOL statsPanEnabled;
@property(nonatomic, copy) void (^onStatsPan)(NSDictionary *);
@property(nonatomic) BOOL transportPress;
@property(nonatomic, strong) UIGestureRecognizer *pressMonitor;
@property(nonatomic, strong) UIPanGestureRecognizer *panMonitor;
@property(nonatomic, copy) void (^onCancelTransport)(NSDictionary *);
@property(nonatomic, copy) void (^onTransportRelease)(NSDictionary *);
@property(nonatomic, copy) void (^onPanCancelled)(NSDictionary *);
- (void)cancelTransport;
- (void)panChanged:(UIPanGestureRecognizer *)recognizer;
@end
@interface TestCancelledPan : UIPanGestureRecognizer
@property(nonatomic) UIGestureRecognizerState reportedState;
@property(nonatomic) CGPoint reportedTranslation;
@property(nonatomic) CGPoint reportedVelocity;
@end
@implementation TestCancelledPan
- (UIGestureRecognizerState)state { return self.reportedState; }
- (CGPoint)translationInView:(UIView *)view { return self.reportedTranslation; }
- (CGPoint)velocityInView:(UIView *)view { return self.reportedVelocity; }
@end
@interface TestTransportPress : UIPress
@property(nonatomic) UIPressType testType;
@end
@implementation TestTransportPress
- (UIPressType)type { return self.testType; }
@end
// UIKit constructs real focus contexts; a protocol-shaped double avoids its private initializer.
@interface TestTransportFocus : NSObject
@property(nonatomic, strong) UIView *previous;
@end
@implementation TestTransportFocus
- (UIView *)previouslyFocusedView { return self.previous; }
- (UIFocusHeading)focusHeading { return UIFocusHeadingRight; }
@end
@interface TVTransportBoundaryTests : XCTestCase @end
@implementation TVTransportBoundaryTests
- (void)testPressOwnershipAndLifecycleCancellation {
  id manager = [NSClassFromString(@"TVPlaybackBoundaryManager") new];
  TVPlaybackBoundaryView *view = (TVPlaybackBoundaryView *)[manager view];
  XCTAssertTrue([view isKindOfClass:TVPlaybackBoundaryView.class]);
  view.frame = CGRectMake(0, 0, 800, 400);
  UIWindowScene *scene = (UIWindowScene *)UIApplication.sharedApplication.connectedScenes.anyObject;
  UIWindow *window = scene.windows.firstObject;
  XCTAssertNotNil(window);
  [window addSubview:view];
  __block NSInteger cancelled = 0;
  view.onCancelTransport = ^(NSDictionary *event) { cancelled++; };
  view.transportEnabled = YES;
  XCTAssertTrue(view.pressMonitor.enabled);
  TestTransportPress *press = [TestTransportPress new];
  for (NSNumber *kind in @[@(UIPressTypeLeftArrow), @(UIPressTypeRightArrow), @(UIPressTypeUpArrow)]) {
    press.testType = kind.integerValue;
    XCTAssertTrue([view gestureRecognizer:view.pressMonitor shouldReceivePress:press]);
  }
  UIView *child = [UIView new]; [view addSubview:child];
  TestTransportFocus *context = [TestTransportFocus new]; context.previous = child;
  press.testType = UIPressTypeRightArrow;
  [view gestureRecognizer:view.pressMonitor shouldReceivePress:press];
  XCTAssertFalse([view shouldUpdateFocusInContext:(UIFocusUpdateContext *)context]);
  press.testType = UIPressTypeDownArrow;
  XCTAssertFalse([view gestureRecognizer:view.pressMonitor shouldReceivePress:press]);
  [view shouldUpdateFocusInContext:(UIFocusUpdateContext *)context];
  XCTAssertFalse([view gestureRecognizer:view.pressMonitor shouldReceiveTouch:nil]);
  XCTAssertTrue([view gestureRecognizer:view.pressMonitor shouldRecognizeSimultaneouslyWithGestureRecognizer:[UIGestureRecognizer new]]);
  [view.pressMonitor pressesBegan:[NSSet setWithObject:press] withEvent:nil];
  XCTAssertTrue(view.transportPress);
  __block NSString *releasedDirection = nil;
  view.onTransportRelease = ^(NSDictionary *event) { releasedDirection = event[@"direction"]; };
  for (NSNumber *kind in @[@(UIPressTypeLeftArrow), @(UIPressTypeRightArrow), @(UIPressTypeUpArrow)]) {
    press.testType = kind.integerValue;
    [view.pressMonitor pressesEnded:[NSSet setWithObject:press] withEvent:nil];
    XCTAssertEqualObjects(releasedDirection, kind.integerValue == UIPressTypeLeftArrow ? @"left" : kind.integerValue == UIPressTypeRightArrow ? @"right" : @"up");
  }
  XCTestExpectation *released = [self expectationWithDescription:@"press ownership released"];
  dispatch_async(dispatch_get_main_queue(), ^{ XCTAssertFalse(view.transportPress); [released fulfill]; });
  [self waitForExpectations:@[released] timeout:1];
  // A recognizer reset also releases focus ownership without reporting cancellation.
  [view.pressMonitor pressesBegan:[NSSet setWithObject:press] withEvent:nil];
  XCTAssertTrue(view.transportPress);
  [view.pressMonitor reset];
  XCTestExpectation *reset = [self expectationWithDescription:@"reset releases ownership"];
  dispatch_async(dispatch_get_main_queue(), ^{
    XCTAssertFalse(view.transportPress);
    XCTAssertEqual(cancelled, 0);
    [reset fulfill];
  });
  [self waitForExpectations:@[reset] timeout:1];
  view.scrubEnabled = YES;
  XCTAssertFalse([view shouldUpdateFocusInContext:(UIFocusUpdateContext *)context]);
  view.scrubEnabled = NO;
  XCTAssertTrue([view shouldUpdateFocusInContext:(UIFocusUpdateContext *)context]);
  [view.pressMonitor pressesCancelled:[NSSet setWithObject:press] withEvent:nil];
  XCTAssertEqual(cancelled, 1);
  [[NSNotificationCenter defaultCenter] postNotificationName:GCControllerDidDisconnectNotification object:nil];
  [[NSNotificationCenter defaultCenter] postNotificationName:UIApplicationWillResignActiveNotification object:nil];
  XCTAssertEqual(cancelled, 3);
  view.transportEnabled = NO;
  XCTAssertFalse(view.pressMonitor.enabled);
  press.testType = UIPressTypeLeftArrow;
  XCTAssertFalse([view gestureRecognizer:view.pressMonitor shouldReceivePress:press]);
  [view removeFromSuperview];
  XCTAssertEqual(cancelled, 4);
  view.onCancelTransport = nil; [view cancelTransport];
}
- (void)testStatsPanPreservesContinuousCoordinatesAndTerminalPhases {
  TVPlaybackBoundaryView *view = [[TVPlaybackBoundaryView alloc] initWithFrame:CGRectMake(0, 0, 800, 400)];
  NSMutableArray<NSDictionary *> *events = [NSMutableArray new];
  view.onStatsPan = ^(NSDictionary *event) { [events addObject:event]; };
  TestCancelledPan *pan = [TestCancelledPan new];
  pan.reportedState = UIGestureRecognizerStateBegan;
  [view panChanged:pan];
  XCTAssertEqual(events.count, 0); // Ordinary transport pans are not stats input.
  view.statsPanEnabled = YES;
  NSArray *states = @[@(UIGestureRecognizerStateBegan), @(UIGestureRecognizerStateChanged), @(UIGestureRecognizerStateEnded), @(UIGestureRecognizerStateCancelled)];
  NSArray *names = @[@"Began", @"Changed", @"Ended", @"Cancelled"];
  for (NSUInteger i = 0; i < states.count; i++) {
    pan.reportedState = [states[i] integerValue];
    pan.reportedTranslation = CGPointMake(99, -12.5 * (i + 1));
    pan.reportedVelocity = CGPointMake(700, -240.25 * (i + 1));
    [view panChanged:pan];
    XCTAssertEqualObjects(events.lastObject, (@{@"state": names[i], @"y": @(-12.5 * (i + 1)), @"velocityY": @(-240.25 * (i + 1))}));
  }
  XCTAssertEqual(events.count, 4);
  view.statsPanEnabled = NO;
  [view panChanged:pan];
  XCTAssertEqual(events.count, 4);
  view.statsPanEnabled = YES;
  view.onStatsPan = nil;
  [view panChanged:pan]; // Unmounting the callback is safe during a gesture.
}
- (void)testNativePanCancellationReachesThePlayer {
  TVPlaybackBoundaryView *view = [[TVPlaybackBoundaryView alloc] initWithFrame:CGRectMake(0, 0, 800, 400)];
  UIWindowScene *scene = (UIWindowScene *)UIApplication.sharedApplication.connectedScenes.anyObject;
  [scene.windows.firstObject addSubview:view];
  XCTAssertFalse(view.panMonitor.enabled);
  XCTAssertFalse([view gestureRecognizer:view.panMonitor shouldReceiveTouch:nil]);
  view.scrubEnabled = YES;
  XCTAssertTrue([view gestureRecognizer:view.panMonitor shouldReceiveTouch:nil]);
  XCTAssertFalse([view gestureRecognizer:view.panMonitor shouldReceivePress:[TestTransportPress new]]);
  __block NSInteger cancelled = 0;
  view.onPanCancelled = ^(NSDictionary *event) { cancelled++; };
  TestCancelledPan *pan = [TestCancelledPan new];
  for (NSNumber *state in @[@(UIGestureRecognizerStateBegan), @(UIGestureRecognizerStateChanged), @(UIGestureRecognizerStateEnded)]) {
    pan.reportedState = state.integerValue;
    [view panChanged:pan];
  }
  XCTAssertEqual(cancelled, 0);
  // RN omits this native enum state from its JS event body. Our native target
  // receives it directly, without relying on a fabricated JS "Cancelled" event.
  pan.reportedState = UIGestureRecognizerStateCancelled;
  [view panChanged:pan];
  XCTAssertEqual(cancelled, 1);
  view.scrubEnabled = NO;
  XCTAssertFalse(view.panMonitor.enabled);
  [view removeFromSuperview];
}
@end
@interface UIView (TVReactSubviews)
- (void)insertReactSubview:(UIView *)subview atIndex:(NSInteger)index;
- (void)removeReactSubview:(UIView *)subview;
- (void)didUpdateReactSubviews;
@end
@interface TVBlurView : UIView
@property(nonatomic, strong) UIVisualEffectView *blur;
@property(nonatomic, strong) UIView *tint;
@property(nonatomic, strong) UIView *focusLight;
@property(nonatomic, strong) UIColor *shade;
@property(nonatomic) CGFloat tintOpacity;
@property(nonatomic) BOOL highlighted;
- (void)updateAppearance;
@end
@interface TVBlurTests : XCTestCase @end
@implementation TVBlurTests
- (void)testTintBlurAndFocus {
  TVBlurView *view = [[TVBlurView alloc] initWithFrame:CGRectMake(0, 0, 460, 100)];
  view.shade = UIColor.whiteColor; view.tintOpacity = 0.8;
  [view layoutSubviews];
  XCTAssertNotNil(view.blur.effect);
  XCTAssertEqualWithAccuracy(CGColorGetAlpha(view.tint.backgroundColor.CGColor), 0.8, 0.001);
  XCTAssertTrue(CGRectEqualToRect(view.blur.frame, view.bounds));
  XCTAssertTrue(CGRectEqualToRect(view.tint.frame, view.bounds));
  XCTAssertTrue(CGRectEqualToRect(view.focusLight.frame, view.bounds));
  XCTAssertEqual(view.layer.cornerRadius, 20);
  XCTAssertTrue(view.clipsToBounds); XCTAssertFalse(view.userInteractionEnabled);
  view.highlighted = YES;
  XCTAssertGreaterThan(CGColorGetAlpha(view.focusLight.backgroundColor.CGColor), 0);
  view.shade = [UIColor colorWithWhite:0.8 alpha:1];
  CGFloat white = 0, alpha = 0; [view.tint.backgroundColor getWhite:&white alpha:&alpha];
  XCTAssertEqualWithAccuracy(white, 0.8, 0.001); XCTAssertEqualWithAccuracy(alpha, 0.8, 0.001);
  view.highlighted = NO;
  XCTAssertEqual(CGColorGetAlpha(view.focusLight.backgroundColor.CGColor), 0);
  view.tintOpacity = 2; XCTAssertEqual(view.tintOpacity, 1);
  view.tintOpacity = -1; XCTAssertEqual(view.tintOpacity, 0);
}
@end
@interface TVPosterView : UIImageView
@property(nonatomic, copy) NSString *uri;
@property(nonatomic, strong) NSURLSessionDataTask *task;
@property(nonatomic, strong) UIView *previewSurface;
@property(nonatomic, strong) UIView *previewSheen;
@property(nonatomic) BOOL previewFocused;
- (void)updatePreviewFocus;
- (void)updateMotion;
@end
@interface TVSearchCell : UICollectionViewCell
@property(nonatomic, strong) TVPosterView *icon;
@property(nonatomic, strong) UILabel *titleLabel;
@property(nonatomic, strong) UILabel *detailLabel;
- (void)configure:(NSDictionary *)item;
- (void)applyFocus:(BOOL)focused;
@end
@interface TVSearchResults : UICollectionViewController <UICollectionViewDelegateFlowLayout>
@property(nonatomic, copy) NSArray *items;
@property(nonatomic, copy) NSString *status;
@property(nonatomic, copy) void (^selection)(NSString *);
@property(nonatomic, strong) UILabel *message;
@end
@interface TVSearchContainer : UISearchContainerViewController
@property(nonatomic, copy) void (^closeSearch)(void);
@end
@interface TVSearchView : UIView <UISearchResultsUpdating, UISearchControllerDelegate, UIAdaptivePresentationControllerDelegate>
@property(nonatomic, copy) NSArray *items;
@property(nonatomic, copy) NSString *status;
@property(nonatomic, copy) void (^onQuery)(NSDictionary *);
@property(nonatomic, copy) void (^onSelect)(NSDictionary *);
@property(nonatomic, copy) void (^onDismiss)(NSDictionary *);
@property(nonatomic, strong) TVSearchResults *results;
@property(nonatomic, strong) UISearchController *search;
@property(nonatomic, strong) TVSearchContainer *container;
- (void)closeSearch;
@end
@interface TVFixtureProtocol : NSURLProtocol @end
@implementation TVFixtureProtocol
+ (BOOL)canInitWithRequest:(NSURLRequest *)request { return [request.URL.host isEqualToString:@"poster.example.test"]; }
+ (NSURLRequest *)canonicalRequestForRequest:(NSURLRequest *)request { return request; }
- (void)startLoading {
  if ([self.request.URL.path isEqualToString:@"/error"]) {
    [self.client URLProtocol:self didFailWithError:[NSError errorWithDomain:NSURLErrorDomain code:NSURLErrorCannotConnectToHost userInfo:nil]];
    return;
  }
  UIGraphicsImageRenderer *renderer = [[UIGraphicsImageRenderer alloc] initWithSize:CGSizeMake(10,10)];
  NSData *data = UIImagePNGRepresentation([renderer imageWithActions:^(UIGraphicsImageRendererContext *context) { [UIColor.greenColor setFill]; UIRectFill(CGRectMake(0,0,10,10)); }]);
  [self.client URLProtocol:self didReceiveResponse:[[NSURLResponse alloc] initWithURL:self.request.URL MIMEType:@"image/png" expectedContentLength:data.length textEncodingName:nil] cacheStoragePolicy:NSURLCacheStorageNotAllowed];
  [self.client URLProtocol:self didLoadData:data];
  [self.client URLProtocolDidFinishLoading:self];
}
- (void)stopLoading {}
@end
@interface TVMenuPress : UIPress @end
@implementation TVMenuPress
- (UIPressType)type { return UIPressTypeMenu; }
@end
@interface NSObject (TVManagedView)
- (UIView *)view;
@end
@interface TVGradientView : UIView
@property(nonatomic, strong) CAGradientLayer *gradient;
@property(nonatomic, copy) NSString *gradientDirection;
@property(nonatomic) CGFloat maxOpacity;
@end
// Views that count how often something has them look at the settings again.
@interface TVCountedBlurView : TVBlurView
@property(nonatomic) NSInteger updates;
@end
@implementation TVCountedBlurView
- (void)updateAppearance { self.updates++; [super updateAppearance]; }
@end
@interface TVCountedPosterView : TVPosterView
@property(nonatomic) NSInteger updates;
@end
@implementation TVCountedPosterView
- (void)updateMotion { self.updates++; [super updateMotion]; }
@end
@interface TVPresentationTests : XCTestCase @end
@implementation TVPresentationTests
- (unsigned char)alphaOfImage:(UIImage *)image x:(size_t)x y:(size_t)y {
  size_t width = (size_t)image.size.width, height = (size_t)image.size.height;
  CGColorSpaceRef space = CGColorSpaceCreateDeviceRGB();
  CGContextRef context = CGBitmapContextCreate(NULL,width,height,8,width*4,space,kCGImageAlphaPremultipliedLast);
  CGContextDrawImage(context,CGRectMake(0,0,width,height),image.CGImage);
  unsigned char alpha = ((unsigned char *)CGBitmapContextGetData(context))[(y*width+x)*4+3];
  CGContextRelease(context); CGColorSpaceRelease(space);
  return alpha;
}
- (void)testSettingChangesReachNoView {
  TVCountedBlurView *blur = [[TVCountedBlurView alloc] initWithFrame:CGRectMake(0,0,460,100)];
  TVCountedPosterView *poster = [[TVCountedPosterView alloc] initWithFrame:CGRectMake(0,0,160,90)];
  blur.updates = 0; poster.updates = 0;
  for (NSNotificationName name in @[UIAccessibilityReduceTransparencyStatusDidChangeNotification, UIAccessibilityReduceMotionStatusDidChangeNotification])
    [[NSNotificationCenter defaultCenter] postNotificationName:name object:nil];
  XCTAssertEqual(blur.updates,0); XCTAssertEqual(poster.updates,0);
}
- (void)testViewsStartTranslucentAndMoveWithFocus {
  TVBlurView *blur = [[TVBlurView alloc] initWithFrame:CGRectMake(0,0,460,100)];
  XCTAssertNotNil(blur.blur.effect);
  XCTAssertEqualWithAccuracy(CGColorGetAlpha(blur.tint.backgroundColor.CGColor),blur.tintOpacity,0.001);
  TVPosterView *poster = [[TVPosterView alloc] initWithFrame:CGRectMake(0,0,160,90)];
  XCTAssertTrue(poster.adjustsImageWhenAncestorFocused);
  poster.previewFocused = YES;
  XCTAssertEqualWithAccuracy(poster.previewSurface.transform.a,1.1,0.001);
  XCTAssertEqual(poster.previewSurface.motionEffects.count,2);
  XCTAssertEqual(poster.previewSheen.alpha,1);
  TVSearchCell *cell = [[TVSearchCell alloc] initWithFrame:CGRectMake(0,0,560,182)];
  [cell applyFocus:YES];
  XCTAssertEqualWithAccuracy(cell.transform.a,1.035,0.001);
}
- (void)testPosterRoundsArtworkWithoutClippingNativeFocus {
  UIImage *source = [[[UIGraphicsImageRenderer alloc] initWithSize:CGSizeMake(60,120)] imageWithActions:^(UIGraphicsImageRendererContext *context) {
    [UIColor.greenColor setFill]; [context fillRect:CGRectMake(0,0,60,120)];
  }];
  TVPosterView *poster = [[TVPosterView alloc] initWithFrame:CGRectMake(0,0,160,90)];
  poster.image = source;
  XCTAssertFalse(poster.clipsToBounds);
  XCTAssertTrue(poster.masksFocusEffectToContents);
  XCTAssertTrue(CGSizeEqualToSize(poster.image.size,poster.bounds.size));
  for (NSNumber *x in @[@0,@159]) for (NSNumber *y in @[@0,@89])
    XCTAssertEqual([self alphaOfImage:poster.image x:x.unsignedIntegerValue y:y.unsignedIntegerValue],0);
  XCTAssertEqual([self alphaOfImage:poster.image x:80 y:45],255);
  XCTAssertEqual([self alphaOfImage:poster.image x:1 y:45],255);
  UIImage *cached = poster.image;
  [poster layoutSubviews]; [poster updateMotion]; poster.previewFocused = YES;
  XCTAssertEqual(poster.image,cached);
  XCTAssertTrue(poster.adjustsImageWhenAncestorFocused);
  XCTAssertTrue(poster.previewSurface.clipsToBounds);
  XCTAssertEqual(poster.previewSurface.layer.cornerRadius,12);
  poster.contentMode = UIViewContentModeScaleAspectFit;
  XCTAssertNotEqual(poster.image,cached);
  XCTAssertEqual([self alphaOfImage:poster.image x:1 y:45],0);
  XCTAssertEqual([self alphaOfImage:poster.image x:80 y:45],255);
  poster.bounds = CGRectMake(0,0,120,240); [poster layoutSubviews];
  XCTAssertTrue(CGSizeEqualToSize(poster.image.size,poster.bounds.size));
  XCTAssertEqual([self alphaOfImage:poster.image x:0 y:0],0);
  XCTAssertEqual([self alphaOfImage:poster.image x:60 y:120],255);
  poster.bounds = CGRectZero; [poster layoutSubviews]; XCTAssertNil(poster.image);
  poster.bounds = CGRectMake(0,0,160,90); [poster layoutSubviews]; XCTAssertNotNil(poster.image);
  poster.image = nil; [poster layoutSubviews]; XCTAssertNil(poster.image);
  poster.image = [UIImage new]; XCTAssertNil(poster.image);
  poster.image = source; XCTAssertNotNil(poster.image);
  poster.uri = @"file:///invalid"; XCTAssertNil(poster.image);
}
- (void)testRoundedSearchSymbolsRetainTemplateTint {
  TVPosterView *poster = [[TVPosterView alloc] initWithFrame:CGRectMake(0,0,80,134)];
  poster.contentMode = UIViewContentModeScaleAspectFit;
  poster.tintColor = UIColor.whiteColor;
  for (NSString *name in @[@"person.crop.square",@"sportscourt"]) {
    UIImage *symbol = [UIImage systemImageNamed:name];
    poster.image = symbol;
    XCTAssertEqual(poster.image.renderingMode,UIImageRenderingModeAlwaysTemplate);
    poster.image = [symbol imageWithRenderingMode:UIImageRenderingModeAlwaysOriginal];
    XCTAssertEqual(poster.image.renderingMode,UIImageRenderingModeAlwaysOriginal);
  }
}
- (void)testSystemSearchDismissalNotifiesReactOnce {
  TVSearchView *view = [TVSearchView new];
  __block NSInteger count = 0;
  view.onDismiss = ^(NSDictionary *event) { count++; };
  [view didDismissSearchController:view.search];
  [view closeSearch];
  [view presentationControllerDidDismiss:nil];
  XCTAssertEqual(count,1);
}
- (void)testGradientTracksPanelBounds {
  TVGradientView *view = (TVGradientView *)[[NSClassFromString(@"TVGradientManager") new] view];
  view.frame = CGRectMake(0,0,1920,216); view.gradientDirection = @"bottom"; view.maxOpacity = 0.1;
  [view layoutSubviews];
  CAGradientLayer *layer = view.gradient;
  XCTAssertEqualObjects(layer.locations,(@[@0,@0.35,@1]));
  XCTAssertEqual(layer, view.layer);
  XCTAssertEqualWithAccuracy(CGColorGetAlpha((__bridge CGColorRef)layer.colors[0]),0.1,0.001);
  XCTAssertEqualWithAccuracy(CGColorGetAlpha((__bridge CGColorRef)layer.colors[2]),0,0.001);
  view.maxOpacity = 0.15;
  XCTAssertEqualWithAccuracy(CGColorGetAlpha((__bridge CGColorRef)layer.colors[0]),0.15,0.001);
  view.maxOpacity = -1; XCTAssertEqual(view.maxOpacity,0);
  view.maxOpacity = 2; XCTAssertEqual(view.maxOpacity,1);
  XCTAssertTrue(CGPointEqualToPoint(layer.startPoint,CGPointMake(0,1)));
  view.frame = CGRectMake(0,0,1920,356); [view layoutSubviews]; XCTAssertEqual(layer.bounds.size.height,356);
  view.gradientDirection = @"right"; XCTAssertEqual(layer.startPoint.x,1); XCTAssertEqual(layer.endPoint.x,0);
  view.gradientDirection = @"left"; XCTAssertEqual(layer.startPoint.x,0); XCTAssertEqual(layer.endPoint.x,1);
}
- (void)testBottomGradientCompositesAnEvenTransparentRamp {
  TVGradientView *view = (TVGradientView *)[[NSClassFromString(@"TVGradientManager") new] view];
  view.frame = CGRectMake(0,0,4,100); view.gradientDirection = @"bottom";
  for (NSNumber *opacity in @[@0.1, @0.5]) {
    view.maxOpacity = opacity.doubleValue; [view layoutSubviews];
    CGColorSpaceRef space = CGColorSpaceCreateDeviceRGB();
    CGContextRef context = CGBitmapContextCreate(NULL,4,100,8,16,space,kCGImageAlphaPremultipliedLast);
    [view.layer renderInContext:context];
    unsigned char *pixels = CGBitmapContextGetData(context);
    int first = pixels[3], middle = pixels[50*16+3], last = pixels[99*16+3];
    XCTAssertLessThanOrEqual(MIN(first,last),2);
    XCTAssertEqualWithAccuracy(MAX(first,last),opacity.doubleValue*255,2);
    XCTAssertEqualWithAccuracy(middle,opacity.doubleValue*255*(0.5/0.65),3);
    CGContextRelease(context); CGColorSpaceRelease(space);
  }
}
- (void)testPreviewChildrenShareLiftAndReturnToRest {
  UIView *parent = [[UIView alloc] initWithFrame:CGRectMake(0,0,400,240)];
  TVPosterView *poster = [[TVPosterView alloc] initWithFrame:parent.bounds];
  [parent addSubview:poster];
  UIView *video = [[UIView alloc] initWithFrame:poster.bounds];
  [poster insertReactSubview:video atIndex:0]; [poster didUpdateReactSubviews]; [poster layoutSubviews];
  XCTAssertEqual(video.superview,poster.previewSurface);
  XCTAssertFalse(poster.previewSurface.hidden);
  XCTAssertEqual(poster.previewSheen.bounds.size.width,400);
  poster.previewFocused = YES;
  poster.previewFocused = YES;
  XCTAssertTrue(poster.previewFocused);
  XCTAssertEqualWithAccuracy(poster.previewSurface.transform.a,1.1,0.001);
  XCTAssertEqual(poster.previewSurface.motionEffects.count,2);
  XCTAssertEqual(poster.previewSheen.alpha,1);
  poster.previewFocused = NO;
  XCTAssertFalse(poster.previewFocused);
  XCTAssertTrue(CGAffineTransformIsIdentity(poster.previewSurface.transform));
  XCTAssertEqual(poster.previewSurface.motionEffects.count,0);
  [poster removeReactSubview:video]; [poster didUpdateReactSubviews];
  XCTAssertTrue(poster.previewSurface.hidden);
}
- (void)testFocusIsVisibleBeforePosterArtworkLoads {
  TVPosterView *poster = [[TVPosterView alloc] initWithFrame:CGRectMake(0,0,300,170)];
  UIColor *idle = poster.backgroundColor;
  XCTAssertNil(poster.image);
  poster.previewFocused = YES;
  XCTAssertNotEqualObjects(poster.backgroundColor,idle);
  poster.previewFocused = NO;
  XCTAssertEqualObjects(poster.backgroundColor,idle);
}
- (void)testPosterReuseAndFailure {
  [NSURLProtocol registerClass:TVFixtureProtocol.class];
  TVPosterView *poster = [[TVPosterView alloc] initWithFrame:CGRectMake(0,0,300,180)];
  [poster updateMotion];
  XCTAssertTrue(poster.adjustsImageWhenAncestorFocused);
  poster.uri = @"file:///not-remote"; XCTAssertNil(poster.task);
  poster.uri = @"https://poster.example.test/first";
  NSURLSessionDataTask *first = poster.task;
  poster.uri = @"https://poster.example.test/first"; XCTAssertEqual(poster.task,first);
  poster.uri = @"https://poster.example.test/second";
  XCTestExpectation *loaded = [self expectationWithDescription:@"poster loaded"];
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(0.3*NSEC_PER_SEC)),dispatch_get_main_queue(),^{ XCTAssertNotNil(poster.image); [loaded fulfill]; });
  [self waitForExpectations:@[loaded] timeout:3];
  poster.uri = @"https://poster.example.test/error";
  XCTestExpectation *failed = [self expectationWithDescription:@"poster failure"];
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(0.3*NSEC_PER_SEC)),dispatch_get_main_queue(),^{ XCTAssertNil(poster.image); [failed fulfill]; });
  [self waitForExpectations:@[failed] timeout:3];
  poster.uri = nil; poster = nil;
  [NSURLProtocol unregisterClass:TVFixtureProtocol.class];
}
- (void)testMountedNativeSearchLifecycle {
  UIWindowScene *scene = (UIWindowScene *)UIApplication.sharedApplication.connectedScenes.anyObject;
  UIWindow *window = scene.windows.firstObject;
  UIViewController *parent = window.rootViewController;
  XCTAssertNotNil(parent);
  TVSearchView *view = [[TVSearchView alloc] initWithFrame:parent.view.bounds];
  __block NSInteger dismissed = 0; view.onDismiss = ^(NSDictionary *event) { dismissed++; };
  [parent.view addSubview:view];
  XCTestExpectation *presented = [self expectationWithDescription:@"native search presented"];
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(0.8*NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
    XCTAssertNotNil(view.container.presentingViewController);
    XCTAssertTrue(view.search.active);
    [view didMoveToWindow];
    [view.container pressesEnded:[NSSet setWithObject:[TVMenuPress new]] withEvent:nil];
    XCTAssertEqual(dismissed,1);
    [view removeFromSuperview];
    [presented fulfill];
  });
  [self waitForExpectations:@[presented] timeout:5];
}
- (void)testSearchModelsSelectionAndDismissal {
  TVSearchView *view = [[TVSearchView alloc] initWithFrame:CGRectMake(0,0,1920,1080)];
  __block NSString *query = nil; __block NSString *selection = nil; __block NSInteger dismissals = 0;
  view.onQuery = ^(NSDictionary *event) { query = event[@"query"]; };
  view.onSelect = ^(NSDictionary *event) { selection = event[@"id"]; };
  view.onDismiss = ^(NSDictionary *event) { dismissals++; };
  XCTAssertEqual(view.search.delegate,view);
  view.search.searchBar.text = @"Demo"; [view updateSearchResultsForSearchController:view.search]; XCTAssertEqualObjects(query,@"Demo");
  view.search.searchBar.text = nil; [view updateSearchResultsForSearchController:view.search]; XCTAssertEqualObjects(query,@"");
  view.status = @"Searching…";
  view.items = @[@{@"id":@"team:demo",@"title":@"Demo Hawks",@"detail":@"Autumn · Demo League",@"image":NSNull.null},@{@"id":@"player:demo",@"title":@"Babe R",@"detail":@"Demo Hawks",@"image":@""}];
  TVSearchResults *results = view.results; [results loadViewIfNeeded];
  results.collectionView.frame = CGRectMake(0,0,1920,600); [results.collectionView layoutIfNeeded];
  XCTAssertEqual([results collectionView:results.collectionView numberOfItemsInSection:0],2);
  NSIndexPath *index = [NSIndexPath indexPathForItem:0 inSection:0];
  CGSize size = [results collectionView:results.collectionView layout:results.collectionViewLayout sizeForItemAtIndexPath:index]; XCTAssertEqualWithAccuracy(size.width,(1920-188)/3.0,0.1);
  TVSearchCell *cell = (TVSearchCell *)[results collectionView:results.collectionView cellForItemAtIndexPath:index];
  cell.frame = CGRectMake(0,0,size.width,size.height); [cell layoutSubviews];
  XCTAssertEqualObjects(cell.titleLabel.text,@"Demo Hawks"); XCTAssertTrue([cell.accessibilityLabel containsString:@"Autumn"]);
  [cell configure:view.items[1]]; XCTAssertEqualObjects(cell.icon.uri,@"");
  [cell applyFocus:YES]; XCTAssertEqual(cell.contentView.layer.borderWidth,3);
  [cell applyFocus:NO]; XCTAssertEqual(cell.contentView.layer.borderWidth,0);
  [results collectionView:results.collectionView didSelectItemAtIndexPath:index]; XCTAssertEqualObjects(selection,@"team:demo");
  [results collectionView:results.collectionView didSelectItemAtIndexPath:[NSIndexPath indexPathForItem:9 inSection:0]];
  view.items = @[]; view.status = @"No accessible teams or players found."; XCTAssertEqualObjects(results.message.text,view.status);
  view.items = @[@{@"id":@"retry",@"title":@"Retry search",@"detail":@"",@"image":NSNull.null}];
  [results collectionView:results.collectionView didSelectItemAtIndexPath:index]; XCTAssertEqualObjects(selection,@"retry");
  [view closeSearch]; view.container.closeSearch(); [view presentationControllerDidDismiss:nil]; XCTAssertEqual(dismissals,1);
  [view didMoveToWindow];
  view.onQuery = nil; [view updateSearchResultsForSearchController:view.search];
  view.onSelect = nil; view.results.selection(@"stale"); view.onDismiss = nil; [view closeSearch];
  [view.container pressesEnded:[NSSet set] withEvent:nil];
  XCTAssertNotNil([[NSClassFromString(@"TVSearchManager") new] view]); XCTAssertNotNil([[NSClassFromString(@"TVPosterManager") new] view]);
}
@end

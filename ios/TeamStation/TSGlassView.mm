#import <React/RCTViewManager.h>
#import <UIKit/UIKit.h>

/**
 * A pane of glass, drawn by the system.
 *
 * The web app blurs what is behind its header and its tab capsule with a CSS
 * `backdrop-filter`. iOS 26 has a far better answer — `UIGlassEffect`, the
 * material the system's own bars are made of, which refracts and specularly
 * highlights what passes under it rather than merely blurring it — and iOS 25
 * and earlier have `systemThinMaterial`, which is what the CSS was imitating
 * in the first place.
 *
 * It draws **only** the background. React Native's children are not put inside
 * it: the JavaScript side lays this out behind them with
 * `StyleSheet.absoluteFill`, so this view never has to take part in React's
 * child ordering, and there is no way for a subview to end up underneath the
 * material by accident.
 *
 * A legacy view manager rather than a codegen Fabric component. React Native
 * 0.87 still ships `RCTLegacyViewManagerInteropComponentView`, which mounts
 * one under Fabric and finds it by name — `TSGlassViewManager` minus the
 * `Manager` — so this is forty lines and a build phase instead of a spec file,
 * a generated interface and a second place to keep in step.
 */
@interface TSGlassView : UIView
@property (nonatomic, assign) BOOL glassInteractive;
@property (nonatomic, assign) BOOL glassClear;
@property (nonatomic, assign) CGFloat glassRadius;
@property (nonatomic, assign) BOOL glassDark;
@property (nonatomic, assign) BOOL glassBackdropBlur;
@property (nonatomic, assign) BOOL glassSubtleBlur;
@property (nonatomic, copy) NSString *glassTint;
@end

/** `#RRGGBB` or `#RRGGBBAA`, or nil for anything else. */
static UIColor *TSColorFromHex(NSString *hex)
{
  if (![hex hasPrefix:@"#"] || (hex.length != 7 && hex.length != 9)) return nil;
  unsigned int value = 0;
  if (![[NSScanner scannerWithString:[hex substringFromIndex:1]] scanHexInt:&value]) return nil;
  CGFloat alpha = 1;
  if (hex.length == 9) {
    alpha = (value & 0xFF) / 255.0;
    value >>= 8;
  }
  return [UIColor colorWithRed:((value >> 16) & 0xFF) / 255.0
                         green:((value >> 8) & 0xFF) / 255.0
                          blue:(value & 0xFF) / 255.0
                         alpha:alpha];
}

@implementation TSGlassView {
  UIVisualEffectView *_effectView;
  UIViewPropertyAnimator *_blurAnimator;
  NSTimer *_probe;
  NSString *_born;
}

- (instancetype)initWithFrame:(CGRect)frame
{
  if (self = [super initWithFrame:frame]) {
    _effectView = [[UIVisualEffectView alloc] initWithEffect:nil];
    _effectView.clipsToBounds = YES;
    self.clipsToBounds = YES;
    self.userInteractionEnabled = NO;
    [self addSubview:_effectView];
    [[NSNotificationCenter defaultCenter] addObserver:self
        selector:@selector(restoreSubtleBlur:)
        name:UIApplicationWillEnterForegroundNotification object:nil];
  }
  return self;
}

- (void)layoutSubviews
{
  BOOL wasEmpty = CGRectIsEmpty(_effectView.frame);
  [super layoutSubviews];
  _effectView.frame = self.bounds;
  [self applyShape];
  // iOS 26's glass, set on a view with no size, never draws once the view has
  // one. A pane that starts empty — a tab pill before its tabs are measured —
  // gets its effect again the first time it is given a size.
  if (wasEmpty && !CGRectIsEmpty(self.bounds)) [self applyEffect];
}

/**
 * A capsule, when a capsule is what was asked for.
 *
 * Two things were wrong here and they looked like one. The radius came
 * straight from JavaScript — 40 points for the tab capsule — and was applied
 * without reference to the view's own height; and the curve was
 * `kCACornerCurveContinuous`, Apple's squircle, which is right for a rounded
 * *rectangle* and wrong for a capsule. A continuous curve at a radius larger
 * than half the height does not clamp to a semicircle, it draws a corner that
 * runs out of room, and the ends come to a slight point.
 *
 * Worse, it made the glass a different shape from the rounded border the
 * JavaScript side was drawing on the same view, so the two did not coincide
 * and the pill appeared to have a second, slightly larger pill behind it.
 *
 * So: clamp to half the shorter side, and where that clamp bites — which is
 * exactly when the shape is a capsule — use a circular curve, which is what
 * makes a true semicircular end. A smaller radius is still a rounded
 * rectangle and still gets the squircle.
 */
- (void)applyShape
{
  CGFloat half = MIN(CGRectGetWidth(self.bounds), CGRectGetHeight(self.bounds)) / 2.0;
  CGFloat radius = MIN(_glassRadius, half);
  CALayerCornerCurve curve =
      (radius >= half - 0.5) ? kCACornerCurveCircular : kCACornerCurveContinuous;

  self.layer.cornerRadius = radius;
  self.layer.cornerCurve = curve;
  _effectView.layer.cornerRadius = radius;
  _effectView.layer.cornerCurve = curve;
}

/** Scratch only: every opacity above this view that is not 1, by its distance. */
- (NSString *)probeChain
{
  NSMutableString *out = [NSMutableString new];
  int depth = 0;
  for (UIView *v = self; v != nil; v = v.superview, depth++) {
    CALayer *drawn = v.layer.presentationLayer;
    CGFloat now = drawn == nil ? -1 : drawn.opacity;
    if (v.layer.opacity != 1 || now != 1 || v.hidden)
      [out appendFormat:@"%d:%.3f/%.3f%@;", depth, v.layer.opacity, now, v.hidden ? @"H" : @""];
  }
  return out.length == 0 ? @"all1" : out;
}

- (void)probeNow
{
  self.accessibilityIdentifier = [NSString stringWithFormat:@"probe %@ size=%.1fx%.1f pane=%.1fx%.1f effect=%@ parts=%lu above=%@ born=%@",
      _glassTint ?: @"plain", self.bounds.size.width, self.bounds.size.height,
      _effectView.bounds.size.width, _effectView.bounds.size.height,
      _effectView.effect == nil ? @"none" : NSStringFromClass(_effectView.effect.class),
      (unsigned long)_effectView.subviews.count, [self probeChain], _born];
}

- (void)didMoveToWindow
{
  [super didMoveToWindow];
  if (self.window != nil && _probe == nil) {
    _born = [self probeChain];
    __weak TSGlassView *weak = self;
    _probe = [NSTimer scheduledTimerWithTimeInterval:0.5 repeats:YES block:^(NSTimer *timer) {
      if (weak == nil) [timer invalidate];
      else [weak probeNow];
    }];
  }
  [self applyEffect];
}

/**
 * No tint, unless one is asked for.
 *
 * The web app tints its glass because a CSS `backdrop-filter` is a plain blur
 * and needs help to stay legible; `UIGlassEffect` already adapts to what is
 * behind it, which is the whole point of it, and a tint on top of that is a
 * pane of coloured plastic. Where the reader has asked for less transparency
 * the JavaScript side draws a plain filled `View` and never mounts this at
 * all, so a colour never has to cross the bridge — which is just as well,
 * since a colour crossing the legacy interop arrives as a number whose alpha
 * channel is anybody's guess.
 *
 * The one exception is `glassTint`, for a control that carries the app's
 * colour — the selected tab's pill, in TeamStation green. It crosses as a hex
 * string (`#RRGGBB` or `#RRGGBBAA`), never as a processed colour, and iOS
 * 26's glass takes it as its own `tintColor`, so it is still glass.
 */
- (void)applyEffect
{
  [self applyShape];
  [_blurAnimator stopAnimation:YES];
  _blurAnimator = nil;
  _effectView.backgroundColor = UIColor.clearColor;
  if (_glassSubtleBlur) {
    _effectView.effect = nil;
    UIVisualEffectView *effectView = _effectView;
    _blurAnimator = [[UIViewPropertyAnimator alloc] initWithDuration:1
        curve:UIViewAnimationCurveLinear animations:^{
          effectView.effect = [UIBlurEffect effectWithStyle:UIBlurEffectStyleRegular];
        }];
    _blurAnimator.fractionComplete = 0.18;
    return;
  }


  if (_glassBackdropBlur) {
    _effectView.effect = [UIBlurEffect effectWithStyle:UIBlurEffectStyleSystemMaterial];
    return;
  }
  if (@available(iOS 26.0, *)) {
    // `clear` is the more transparent of the two styles and refracts far more
    // obviously — which is the point of asking for glass at all. `regular` is
    // the safer one where text sits directly on the material.
    UIGlassEffect *glass = [UIGlassEffect
        effectWithStyle:(_glassClear ? UIGlassEffectStyleClear
                                     : UIGlassEffectStyleRegular)];
    glass.interactive = _glassInteractive;
    UIColor *tint = TSColorFromHex(_glassTint);
    if (tint != nil) glass.tintColor = tint;
    _effectView.effect = glass;
    return;
  }
  // What the CSS was imitating.
  _effectView.effect = [UIBlurEffect effectWithStyle:UIBlurEffectStyleSystemThinMaterial];
  // Before iOS 26 a tint is a translucent wash over the blur.
  UIColor *tint = TSColorFromHex(_glassTint);
  if (tint != nil) {
    _effectView.backgroundColor = [tint colorWithAlphaComponent:0.7];
  }
}

- (void)setGlassTint:(NSString *)value
{
  if ([value isEqualToString:_glassTint]) return;
  _glassTint = [value copy];
  // On screen, a change of tint is animated: the tab pill clears as it
  // lifts and colours again as it settles.
  if (self.window == nil) {
    [self applyEffect];
    return;
  }
  // Eased out, as every animation in the app: it slows only as it arrives.
  [UIView animateWithDuration:0.25
                        delay:0
                      options:UIViewAnimationOptionCurveEaseOut |
                              UIViewAnimationOptionBeginFromCurrentState
                   animations:^{
                     [self applyEffect];
                   }
                   completion:nil];
}

- (void)setGlassInteractive:(BOOL)value
{
  _glassInteractive = value;
  [self applyEffect];
}

- (void)setGlassClear:(BOOL)value
{
  _glassClear = value;
  [self applyEffect];
}

- (void)setGlassRadius:(CGFloat)value
{
  _glassRadius = value;
  [self applyShape];
}

- (void)setGlassSubtleBlur:(BOOL)value
{
  _glassSubtleBlur = value;
  [self applyEffect];
}

- (void)restoreSubtleBlur:(NSNotification *)notification
{
  if (_glassSubtleBlur) [self applyEffect];
}

- (void)dealloc
{
  [[NSNotificationCenter defaultCenter] removeObserver:self];
  [_blurAnimator stopAnimation:YES];
}

- (void)setGlassBackdropBlur:(BOOL)value
{
  _glassBackdropBlur = value;
  [self applyEffect];
}

/**
 * The app's appearance, not the phone's.
 *
 * The app draws one theme whatever the phone is set to, but the glass follows
 * the phone: with the phone in Dark Mode, `UIGlassEffect` goes dark under the
 * light theme's dark text, and the scoring menu button's ☰ all but vanishes
 * into it. So the glass is told which theme it sits in.
 */
- (void)setGlassDark:(BOOL)value
{
  _glassDark = value;
  self.overrideUserInterfaceStyle =
      value ? UIUserInterfaceStyleDark : UIUserInterfaceStyleLight;
}

@end

@interface TSGlassViewManager : RCTViewManager
@end

@implementation TSGlassViewManager

RCT_EXPORT_MODULE(TSGlassView)

- (UIView *)view
{
  return [TSGlassView new];
}

RCT_EXPORT_VIEW_PROPERTY(glassInteractive, BOOL)
RCT_EXPORT_VIEW_PROPERTY(glassClear, BOOL)
RCT_EXPORT_VIEW_PROPERTY(glassRadius, CGFloat)
RCT_EXPORT_VIEW_PROPERTY(glassDark, BOOL)
RCT_EXPORT_VIEW_PROPERTY(glassBackdropBlur, BOOL)
RCT_EXPORT_VIEW_PROPERTY(glassSubtleBlur, BOOL)
RCT_EXPORT_VIEW_PROPERTY(glassTint, NSString)

@end

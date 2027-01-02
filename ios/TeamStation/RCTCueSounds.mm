#import <AVFoundation/AVFoundation.h>
#import <TeamStationWalkUpMusicSpec/TeamStationWalkUpMusicSpec.h>

/**
 * The `CueSounds` TurboModule on iOS: the field's swish, pop and bat, played
 * from buffers JavaScript hands over once. One `AVAudioEngine` with four
 * players, so cues can overlap. Every method is one platform call; which
 * voice, when to load, the session to ask for and when to restart the engine
 * or make a new one are decided in `cueSoundsController.ts`. An exception is
 * caught rather than let through, so sound can never take the app down.
 */
@interface RCTCueSounds : NativeCueSoundsSpecBase <NativeCueSoundsSpec>
@end

static const NSUInteger kVoices = 4;
static const double kSampleRate = 44100;

@implementation RCTCueSounds {
  AVAudioEngine *_engine;
  NSArray<AVAudioPlayerNode *> *_players;
  AVAudioFormat *_format;
  NSMutableDictionary<NSString *, AVAudioPCMBuffer *> *_buffers;
  dispatch_queue_t _queue;
  // Why the engine is useless: its own configuration changed (or there is
  // none yet), or iOS restarted its sound service. JavaScript's thread and the
  // notifications use these, `_engine` and `_players` beside `_queue`, so all
  // are read and swapped under `@synchronized(self)`. Nothing slow happens
  // under it: no engine is made, started or freed there.
  BOOL _engineChanged;
  BOOL _servicesReset;
  // The session was not set since iOS restarted its sound service, whatever
  // category it reads. Under the same lock.
  BOOL _sessionReset;
  // An engine is being made or started. Asking it whether it runs would wait
  // for that, so `isRunning` answers yes from this, under the same lock.
  BOOL _busy;
}

RCT_EXPORT_MODULE(CueSounds)

+ (BOOL)requiresMainQueueSetup
{
  return NO;
}

- (instancetype)init
{
  if ((self = [super init])) {
    _queue = dispatch_queue_create("app.teamstation.cue-sounds", DISPATCH_QUEUE_SERIAL);
    _format = [[AVAudioFormat alloc] initStandardFormatWithSampleRate:kSampleRate channels:1];
    _buffers = [NSMutableDictionary new];
    _engineChanged = YES;
    [self rebuild];
    NSNotificationCenter *center = NSNotificationCenter.defaultCenter;
    [center addObserver:self
               selector:@selector(mediaServicesWereReset:)
                   name:AVAudioSessionMediaServicesWereResetNotification
                 object:nil];
    [center addObserver:self
               selector:@selector(engineConfigurationChanged:)
                   name:AVAudioEngineConfigurationChangeNotification
                 object:nil];
  }
  return self;
}

- (void)dealloc
{
  [NSNotificationCenter.defaultCenter removeObserver:self];
}

// Both handlers only set flags: freeing the engine inside the
// configuration handler can deadlock.
- (void)mediaServicesWereReset:(NSNotification *)notification
{
  @synchronized(self) {
    _servicesReset = YES;
    _sessionReset = YES;
  }
}

- (void)engineConfigurationChanged:(NSNotification *)notification
{
  @synchronized(self) {
    // Another engine in the app, such as dictation's, says nothing of this one.
    if (notification.object == _engine) _engineChanged = YES;
  }
}

- (void)makeEngine
{
  AVAudioEngine *engine = [AVAudioEngine new];
  NSMutableArray<AVAudioPlayerNode *> *players = [NSMutableArray new];
  for (NSUInteger i = 0; i < kVoices; i++) {
    AVAudioPlayerNode *player = [AVAudioPlayerNode new];
    [engine attachNode:player];
    [engine connect:player to:engine.mainMixerNode format:_format];
    [players addObject:player];
  }
  // Held to the end of the method, so the old engine is freed after the lock:
  // that can wait for a notification's handler, which needs the lock.
  NS_VALID_UNTIL_END_OF_SCOPE AVAudioEngine *oldEngine = nil;
  NS_VALID_UNTIL_END_OF_SCOPE NSArray<AVAudioPlayerNode *> *oldPlayers = nil;
  @synchronized(self) {
    oldEngine = _engine;
    oldPlayers = _players;
    _engine = engine;
    _players = players;
    // A change that came while this one was made was the old engine's. A reset
    // of the services makes this one useless too, so its flag stays.
    _engineChanged = NO;
  }
}

- (AVAudioEngine *)currentEngine
{
  @synchronized(self) {
    return _engine;
  }
}

- (NSArray<AVAudioPlayerNode *> *)currentPlayers
{
  @synchronized(self) {
    return _players;
  }
}

- (NSNumber *)needsRebuild
{
  @synchronized(self) {
    return @(_engineChanged || _servicesReset);
  }
}

- (void)rebuild
{
  @synchronized(self) {
    // A tap and its cue can both ask before the first is done: the second
    // would cut off what is playing.
    if (!_engineChanged && !_servicesReset) return;
    // Cleared first, so a reset that arrives meanwhile is not lost.
    _engineChanged = NO;
    _servicesReset = NO;
    _busy = YES;
  }
  @try {
    [self makeEngine];
  } @catch (NSException *exception) {
    @synchronized(self) {
      _engineChanged = YES;
    }
    NSLog(@"CueSounds rebuild: %@", exception.reason);
  }
  [self setBusy:NO];
}

- (void)setBusy:(BOOL)busy
{
  @synchronized(self) {
    _busy = busy;
  }
}

// Its own queue: taking the session or starting the engine can block, and no
// tap or other module waits for it. Serial, so the calls keep their order.
- (dispatch_queue_t)methodQueue
{
  return _queue;
}

- (void)load:(NSString *)kind
      samples:(NSArray *)samples
   sampleRate:(double)sampleRate
      resolve:(RCTPromiseResolveBlock)resolve
       reject:(RCTPromiseRejectBlock)reject
{
  (void)sampleRate;
  BOOL loaded = NO;
  @try {
    AVAudioPCMBuffer *buffer =
        [[AVAudioPCMBuffer alloc] initWithPCMFormat:_format frameCapacity:(AVAudioFrameCount)samples.count];
    // With no buffer there is no data to write to.
    if (buffer != nil) {
      buffer.frameLength = (AVAudioFrameCount)samples.count;
      float *data = buffer.floatChannelData[0];
      for (NSUInteger i = 0; i < samples.count; i++) {
        data[i] = [samples[i] floatValue] / 32767.0f;
      }
    }
    @synchronized(self) {
      _buffers[kind] = buffer;
    }
    loaded = buffer != nil;
  } @catch (NSException *exception) {
    NSLog(@"CueSounds load %@: %@", kind, exception.reason);
  }
  resolve(@(loaded));
}

- (void)play:(NSString *)kind voice:(double)voice
{
  @try {
    AVAudioPCMBuffer *buffer = nil;
    @synchronized(self) {
      buffer = _buffers[kind];
    }
    AVAudioPlayerNode *player = [self currentPlayers][(NSUInteger)voice % kVoices];
    [player scheduleBuffer:buffer atTime:nil options:AVAudioPlayerNodeBufferInterrupts completionHandler:nil];
    [player play];
  } @catch (NSException *exception) {
    NSLog(@"CueSounds play %@: %@", kind, exception.reason);
  }
}

- (void)stop
{
  @try {
    for (AVAudioPlayerNode *player in [self currentPlayers]) {
      [player stop];
    }
  } @catch (NSException *exception) {
    NSLog(@"CueSounds stop: %@", exception.reason);
  }
}

- (NSNumber *)isRunning
{
  AVAudioEngine *engine = nil;
  @synchronized(self) {
    if (_busy) return @YES;
    engine = _engine;
  }
  return @(engine.running);
}

- (void)start
{
  [self setBusy:YES];
  @try {
    NSError *error = nil;
    [[self currentEngine] startAndReturnError:&error];
    if (error != nil) {
      NSLog(@"CueSounds start: %@", error.localizedDescription);
    }
  } @catch (NSException *exception) {
    NSLog(@"CueSounds start: %@", exception.reason);
  }
  [self setBusy:NO];
}

- (NSString *)sessionCategory
{
  return AVAudioSession.sharedInstance.category;
}

- (void)useAmbientSession
{
  AVAudioSession *session = AVAudioSession.sharedInstance;
  // Each is read once, the category last: one that reads ambient was not yet
  // dictation's, and neither were the options read before it.
  AVAudioSessionCategoryOptions options = session.categoryOptions;
  NSString *category = session.category;
  // Dictation may have opened the microphone since JavaScript read the category.
  if ([category isEqualToString:AVAudioSessionCategoryPlayAndRecord]) return;
  BOOL reset = NO;
  @synchronized(self) {
    reset = _sessionReset;
    _sessionReset = NO;
  }
  NSError *error = nil;
  // Set only when it differs or the services were reset: dictation can set its
  // own category meanwhile, and a tap that only needs the session on must not
  // take it back.
  if (reset || ![category isEqualToString:AVAudioSessionCategoryAmbient] ||
      !(options & AVAudioSessionCategoryOptionMixWithOthers)) {
    BOOL set = [session setCategory:AVAudioSessionCategoryAmbient
                        withOptions:AVAudioSessionCategoryOptionMixWithOthers
                              error:&error];
    @synchronized(self) {
      // One that failed is still to be done.
      _sessionReset = _sessionReset || (reset && !set);
    }
  }
  [session setActive:YES error:&error];
  if (error != nil) {
    NSLog(@"CueSounds session: %@", error.localizedDescription);
  }
}

- (std::shared_ptr<facebook::react::TurboModule>)getTurboModule:
    (const facebook::react::ObjCTurboModule::InitParams &)params
{
  return std::make_shared<facebook::react::NativeCueSoundsSpecJSI>(params);
}
@end

#import <AVFoundation/AVFoundation.h>
#import <React/RCTBridgeModule.h>
#import <TeamStationWalkUpMusicSpec/TeamStationWalkUpMusicSpec.h>
#import <XCTest/XCTest.h>
#import <objc/runtime.h>

// The module's own step that swaps the engines, for what comes during it.
@interface NSObject (CueSoundsEngine)
- (void)makeEngine;
@end

@interface CueSoundsTests : XCTestCase
@end

@implementation CueSoundsTests {
  NSObject<NativeCueSoundsSpec> *_sounds;
}

- (void)setUp
{
  // The class has no header: it is found by name, as React Native finds it.
  _sounds = [NSClassFromString(@"RCTCueSounds") new];
  XCTAssertNotNil(_sounds);
}

- (void)tearDown
{
  [AVAudioSession.sharedInstance setCategory:AVAudioSessionCategorySoloAmbient error:nil];
}

- (AVAudioEngine *)engine
{
  return [_sounds valueForKey:@"_engine"];
}

- (void)postChangeOf:(AVAudioEngine *)engine
{
  [NSNotificationCenter.defaultCenter postNotificationName:AVAudioEngineConfigurationChangeNotification object:engine];
}

- (void)postServicesReset
{
  [NSNotificationCenter.defaultCenter postNotificationName:AVAudioSessionMediaServicesWereResetNotification
                                                    object:AVAudioSession.sharedInstance];
}

- (void)testEveryCallRunsOnTheModulesOwnQueue
{
  dispatch_queue_t queue = ((id<RCTBridgeModule>)_sounds).methodQueue;
  XCTAssertNotNil(queue);
  XCTAssertEqual(queue, ((id<RCTBridgeModule>)_sounds).methodQueue);
  XCTAssertNotEqual(queue, dispatch_get_main_queue());
}

- (void)testTheSessionIsTakenUnlessDictationHoldsIt
{
  AVAudioSession *session = AVAudioSession.sharedInstance;
  NSError *error = nil;
  XCTAssertTrue([session setCategory:AVAudioSessionCategoryPlayAndRecord error:&error], @"%@", error);
  [_sounds useAmbientSession];
  XCTAssertEqualObjects([_sounds sessionCategory], AVAudioSessionCategoryPlayAndRecord);

  XCTAssertTrue([session setCategory:AVAudioSessionCategoryPlayback error:&error], @"%@", error);
  [_sounds useAmbientSession];
  XCTAssertEqualObjects([_sounds sessionCategory], AVAudioSessionCategoryAmbient);
  XCTAssertTrue(session.categoryOptions & AVAudioSessionCategoryOptionMixWithOthers);
}

- (void)testASessionAlreadyAmbientAndMixingIsNotSetAgain
{
  AVAudioSession *session = AVAudioSession.sharedInstance;
  NSError *error = nil;
  // Setting it again would drop the ducking option.
  XCTAssertTrue([session setCategory:AVAudioSessionCategoryAmbient
                         withOptions:AVAudioSessionCategoryOptionMixWithOthers |
                                     AVAudioSessionCategoryOptionDuckOthers
                               error:&error],
                @"%@", error);
  [_sounds useAmbientSession];
  XCTAssertTrue(session.categoryOptions & AVAudioSessionCategoryOptionDuckOthers);

  XCTAssertTrue([session setCategory:AVAudioSessionCategoryAmbient error:&error], @"%@", error);
  [_sounds useAmbientSession];
  XCTAssertTrue(session.categoryOptions & AVAudioSessionCategoryOptionMixWithOthers);
}

- (void)testDictationThatStartsDuringATapKeepsTheSession
{
  AVAudioSession *session = AVAudioSession.sharedInstance;
  NSError *error = nil;
  XCTAssertTrue([session setCategory:AVAudioSessionCategoryAmbient
                         withOptions:AVAudioSessionCategoryOptionMixWithOthers
                               error:&error],
                @"%@", error);
  // The first answer is ambient, and dictation takes the session right after.
  Method read = class_getInstanceMethod(object_getClass(session), @selector(category));
  NSString *(*original)(id, SEL) = (NSString * (*)(id, SEL)) method_getImplementation(read);
  __block BOOL taken = NO;
  IMP taking = imp_implementationWithBlock(^NSString *(AVAudioSession *asked) {
    NSString *answer = original(asked, @selector(category));
    if (!taken) {
      taken = YES;
      [asked setCategory:AVAudioSessionCategoryPlayAndRecord error:nil];
    }
    return answer;
  });
  method_setImplementation(read, taking);
  [_sounds useAmbientSession];
  method_setImplementation(read, (IMP)original);
  imp_removeBlock(taking);
  XCTAssertTrue(taken);
  XCTAssertEqualObjects(session.category, AVAudioSessionCategoryPlayAndRecord);
}

- (void)testASessionIsSetAgainOnceAfterAMediaServicesReset
{
  AVAudioSession *session = AVAudioSession.sharedInstance;
  AVAudioSessionCategoryOptions ducking =
      AVAudioSessionCategoryOptionMixWithOthers | AVAudioSessionCategoryOptionDuckOthers;
  NSError *error = nil;
  // It reads ambient and mixing, and is set all the same: the ducking goes.
  XCTAssertTrue([session setCategory:AVAudioSessionCategoryAmbient withOptions:ducking error:&error], @"%@", error);
  [self postServicesReset];
  [_sounds useAmbientSession];
  XCTAssertFalse(session.categoryOptions & AVAudioSessionCategoryOptionDuckOthers);
  XCTAssertTrue(session.categoryOptions & AVAudioSessionCategoryOptionMixWithOthers);

  XCTAssertTrue([session setCategory:AVAudioSessionCategoryAmbient withOptions:ducking error:&error], @"%@", error);
  [_sounds useAmbientSession];
  XCTAssertTrue(session.categoryOptions & AVAudioSessionCategoryOptionDuckOthers);
}

- (void)testANewEngineOutlivesAChangeOfTheOldOneButNotAReset
{
  // What comes between the start of a rebuild and its swap of the engines,
  // which `makeEngine` ends with.
  [self postChangeOf:[self engine]];
  [_sounds makeEngine];
  XCTAssertEqualObjects([_sounds needsRebuild], @NO);

  [self postServicesReset];
  [_sounds makeEngine];
  XCTAssertEqualObjects([_sounds needsRebuild], @YES);
}

- (void)testAnEngineBeingMadeOrStartedIsNotAsked
{
  XCTAssertEqualObjects([_sounds isRunning], @NO);
  [_sounds setValue:@YES forKey:@"_busy"];
  XCTAssertEqualObjects([_sounds isRunning], @YES);
  // A start that is over leaves the engine to answer for itself.
  [_sounds start];
  XCTAssertEqualObjects([_sounds isRunning], @([self engine].running));
}

- (NSNumber *)answerOfLoading:(NSArray *)samples
{
  __block NSNumber *answer = nil;
  [_sounds load:@"pop"
      samples:samples
      sampleRate:44100
      resolve:^(id result) {
        answer = result;
      }
      reject:^(NSString *code, NSString *message, NSError *error) {
        XCTFail(@"A load answers, it does not reject: %@", message);
      }];
  return answer;
}

- (void)testALoadAnswersWhetherTheCueCanBePlayed
{
  // NSNull has no floatValue, which raises inside the load.
  XCTAssertEqualObjects([self answerOfLoading:(@[ @0, NSNull.null ])], @NO);
  XCTAssertEqualObjects([self answerOfLoading:(@[ @0, @16384, @-16384 ])], @YES);
  [_sounds start];
  XCTAssertNoThrow([_sounds play:@"pop" voice:1]);
}

- (void)testAMediaServicesResetAsksForANewEngine
{
  XCTAssertEqualObjects([_sounds needsRebuild], @NO);
  AVAudioEngine *first = [self engine];
  XCTAssertNotNil(first);
  [self postServicesReset];
  XCTAssertEqualObjects([_sounds needsRebuild], @YES);
  [_sounds rebuild];
  XCTAssertEqualObjects([_sounds needsRebuild], @NO);
  AVAudioEngine *second = [self engine];
  XCTAssertNotNil(second);
  XCTAssertNotEqual(first, second);
  // Asked again with nothing changed, it keeps the engine that may be playing.
  [_sounds rebuild];
  XCTAssertEqual([self engine], second);
  // The new engine does not run until it is started.
  XCTAssertEqualObjects([_sounds isRunning], @NO);
  XCTAssertNoThrow([_sounds start]);
  XCTAssertEqualObjects([_sounds isRunning], @(second.running));
  XCTAssertNoThrow([_sounds play:@"pop" voice:0]);
  XCTAssertNoThrow([_sounds stop]);
}

- (void)testAModuleNoLongerUsedIsFreed
{
  __weak NSObject *module = nil;
  @autoreleasepool {
    NSObject *made = [NSClassFromString(@"RCTCueSounds") new];
    module = made;
    XCTAssertNotNil(module);
  }
  XCTAssertNil(module);
  XCTAssertNoThrow([self postServicesReset]);
}

- (void)testOnlyTheModulesCurrentEngineAsksForANewOne
{
  AVAudioEngine *first = [self engine];
  [self postChangeOf:[AVAudioEngine new]];
  XCTAssertEqualObjects([_sounds needsRebuild], @NO);
  [self postChangeOf:first];
  XCTAssertEqualObjects([_sounds needsRebuild], @YES);
  [_sounds rebuild];
  [self postChangeOf:first];
  XCTAssertEqualObjects([_sounds needsRebuild], @NO);
  [self postChangeOf:[self engine]];
  XCTAssertEqualObjects([_sounds needsRebuild], @YES);
}

@end

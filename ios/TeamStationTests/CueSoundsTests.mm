#import <AVFoundation/AVFoundation.h>
#import <React/RCTBridgeModule.h>
#import <TeamStationWalkUpMusicSpec/TeamStationWalkUpMusicSpec.h>
#import <XCTest/XCTest.h>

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

@end

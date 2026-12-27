#import <TeamStationWalkUpMusicSpec/TeamStationWalkUpMusicSpec.h>

#import "ChatVideoPosterFrame.h"

/// `NativeChatVideoPoster`: hands a video's frame over from
/// `ChatVideoPosterFrame`, which does the work.
@interface ChatVideoPosterProvider : NativeChatVideoPosterSpecBase <NativeChatVideoPosterSpec>
@end

@implementation ChatVideoPosterProvider
RCT_EXPORT_MODULE(NativeChatVideoPoster)

RCT_EXPORT_METHOD(make:(NSString *)uri
               resolve:(RCTPromiseResolveBlock)resolve
                reject:(RCTPromiseRejectBlock)reject)
{
  dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
    NSURL *caches = [NSFileManager.defaultManager URLsForDirectory:NSCachesDirectory
                                                         inDomains:NSUserDomainMask].firstObject;
    NSURL *video = [NSURL URLWithString:uri];
    NSError *error = nil;
    ChatVideoPosterFrame *frame =
        video == nil ? nil : [ChatVideoPosterFrame writeFrameOf:video toFolder:caches error:&error];
    if (frame == nil) {
      reject(@"chat_video_poster", error.localizedDescription ?: @"The video gave no frame", error);
      return;
    }
    resolve(@{
      @"uri" : frame.file.absoluteString,
      @"width" : @(frame.width),
      @"height" : @(frame.height)
    });
  });
}

- (std::shared_ptr<facebook::react::TurboModule>)getTurboModule:
    (const facebook::react::ObjCTurboModule::InitParams &)params
{
  return std::make_shared<facebook::react::NativeChatVideoPosterSpecJSI>(params);
}

@end

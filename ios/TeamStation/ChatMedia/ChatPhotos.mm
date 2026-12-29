#import <TeamStationWalkUpMusicSpec/TeamStationWalkUpMusicSpec.h>

#import "../ShareSheet.h"

/// `NativeChatPhotos`: hands a chat's photo or video to the share sheet. Copy,
/// Save Image and Save Video in it are the system's own.
@interface ChatPhotosProvider : NativeChatPhotosSpecBase <NativeChatPhotosSpec>
@end

@implementation ChatPhotosProvider {
  // Both on the main thread alone.
  BOOL _open;
  NSMutableArray<RCTPromiseResolveBlock> *_waiting;
}
RCT_EXPORT_MODULE(TSChatPhotos)

RCT_EXPORT_METHOD(share:(NSString *)path
            contentType:(NSString *)contentType
                      x:(double)x
                      y:(double)y
                  width:(double)width
                 height:(double)height
                resolve:(RCTPromiseResolveBlock)resolve
                 reject:(RCTPromiseRejectBlock)reject)
{
  dispatch_async(dispatch_get_main_queue(), ^{
    self->_open = YES;
    TSPresentShareSheet(
        [NSURL fileURLWithPath:path], CGRectMake(x, y, width, height), ^(BOOL up) {
          if (up) {
            resolve(nil);
            return;
          }
          [self sheetHasGone];
          reject(@"chat_photos", @"Nothing to share from", nil);
        }, ^{
          [self sheetHasGone];
        });
  });
}

- (void)sheetHasGone
{
  _open = NO;
  NSArray<RCTPromiseResolveBlock> *waiting = _waiting;
  _waiting = nil;
  for (RCTPromiseResolveBlock tell in waiting) tell(nil);
}

RCT_EXPORT_METHOD(shareClosed:(RCTPromiseResolveBlock)resolve
                       reject:(RCTPromiseRejectBlock)reject)
{
  dispatch_async(dispatch_get_main_queue(), ^{
    if (!self->_open) {
      resolve(nil);
      return;
    }
    if (self->_waiting == nil) self->_waiting = [NSMutableArray new];
    [self->_waiting addObject:resolve];
  });
}

// Copy in the sheet is the system's here.
RCT_EXPORT_METHOD(allowCopy:(BOOL)allowed) {}

- (std::shared_ptr<facebook::react::TurboModule>)getTurboModule:
    (const facebook::react::ObjCTurboModule::InitParams &)params
{
  return std::make_shared<facebook::react::NativeChatPhotosSpecJSI>(params);
}

@end

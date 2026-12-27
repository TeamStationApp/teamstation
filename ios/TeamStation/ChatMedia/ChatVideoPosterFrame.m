#import "ChatVideoPosterFrame.h"

#import <AVFoundation/AVFoundation.h>
#import <ImageIO/ImageIO.h>

// As `isVideoPoster` (src/common/chatContent.ts) takes them.
static const NSUInteger kMostBytes = 96 * 1024;
static const NSInteger kMostSide = 480;
// The app waits three seconds; what comes later is of no use to it.
static const int64_t kWaitSeconds = 3;

/// The frame as a JPEG, no side longer than `side`.
static NSData *Encoded(CGImageRef frame, NSInteger side, double quality)
{
  NSMutableData *data = [NSMutableData data];
  CGImageDestinationRef destination = CGImageDestinationCreateWithData(
      (__bridge CFMutableDataRef)data, CFSTR("public.jpeg"), 1, NULL);
  CGImageDestinationAddImage(destination, frame, (__bridge CFDictionaryRef)@{
    (id)kCGImageDestinationLossyCompressionQuality : @(quality),
    (id)kCGImageDestinationImageMaxPixelSize : @(side)
  });
  BOOL written = CGImageDestinationFinalize(destination);
  CFRelease(destination);
  return written ? data : nil;
}

@implementation ChatVideoPosterFrame

- (instancetype)initWithFile:(NSURL *)file width:(NSInteger)width height:(NSInteger)height
{
  if ((self = [super init])) {
    _file = file;
    _width = width;
    _height = height;
  }
  return self;
}

+ (nullable instancetype)writeFrameOf:(NSURL *)video
                             toFolder:(NSURL *)folder
                                error:(NSError **)error
{
  AVURLAsset *asset = [AVURLAsset URLAssetWithURL:video options:nil];
  AVAssetImageGenerator *generator =
      [AVAssetImageGenerator assetImageGeneratorWithAsset:asset];
  generator.appliesPreferredTrackTransform = YES;
  generator.maximumSize = CGSizeMake(kMostSide, kMostSide);
  // Never merely the nearest key frame: a short video's only one is its first.
  generator.requestedTimeToleranceBefore = kCMTimeZero;
  generator.requestedTimeToleranceAfter = CMTimeMakeWithSeconds(0.5, 600);
  double seconds = CMTimeGetSeconds(asset.duration);
  double at = seconds > 0 ? MIN(1, seconds / 2) : 0;

  __block CGImageRef frame = NULL;
  __block NSError *failure = nil;
  __block BOOL over = NO;
  NSObject *turn = [NSObject new];
  dispatch_semaphore_t answered = dispatch_semaphore_create(0);
  NSValue *time = [NSValue valueWithCMTime:CMTimeMakeWithSeconds(at, 600)];
  [generator generateCGImagesAsynchronouslyForTimes:@[ time ]
                                  completionHandler:^(CMTime asked, CGImageRef image, CMTime actual,
                                                      AVAssetImageGeneratorResult result, NSError *problem) {
                                    @synchronized(turn) {
                                      if (!over && image != NULL) frame = CGImageRetain(image);
                                      failure = problem;
                                    }
                                    dispatch_semaphore_signal(answered);
                                  }];
  dispatch_semaphore_wait(answered, dispatch_time(DISPATCH_TIME_NOW, kWaitSeconds * NSEC_PER_SEC));
  @synchronized(turn) {
    over = YES;
  }
  if (frame == NULL) {
    [generator cancelAllCGImageGeneration];
    if (error != NULL) *error = failure;
    return nil;
  }

  NSData *data = Encoded(frame, kMostSide, 0.7);
  if (data.length > kMostBytes) data = Encoded(frame, kMostSide, 0.5);
  if (data.length > kMostBytes) data = Encoded(frame, 360, 0.5);
  CGImageRelease(frame);
  if (data.length == 0 || data.length > kMostBytes) return nil;
  // As it was written, whatever the encoder made of the size.
  CGImageSourceRef source = CGImageSourceCreateWithData((__bridge CFDataRef)data, NULL);
  NSDictionary *drawn = CFBridgingRelease(CGImageSourceCopyPropertiesAtIndex(source, 0, NULL));
  CFRelease(source);
  NSString *name = [NSString stringWithFormat:@"chat-poster-%@.jpg", NSUUID.UUID.UUIDString];
  NSURL *file = [folder URLByAppendingPathComponent:name];
  if (![data writeToURL:file options:NSDataWritingAtomic error:error]) return nil;
  return [[self alloc] initWithFile:file
                              width:[drawn[(id)kCGImagePropertyPixelWidth] integerValue]
                             height:[drawn[(id)kCGImagePropertyPixelHeight] integerValue]];
}

@end

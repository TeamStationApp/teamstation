#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

/// A poster written as a JPEG, with its size in pixels.
@interface ChatVideoPosterFrame : NSObject
@property (nonatomic, readonly) NSURL *file;
@property (nonatomic, readonly) NSInteger width;
@property (nonatomic, readonly) NSInteger height;

/// Writes a frame of `video`, upright, no side over 480 pixels and no more
/// than 96 KiB, to a new file in `folder`. Answers nothing when there is none to
/// be had, and what went wrong, if something did, in `error`. Takes its time:
/// never call it on the main thread.
+ (nullable instancetype)writeFrameOf:(NSURL *)video
                             toFolder:(NSURL *)folder
                                error:(NSError **)error;
@end

NS_ASSUME_NONNULL_END

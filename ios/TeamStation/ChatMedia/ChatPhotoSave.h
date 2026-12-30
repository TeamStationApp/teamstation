#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

/// Adds a chat's photos to the person's library, the files that were sent. It
/// asks for leave to add alone, and reads nothing there.
@interface ChatPhotoSave : NSObject

/// The library and what adds to it, `PHPhotoLibrary` and
/// `PHAssetCreationRequest`: given, so that the checks give their own.
- (instancetype)initWithLibrary:(Class)library request:(Class)request;

/// Answers whether photos may be added, on any thread. The system asks the
/// person the first time; later it answers by what they said.
- (void)requestSave:(void (^)(BOOL allowed))answer;

/// Adds the photos, each with its `path`, `name` and `contentType`, in one
/// change: all of them, or none and what went wrong. Answers on any thread.
- (void)savePhotos:(NSArray<NSDictionary<NSString *, NSString *> *> *)photos
              done:(void (^)(NSError *_Nullable error))done;

- (instancetype)init NS_UNAVAILABLE;
@end

NS_ASSUME_NONNULL_END

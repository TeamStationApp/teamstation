#import "ChatPhotoSave.h"

#import <Photos/Photos.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>

@implementation ChatPhotoSave {
  Class _library;
  Class _request;
}

- (instancetype)initWithLibrary:(Class)library request:(Class)request
{
  if (self = [super init]) {
    _library = library;
    _request = request;
  }
  return self;
}

static BOOL Allows(PHAuthorizationStatus status)
{
  return status == PHAuthorizationStatusAuthorized || status == PHAuthorizationStatusLimited;
}

- (void)requestSave:(void (^)(BOOL))answer
{
  PHAuthorizationStatus status = [_library authorizationStatusForAccessLevel:PHAccessLevelAddOnly];
  if (status != PHAuthorizationStatusNotDetermined) {
    answer(Allows(status));
    return;
  }
  [_library requestAuthorizationForAccessLevel:PHAccessLevelAddOnly
                                       handler:^(PHAuthorizationStatus chosen) {
                                         answer(Allows(chosen));
                                       }];
}

/// The type by what the message says it is: the file may have no extension.
static NSString *_Nullable TypeOf(NSString *contentType)
{
  NSString *mime = [[contentType componentsSeparatedByString:@";"].firstObject
      stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceCharacterSet];
  UTType *type = [UTType typeWithMIMEType:mime.lowercaseString];
  return type == nil || type.dynamic ? nil : type.identifier;
}

- (void)savePhotos:(NSArray<NSDictionary<NSString *, NSString *> *> *)photos
              done:(void (^)(NSError *_Nullable))done
{
  Class request = _request;
  [[_library sharedPhotoLibrary]
      performChanges:^{
        for (NSDictionary<NSString *, NSString *> *photo in photos) {
          PHAssetResourceCreationOptions *options = [PHAssetResourceCreationOptions new];
          options.originalFilename = photo[@"name"];
          options.uniformTypeIdentifier = TypeOf(photo[@"contentType"]);
          [[request creationRequestForAsset] addResourceWithType:PHAssetResourceTypePhoto
                                                         fileURL:[NSURL fileURLWithPath:photo[@"path"]]
                                                         options:options];
        }
      }
      completionHandler:^(BOOL added, NSError *error) {
        if (added) done(nil);
        else
          done(error ?: [NSError errorWithDomain:PHPhotosErrorDomain code:PHPhotosErrorInternalError userInfo:nil]);
      }];
}

@end

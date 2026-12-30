// The checks of ChatPhotoSave.m, as a program of their own: they give it a
// library of their own, so no real one is touched. Built and run by
// scripts/chat-media-native-coverage.sh.
#import <Foundation/Foundation.h>
#import <Photos/Photos.h>

#import "../TeamStation/ChatMedia/ChatPhotoSave.h"

static int failures = 0;

static void Check(BOOL passes, NSString *what)
{
  printf("%s %s\n", passes ? "ok  " : "FAIL", what.UTF8String);
  if (!passes) failures += 1;
}

static PHAuthorizationStatus status, chosen;
static NSMutableArray<NSNumber *> *levels;
static int asked, changes;
static BOOL inChange, adds;
static NSError *problem;
static NSMutableArray<NSDictionary *> *added;

@interface FakeLibrary : NSObject
@end

@implementation FakeLibrary
+ (PHAuthorizationStatus)authorizationStatusForAccessLevel:(PHAccessLevel)level
{
  [levels addObject:@(level)];
  return status;
}
+ (void)requestAuthorizationForAccessLevel:(PHAccessLevel)level
                                   handler:(void (^)(PHAuthorizationStatus))handler
{
  [levels addObject:@(level)];
  asked += 1;
  status = chosen;
  handler(chosen);
}
+ (instancetype)sharedPhotoLibrary
{
  static FakeLibrary *one;
  if (one == nil) one = [self new];
  return one;
}
- (void)performChanges:(dispatch_block_t)change completionHandler:(void (^)(BOOL, NSError *))done
{
  changes += 1;
  inChange = YES;
  change();
  inChange = NO;
  done(adds, problem);
}
@end

@interface FakeRequest : NSObject
@end

@implementation FakeRequest
+ (instancetype)creationRequestForAsset
{
  return [self new];
}
- (void)addResourceWithType:(PHAssetResourceType)type
                    fileURL:(NSURL *)url
                    options:(PHAssetResourceCreationOptions *)options
{
  [added addObject:@{
    @"type" : @(type),
    @"path" : url.path,
    @"name" : options.originalFilename ?: @"",
    @"uti" : options.uniformTypeIdentifier ?: @"",
    @"moves" : @(options.shouldMoveFile),
    @"inChange" : @(inChange)
  }];
}
@end

int main(void)
{
  @autoreleasepool {
    ChatPhotoSave *saves = [[ChatPhotoSave alloc] initWithLibrary:FakeLibrary.class
                                                          request:FakeRequest.class];
    BOOL (^allowed)(void) = ^BOOL {
      __block int answer = -1;
      levels = [NSMutableArray new];
      [saves requestSave:^(BOOL may) {
        answer = may;
      }];
      Check(answer != -1, @"it answers");
      for (NSNumber *level in levels)
        Check(level.integerValue == PHAccessLevelAddOnly, @"about adding alone");
      return answer == 1;
    };

    status = PHAuthorizationStatusNotDetermined;
    chosen = PHAuthorizationStatusAuthorized;
    Check(allowed() && asked == 1, @"it asks the first time");
    Check(allowed() && asked == 1, @"and not again");
    status = PHAuthorizationStatusLimited;
    Check(allowed(), @"a limited library may be added to");
    status = PHAuthorizationStatusDenied;
    Check(!allowed() && asked == 1, @"refused is no, and nobody is asked again");
    status = PHAuthorizationStatusRestricted;
    Check(!allowed() && asked == 1, @"so is what a parent or an office forbids");
    status = PHAuthorizationStatusNotDetermined;
    chosen = PHAuthorizationStatusDenied;
    Check(!allowed() && asked == 2, @"refused at the question");

    NSArray *photos = @[
      @{@"path" : @"/cache/1 a.jpg", @"name" : @"one.jpg", @"contentType" : @"image/jpeg"},
      // A picked photo whose file has no extension.
      @{@"path" : @"/cache/2", @"name" : @"IMG_2.heic", @"contentType" : @"Image/HEIC; q=1"},
      @{@"path" : @"/cache/3.odd", @"name" : @"three.odd", @"contentType" : @"image/x-no-such"}
    ];
    __block int answers = 0;
    __block NSError *said = nil;
    void (^done)(NSError *) = ^(NSError *error) {
      answers += 1;
      said = error;
    };
    added = [NSMutableArray new];
    adds = YES;
    [saves savePhotos:photos done:done];
    Check(answers == 1 && said == nil, @"it says that they are there");
    Check(changes == 1, @"in one change");
    NSArray *expected = @[
      @[ @"/cache/1 a.jpg", @"one.jpg", @"public.jpeg" ],
      @[ @"/cache/2", @"IMG_2.heic", @"public.heic" ],
      @[ @"/cache/3.odd", @"three.odd", @"" ]
    ];
    Check(added.count == 3, @"all of them");
    [expected enumerateObjectsUsingBlock:^(NSArray *one, NSUInteger at, BOOL *stop) {
      NSDictionary *is = added[at];
      Check([@[ is[@"path"], is[@"name"], is[@"uti"] ] isEqual:one],
            [NSString stringWithFormat:@"the file, name and type of %@", one[1]]);
      Check([is[@"type"] integerValue] == PHAssetResourceTypePhoto, @"as a photo");
      Check([is[@"inChange"] boolValue] && ![is[@"moves"] boolValue], @"copied, in that change");
    }];

    adds = NO;
    problem = [NSError errorWithDomain:@"checks" code:7 userInfo:nil];
    [saves savePhotos:photos done:done];
    Check(answers == 2 && said == problem, @"a change that failed says why");
    problem = nil;
    [saves savePhotos:photos done:done];
    Check(answers == 3 && said != nil, @"or that it failed, at the least");
  }
  return failures == 0 ? 0 : 1;
}

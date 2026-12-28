#import <React/RCTBridgeModule.h>

NS_ASSUME_NONNULL_BEGIN

/**
 * `GoogleSignIn.swift`, declared by hand: the generated Swift header also
 * declares the app delegate, whose Objective-C superclass an Objective-C++
 * file cannot import as a module.
 */
@interface TSGoogleSignIn : NSObject
- (void)open:(NSString *)address
      scheme:(NSString *)scheme
  completion:(void (^)(NSDictionary *_Nullable answer, NSString *_Nullable problem))completion;
@end

NS_ASSUME_NONNULL_END

// `NativeModules.TSGoogleSignIn`, typed by src/app/native/googleSignInModule.ts.
@interface RCTGoogleSignIn : NSObject <RCTBridgeModule>
@end

@implementation RCTGoogleSignIn {
  TSGoogleSignIn *_signIn;
}

RCT_EXPORT_MODULE(TSGoogleSignIn)

+ (BOOL)requiresMainQueueSetup
{
  return NO;
}

- (dispatch_queue_t)methodQueue
{
  return dispatch_get_main_queue();
}

RCT_EXPORT_METHOD(open:(NSString *)address
                  scheme:(NSString *)scheme
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
{
  if (_signIn == nil) {
    _signIn = [TSGoogleSignIn new];
  }
  [_signIn open:address
          scheme:scheme
      completion:^(NSDictionary *answer, NSString *problem) {
        if (answer != nil) {
          resolve(answer);
        } else {
          reject(problem, @"Google sign-in could not be shown", nil);
        }
      }];
}

@end

// The checks of ShareSheet.mm, as a program of their own: it needs no app,
// simulator or phone. scripts/share-sheet-native-check.sh builds this for Mac
// Catalyst and runs it. A chat's photo or video and a game plan both go through
// what it checks: told wrongly that no sheet came up, the chat deletes the file
// under the open one.
#import "../TeamStation/ShareSheet.h"

static int failures = 0;

static void Check(BOOL passes, NSString *what)
{
  printf("%s %s\n", passes ? "ok  " : "FAIL", what.UTF8String);
  if (!passes) failures += 1;
}

/// A sheet that says when it stands.
@interface StandSheet : UIViewController
@property(nonatomic) UIViewController *under;
@end
@implementation StandSheet
- (UIViewController *)presentingViewController
{
  return self.under;
}
@end

/// Presents as iOS 27 does: the call returns first, and the sheet comes later.
@interface StandPage : UIViewController
@property(nonatomic) BOOL declines, silent;
@end
@implementation StandPage
- (void)presentViewController:(UIViewController *)sheet
                     animated:(BOOL)animated
                   completion:(void (^)(void))completion
{
  if (self.declines) return;
  dispatch_after(
      dispatch_time(DISPATCH_TIME_NOW, 50 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{
        ((StandSheet *)sheet).under = self;
        if (!self.silent) completion();
      });
}
@end

static void Pass(NSTimeInterval seconds)
{
  [NSRunLoop.mainRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:seconds]];
}

static NSArray *Answers(BOOL declines, BOOL silent)
{
  NSMutableArray *answers = [NSMutableArray new];
  StandPage *page = [StandPage new];
  page.declines = declines;
  page.silent = silent;
  TSPresent(page, [StandSheet new], 0.3, ^(BOOL up) {
    [answers addObject:@(up)];
  });
  Check(answers.count == 0, @"says nothing before it knows");
  Pass(0.6);
  return answers;
}

int main(void)
{
  @autoreleasepool {
    Check([Answers(NO, NO) isEqual:@[ @YES ]], @"a sheet that comes after the call has come up, once");
    Check([Answers(NO, YES) isEqual:@[ @YES ]], @"one that stands has come up, though UIKit never said so");
    Check([Answers(YES, NO) isEqual:@[ @NO ]], @"one that UIKit declines has not");

    __block int closed = 0;
    __block BOOL stands = YES;
    NSError *error = [NSError errorWithDomain:@"check" code:1 userInfo:nil];
    UIActivityViewControllerCompletionWithItemsHandler (^made)(void) = ^{
      closed = 0;
      return TSSheetClosed(^{ closed += 1; }, ^{ return stands; });
    };
    UIActivityViewControllerCompletionWithItemsHandler ends = made();
    ends(UIActivityTypeMessage, NO, nil, nil);
    ends(UIActivityTypeMessage, NO, nil, error);
    Check(closed == 0, @"an activity given up leaves the sheet open");
    ends(nil, NO, nil, nil);
    ends(nil, NO, nil, nil);
    Check(closed == 1, @"closed without a choice, it has gone, once");
    made()(UIActivityTypeCopyToPasteboard, YES, nil, nil);
    Check(closed == 1, @"a choice carried out closes it");
    stands = NO;
    made()(UIActivityTypeMail, NO, nil, error);
    Check(closed == 1, @"so does a failure that took it away");
  }
  return failures == 0 ? 0 : 1;
}

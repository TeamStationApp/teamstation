#import "ShareSheet.h"

UIViewController *TSTopController(void)
{
  UIWindow *window = nil;
  for (UIScene *scene in UIApplication.sharedApplication.connectedScenes) {
    if (scene.activationState != UISceneActivationStateForegroundActive ||
        ![scene isKindOfClass:[UIWindowScene class]]) {
      continue;
    }
    for (UIWindow *candidate in ((UIWindowScene *)scene).windows) {
      if (candidate.isKeyWindow) {
        window = candidate;
        break;
      }
    }
    if (window != nil) {
      break;
    }
  }
  UIViewController *controller = window.rootViewController;
  while (controller.presentedViewController != nil) {
    controller = controller.presentedViewController;
  }
  return controller;
}

CGRect TSAnchorIn(UIView *view, double x, double y, double width, double height)
{
  CGRect rect = CGRectMake(x, y, MAX(width, 1), MAX(height, 1));
  return [view convertRect:rect fromView:nil];
}

void TSPresent(
    UIViewController *from, UIViewController *sheet, NSTimeInterval wait, void (^opened)(BOOL))
{
  // UIKit tells of a sheet once it has come up, and not in the call itself: for
  // a moment a sheet on its way looks like one that was declined, of which it
  // tells nothing at all.
  __block BOOL answered = NO;
  void (^answer)(BOOL) = ^(BOOL up) {
    if (answered) return;
    answered = YES;
    opened(up);
  };
  [from presentViewController:sheet
                     animated:YES
                   completion:^{
                     answer(YES);
                   }];
  dispatch_after(
      dispatch_time(DISPATCH_TIME_NOW, (int64_t)(wait * NSEC_PER_SEC)),
      dispatch_get_main_queue(), ^{
        answer(sheet.presentingViewController != nil);
      });
}

UIActivityViewControllerCompletionWithItemsHandler TSSheetClosed(
    void (^closed)(void), BOOL (^stands)(void))
{
  __block BOOL told = NO;
  return ^(UIActivityType type, BOOL completed, NSArray *items, NSError *error) {
    // One activity given up, a message not sent, leaves the sheet up.
    BOOL failed = error != nil && !stands();
    if (told || (!completed && type != nil && !failed)) return;
    told = YES;
    closed();
  };
}

void TSPresentShareSheet(
    NSURL *file, CGRect anchor, void (^opened)(BOOL), void (^closed)(void))
{
  UIViewController *controller = TSTopController();
  if (controller == nil || controller.isBeingDismissed ||
      ![NSFileManager.defaultManager fileExistsAtPath:file.path]) {
    opened(NO);
    return;
  }
  UIActivityViewController *sheet =
      [[UIActivityViewController alloc] initWithActivityItems:@[ file ] applicationActivities:nil];
  if (closed != nil) {
    __weak UIActivityViewController *weakSheet = sheet;
    sheet.completionWithItemsHandler = TSSheetClosed(closed, ^{
      return (BOOL)(weakSheet.presentingViewController != nil);
    });
  }
  UIPopoverPresentationController *popover = sheet.popoverPresentationController;
  if (popover != nil) {
    popover.sourceView = controller.view;
    popover.sourceRect = TSAnchorIn(
        controller.view, anchor.origin.x, anchor.origin.y, anchor.size.width, anchor.size.height);
  }
  TSPresent(controller, sheet, 2, opened);
}

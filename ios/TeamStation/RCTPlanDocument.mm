#import <TeamStationWalkUpMusicSpec/TeamStationWalkUpMusicSpec.h>
#import <UIKit/UIKit.h>

#import "ShareSheet.h"

// Hands a game plan PDF in the cache to the system: the share sheet, and
// the print dialog. On an iPad each points at the rectangle the app passes,
// the pressed control's place in the window.
@interface RCTPlanDocument : NativePlanDocumentSpecBase <NativePlanDocumentSpec>
@end

@implementation RCTPlanDocument
RCT_EXPORT_MODULE(TSPlanDocument)

RCT_EXPORT_METHOD(share:(NSString *)path
                  x:(double)x
                  y:(double)y
                  width:(double)width
                  height:(double)height
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
{
  dispatch_async(dispatch_get_main_queue(), ^{
    TSPresentShareSheet(
        [NSURL fileURLWithPath:path], CGRectMake(x, y, width, height), ^(BOOL up) {
          if (up) resolve(nil);
          else reject(@"plan_document", @"Nothing to share from", nil);
        }, nil);
  });
}

RCT_EXPORT_METHOD(print:(NSString *)path
                  jobName:(NSString *)jobName
                  x:(double)x
                  y:(double)y
                  width:(double)width
                  height:(double)height
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
{
  dispatch_async(dispatch_get_main_queue(), ^{
    UIViewController *controller = TSTopController();
    NSURL *file = [NSURL fileURLWithPath:path];
    if (controller == nil || ![UIPrintInteractionController canPrintURL:file]) {
      reject(@"plan_document", @"Nothing to print", nil);
      return;
    }
    UIPrintInfo *info = [UIPrintInfo printInfo];
    info.outputType = UIPrintInfoOutputGeneral;
    info.orientation = UIPrintInfoOrientationPortrait;
    info.jobName = jobName;
    UIPrintInteractionController *printer = UIPrintInteractionController.sharedPrintController;
    printer.printInfo = info;
    printer.printingItem = file;
    if (UIDevice.currentDevice.userInterfaceIdiom == UIUserInterfaceIdiomPad) {
      UIView *view = controller.view;
      [printer presentFromRect:TSAnchorIn(view, x, y, width, height)
                        inView:view
                      animated:YES
             completionHandler:nil];
    } else {
      [printer presentAnimated:YES completionHandler:nil];
    }
    resolve(nil);
  });
}

- (std::shared_ptr<facebook::react::TurboModule>)getTurboModule:
    (const facebook::react::ObjCTurboModule::InitParams &)params
{
  return std::make_shared<facebook::react::NativePlanDocumentSpecJSI>(params);
}
@end

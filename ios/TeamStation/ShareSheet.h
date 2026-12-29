#import <UIKit/UIKit.h>

NS_ASSUME_NONNULL_BEGIN

/// The controller on top: the foreground scene's key window's root, and
/// whatever it presents.
UIViewController *_Nullable TSTopController(void);

/// A rectangle of the window, in a view of it.
CGRect TSAnchorIn(UIView *view, double x, double y, double width, double height);

/// Presents a controller, and tells once whether it came up: as soon as it has,
/// or after `wait` seconds in which UIKit has said nothing.
void TSPresent(
    UIViewController *from,
    UIViewController *sheet,
    NSTimeInterval wait,
    void (^opened)(BOOL up));

/// What a share sheet calls with each activity's end: `closed` runs once, when
/// the sheet itself has gone. `stands` says whether it is still there.
UIActivityViewControllerCompletionWithItemsHandler TSSheetClosed(
    void (^closed)(void), BOOL (^stands)(void));

/// Opens the system's share sheet on a file, which on an iPad points at
/// `anchor` (in the window). `opened` hears once whether it came up: UIKit
/// declines one over a controller that is on its way in or out. `closed` runs
/// once, when the sheet has gone. Main thread only.
void TSPresentShareSheet(
    NSURL *file,
    CGRect anchor,
    void (^opened)(BOOL up),
    void (^_Nullable closed)(void));

NS_ASSUME_NONNULL_END

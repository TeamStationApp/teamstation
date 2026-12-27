// The checks of ChatVideoPosterFrame.m, as a program of their own: it needs no
// app, simulator or phone. scripts/chat-poster-native-coverage.sh makes the
// videos, builds this for Mac Catalyst and runs it with their folder.
#import <Foundation/Foundation.h>
#import <ImageIO/ImageIO.h>

#import "../TeamStation/ChatMedia/ChatVideoPosterFrame.h"

static int failures = 0;

static void Check(BOOL passes, NSString *what)
{
  printf("%s %s\n", passes ? "ok  " : "FAIL", what.UTF8String);
  if (!passes) failures += 1;
}

typedef struct {
  int red, green, blue;
} Colour;

/// The colour of a JPEG at a part of its width and height, from its top left.
static Colour ColourAt(NSURL *file, double x, double y)
{
  CGImageSourceRef source = CGImageSourceCreateWithURL((__bridge CFURLRef)file, NULL);
  CGImageRef image = CGImageSourceCreateImageAtIndex(source, 0, NULL);
  size_t width = CGImageGetWidth(image), height = CGImageGetHeight(image);
  unsigned char pixel[4] = {0};
  CGColorSpaceRef space = CGColorSpaceCreateDeviceRGB();
  CGContextRef context = CGBitmapContextCreate(
      pixel, 1, 1, 8, 4, space, (CGBitmapInfo)kCGImageAlphaPremultipliedLast);
  CGContextDrawImage(
      context, CGRectMake(-x * width, -(1 - y) * height, width, height), image);
  CGContextRelease(context);
  CGColorSpaceRelease(space);
  CGImageRelease(image);
  CFRelease(source);
  return (Colour){pixel[0], pixel[1], pixel[2]};
}

static NSURL *folder;

static ChatVideoPosterFrame *FrameOf(NSString *name, NSError **error)
{
  return [ChatVideoPosterFrame writeFrameOf:[folder URLByAppendingPathComponent:name]
                                   toFolder:folder
                                      error:error];
}

static unsigned long long Bytes(ChatVideoPosterFrame *frame)
{
  return [NSFileManager.defaultManager attributesOfItemAtPath:frame.file.path error:nil].fileSize;
}

int main(int argc, const char *argv[])
{
  @autoreleasepool {
    folder = [NSURL fileURLWithPath:@(argv[1]) isDirectory:YES];
    NSError *error = nil;

    // Red for half a second and green from then on, its one key frame red.
    ChatVideoPosterFrame *one = FrameOf(@"one-key-frame.mp4", &error);
    Check(one != nil, @"a video gives a frame");
    Colour colour = ColourAt(one.file, 0.5, 0.5);
    Check(colour.green > 100 && colour.red < 60, @"the frame at one second, not the key frame");
    Check(one.width == 480 && one.height == 270, @"no side is over 480");
    Check(Bytes(one) > 0 && Bytes(one) <= 96 * 1024, @"no more than 96 KiB");

    // Lies on its side, and says to be turned: blue is its top.
    ChatVideoPosterFrame *turned = FrameOf(@"turned.mp4", &error);
    Check(turned.width == 270 && turned.height == 480, @"a turned video's frame stands upright");
    Colour top = ColourAt(turned.file, 0.5, 0.1), bottom = ColourAt(turned.file, 0.5, 0.9);
    Check(top.blue > 150 && top.red < 80 && bottom.red > 150 && bottom.blue < 80, @"the right way up");

    // Green only in its middle.
    ChatVideoPosterFrame *brief = FrameOf(@"short.mp4", &error);
    Colour middle = ColourAt(brief.file, 0.5, 0.5);
    Check(middle.green > 100 && middle.red < 60, @"the middle of a video under two seconds");

    ChatVideoPosterFrame *noise = FrameOf(@"noise.mp4", &error);
    Check(noise == nil || Bytes(noise) <= 96 * 1024, @"noise is encoded smaller, or not at all");
    Check(noise == nil || noise.width < 480, @"by a smaller size at last");

    error = nil;
    Check(FrameOf(@"broken.mp4", &error) == nil && error != nil, @"a file that is no video says so");
    error = nil;
    ChatVideoPosterFrame *nowhere =
        [ChatVideoPosterFrame writeFrameOf:[folder URLByAppendingPathComponent:@"short.mp4"]
                                  toFolder:[folder URLByAppendingPathComponent:@"none"]
                                     error:&error];
    Check(nowhere == nil && error != nil, @"a file that cannot be written says so");
  }
  return failures == 0 ? 0 : 1;
}

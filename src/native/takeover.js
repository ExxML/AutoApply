#!/usr/bin/osascript -l JavaScript
// AutoApply's CAPTCHA helper (macOS): a Chrome native messaging host that, for the moment AutoApply switches to a tab
// with a CAPTCHA, blocks input and puts the mouse on the CAPTCHA.
// Requests and replies as in takeover.cs. Needs no permission, except for click: an invisible window over every screen takes the clicks
// and scrolls, and this program, in front meanwhile, the keys.
ObjC.import("Cocoa");
ObjC.import("stdlib"); // exit
ObjC.import("unistd"); // alarm
const app = $.NSApplication.sharedApplication;
app.setActivationPolicy($.NSApplicationActivationPolicyAccessory);
const stdin = $.NSFileHandle.fileHandleWithStandardInput;
const stdout = $.NSFileHandle.fileHandleWithStandardOutput;
const ascii = (s) => $(s).dataUsingEncoding($.NSUTF8StringEncoding);
let shields = [];
let front = null;
let aim = null;
ObjC.bindFunction("CGPreflightPostEventAccess", ["bool", []]);
ObjC.bindFunction("CGRequestPostEventAccess", ["bool", []]);

function read(n) {
  const d = stdin.readDataOfLength(n);
  if (Number(d.length) < n) $.exit(0); // the browser hung up
  return d;
}

function hold() {
  // The front app's full screen (1024) or hidden menu bar (8).
  if (Number(app.currentSystemPresentationOptions) & (1024 | 8)) return "fullscreen";
  front = front || $.NSWorkspace.sharedWorkspace.frontmostApplication;
  $.alarm(2); // ends this program, and with it the block, whatever happens
  const screens = $.NSScreen.screens;
  for (let i = 0; i < Number(screens.count); i++) {
    const w = $.NSWindow.alloc.initWithContentRectStyleMaskBackingDefer(
      screens.objectAtIndex(i).frame,
      $.NSWindowStyleMaskBorderless,
      $.NSBackingStoreBuffered,
      false,
    );
    w.level = $.NSScreenSaverWindowLevel;
    w.collectionBehavior = $.NSWindowCollectionBehaviorCanJoinAllSpaces;
    w.alphaValue = 0.01;
    w.ignoresMouseEvents = false;
    w.releasedWhenClosed = false;
    w.orderFrontRegardless;
    shields.push(w);
  }
  app.activateIgnoringOtherApps(true);
  $.CGAssociateMouseAndMouseCursorPosition(false);
  $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(0.01));
}

function release() {
  $.alarm(0);
  $.CGAssociateMouseAndMouseCursorPosition(true);
  for (const w of shields) w.orderOut(null);
  shields = [];
  aim = null;
  $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(0.01));
}

// Unblocks, then left-clicks where "point" aimed. The one request that needs a permission: Accessibility.
function click() {
  const at = aim;
  release(); // the shields would take the click
  if (!at) return "expired";
  if (!$.CGPreflightPostEventAccess()) {
    $.CGRequestPostEventAccess(); // shows the system's prompt
    return "permission";
  }
  // The browser started this program. Its first click while inactive would only activate it.
  const browser = $.NSRunningApplication.runningApplicationWithProcessIdentifier($.getppid());
  if (browser.isNil()) return "blocked";
  browser.activateWithOptions($.NSApplicationActivateIgnoringOtherApps);
  for (let i = 0; i < 30 && !browser.isActive; i++)
    $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(0.01));
  if (!browser.isActive) return "blocked";
  for (const type of [$.kCGEventLeftMouseDown, $.kCGEventLeftMouseUp])
    $.CGEventPost($.kCGHIDEventTap, $.CGEventCreateMouseEvent($(), type, at, $.kCGMouseButtonLeft));
}

const COMMANDS = {
  hold,
  release,
  click,
  point: (x, y, w, h, sx, sy) => void $.CGWarpMouseCursorPosition((aim = $.CGPointMake(sx, sy))),
  back: () => void (front && front.activateWithOptions($.NSApplicationActivateIgnoringOtherApps)),
};

for (;;) {
  const head = ObjC.unwrap(read(4).base64EncodedStringWithOptions(0));
  const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const [a, b, c] = [...head].map((ch) => B64.indexOf(ch));
  // The length's low two bytes: requests are tiny.
  const length = ((a << 2) | (b >> 4)) + ((((b & 15) << 4) | (c >> 2)) << 8);
  const text = $.NSString.alloc.initWithDataEncoding(read(length), $.NSUTF8StringEncoding);
  const [name, ...args] = JSON.parse(ObjC.unwrap(text));
  const why = COMMANDS[name] ? COMMANDS[name](...args) : "unknown";
  const reply = why ? `{"ok":false,"why":"${why}"}` : '{"ok":true}';
  const size = $.NSMutableData.dataWithLength(0);
  // Replies are under 64 bytes: one length byte and three zeros.
  size.appendData(
    $.NSData.alloc.initWithBase64EncodedStringOptions(
      B64[reply.length >> 2] + B64[(reply.length & 3) << 4] + "AAAA==",
      0,
    ),
  );
  size.appendData(ascii(reply));
  stdout.writeData(size);
}

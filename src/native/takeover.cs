// AutoApply's CAPTCHA helper (Windows): a Chrome native messaging host that, for the moment AutoApply switches to a
// tab with a CAPTCHA, blocks all input and puts the mouse on the CAPTCHA.
// Requests, each answered {"ok":true} or {"ok":false,"why":"..."}:
//   ["hold"]             block the keyboard, mouse, touch and pen (refused over a full-screen app)
//   ["point",x,y,w,h,sx,sy]  put the mouse x,y pixels into the browser's w x h page area (sx,sy: its guess on screen)
//   ["click"]            left-click where "point" aimed, then unblock (macOS: needs the Accessibility permission)
//   ["release"]          unblock; happens by itself 1 s after the hold (macOS, Linux: 2 s), or when the browser hangs up
//   ["back"]             bring back the window that was in front at the first hold
// ASCII only, C# 5: compiled at setup by the Windows PowerShell every PC has.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

/// <summary>Nearly invisible, over every monitor: touch and pen, which the hooks don't see, land here.</summary>
class Shield : Form {
  public Shield() {
    FormBorderStyle = FormBorderStyle.None;
    ShowInTaskbar = false;
    StartPosition = FormStartPosition.Manual;
    Opacity = 0.01;
  }
  protected override bool ShowWithoutActivation { get { return true; } }
  protected override CreateParams CreateParams {
    get {
      CreateParams p = base.CreateParams;
      p.ExStyle |= 0x08000088; // no activation, tool window (not in Alt+Tab), topmost
      return p;
    }
  }
}

static class Takeover {
  delegate IntPtr Hook(int code, IntPtr msg, IntPtr data);
  delegate bool Each(IntPtr h, IntPtr l);
  [StructLayout(LayoutKind.Sequential)] struct Rect { public int L, T, R, B; }
  [StructLayout(LayoutKind.Sequential)] struct MonitorInfo { public int Size; public Rect Monitor, Work; public int Flags; }
  [StructLayout(LayoutKind.Sequential)] struct MouseData { public int X, Y; public uint Data, Flags, Time; public IntPtr Extra; }
  [StructLayout(LayoutKind.Sequential)] struct Input { public uint Type; public MouseInput Mouse; }
  [StructLayout(LayoutKind.Sequential)] struct MouseInput { public int X, Y; public uint Data, Flags, Time; public IntPtr Extra; }

  [DllImport("user32.dll")] static extern IntPtr SetWindowsHookEx(int id, Hook fn, IntPtr module, uint thread);
  [DllImport("user32.dll")] static extern bool UnhookWindowsHookEx(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr CallNextHookEx(IntPtr h, int code, IntPtr msg, IntPtr data);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern IntPtr GetModuleHandle(string name);
  [DllImport("user32.dll")] static extern uint SendInput(uint n, Input[] inputs, int size);
  [DllImport("user32.dll")] static extern bool AllowSetForegroundWindow(int pid);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern bool GetCursorPos(out Point p);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out Rect r);
  [DllImport("user32.dll")] static extern bool IsZoomed(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr h, uint flags);
  [DllImport("user32.dll")] static extern bool GetMonitorInfo(IntPtr m, ref MonitorInfo i);
  [DllImport("user32.dll")] static extern bool EnumWindows(Each fn, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr h, Each fn, IntPtr l);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr c);

  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point p);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, uint flags);

  static readonly IntPtr Ours = new IntPtr(0x41414D);
  // Kept in fields: the garbage collector would free a delegate only Windows holds.
  static readonly Hook OnKey = Key, OnMouse = Mouse;
  static IntPtr keyHook, mouseHook, front, target;
  static Shield shield;
  static System.Windows.Forms.Timer limit;
  // Should this program itself hang, "limit" hangs with it: ending it from another thread drops the block.
  static readonly System.Threading.Timer backstop =
    new System.Threading.Timer(delegate { Process.GetCurrentProcess().Kill(); }, null, -1, -1);
  static readonly Stream stdin = Console.OpenStandardInput(), stdout = Console.OpenStandardOutput();

  [STAThread]
  static void Main() {
    try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch (EntryPointNotFoundException) { }
    shield = new Shield();
    IntPtr created = shield.Handle; // made on this thread, before the reader below uses it
    limit = new System.Windows.Forms.Timer();
    limit.Interval = 1000;
    limit.Tick += delegate { Release(); };
    Thread reader = new Thread(Read);
    reader.IsBackground = true;
    reader.Start();
    Application.Run();
    Release();
  }

  static void Read() {
    try {
      while (true) {
        int length = BitConverter.ToInt32(Exactly(4), 0);
        if (length < 0 || length > 4096) break;
        string[] a = Encoding.UTF8.GetString(Exactly(length)).Trim('[', ']').Replace("\"", "").Split(',');
        string why = (string)shield.Invoke(new Func<string[], string>(Do), new object[] { a });
        byte[] reply = Encoding.ASCII.GetBytes(why == null ? "{\"ok\":true}" : "{\"ok\":false,\"why\":\"" + why + "\"}");
        stdout.Write(BitConverter.GetBytes(reply.Length), 0, 4);
        stdout.Write(reply, 0, reply.Length);
        stdout.Flush();
      }
    } catch (Exception) { } // hung up, or a request it can't read: ends, unblocking
    shield.Invoke(new Action(Application.Exit));
  }

  static byte[] Exactly(int n) {
    byte[] b = new byte[n];
    for (int got = 0; got < n;) {
      int r = stdin.Read(b, got, n - got);
      if (r <= 0) throw new EndOfStreamException();
      got += r;
    }
    return b;
  }

  static string Do(string[] a) {
    switch (a[0]) {
      case "hold": return Hold();
      case "point":
        int[] n = new int[6];
        for (int i = 0; i < 6; i++) n[i] = (int)Math.Round(double.Parse(a[i + 1], CultureInfo.InvariantCulture));
        Aim(n[0], n[1], n[2], n[3], n[4], n[5]);
        return null;
      case "click": return Click();
      case "release": Release(); return null;
      case "back":
        if (front != IntPtr.Zero && front != GetForegroundWindow()) { Nudge(); SetForegroundWindow(front); }
        return null;
      default: return "unknown";
    }
  }

  static string Hold() {
    IntPtr now = GetForegroundWindow();
    if (FullScreen(now)) return "fullscreen";
    if (front == IntPtr.Zero) front = now;
    backstop.Change(2000, -1);
    IntPtr module = GetModuleHandle(null);
    if (keyHook == IntPtr.Zero) keyHook = SetWindowsHookEx(13, OnKey, module, 0);
    if (mouseHook == IntPtr.Zero) mouseHook = SetWindowsHookEx(14, OnMouse, module, 0);
    if (keyHook == IntPtr.Zero || mouseHook == IntPtr.Zero) { Release(); return "blocked"; }
    shield.Bounds = SystemInformation.VirtualScreen;
    shield.Show();
    limit.Start();
    // Windows lets a program in the background come forward only with leave from the one that had the last input.
    Nudge();
    AllowSetForegroundWindow(-1);
    return null;
  }

  static void Release() {
    backstop.Change(-1, -1);
    limit.Stop();
    shield.Hide();
    if (keyHook != IntPtr.Zero) UnhookWindowsHookEx(keyHook);
    if (mouseHook != IntPtr.Zero) UnhookWindowsHookEx(mouseHook);
    keyHook = mouseHook = target = IntPtr.Zero;
  }

  /// <summary>Left-clicks where "point" aimed, then unblocks. The hooks stay on until then, so the mouse can't drift.</summary>
  static string Click() {
    if (mouseHook == IntPtr.Zero || target == IntPtr.Zero) { Release(); return "expired"; }
    if (target != GetForegroundWindow()) { Nudge(); SetForegroundWindow(target); }
    shield.Hide(); // or it would take the click
    Point at;
    bool sent = false;
    if (GetCursorPos(out at) && GetAncestor(WindowFromPoint(at), 2) == target) {
      uint down = SystemInformation.MouseButtonsSwapped ? 8u : 2u; // left-handed: the main button is the right one
      Input[] i = new Input[2];
      i[0].Mouse.Flags = down;
      i[1].Mouse.Flags = down * 2; // up
      i[0].Mouse.Extra = i[1].Mouse.Extra = Ours;
      sent = SendInput(2, i, Marshal.SizeOf(typeof(Input))) == 2;
    }
    Release();
    return sent ? null : "blocked";
  }

  // Releases go through: a key or button already down when the hold began would otherwise stay down for its program.
  static IntPtr Key(int code, IntPtr msg, IntPtr data) {
    bool up = (int)msg == 0x101 || (int)msg == 0x105;
    return code < 0 || up ? CallNextHookEx(IntPtr.Zero, code, msg, data) : new IntPtr(1);
  }

  static IntPtr Mouse(int code, IntPtr msg, IntPtr data) {
    int m = (int)msg;
    bool up = m == 0x202 || m == 0x205 || m == 0x208 || m == 0x20C;
    bool pass = code < 0 || up || ((MouseData)Marshal.PtrToStructure(data, typeof(MouseData))).Extra == Ours;
    return pass ? CallNextHookEx(IntPtr.Zero, code, msg, data) : new IntPtr(1);
  }

  /// <summary>A mouse move of nothing, so this program had the last input.</summary>
  static void Nudge() {
    Input i = new Input();
    i.Mouse.Flags = 1;
    i.Mouse.Extra = Ours;
    SendInput(1, new Input[] { i }, Marshal.SizeOf(typeof(Input)));
  }

  static string Class(IntPtr h) {
    StringBuilder s = new StringBuilder(64);
    GetClassName(h, s, s.Capacity);
    return s.ToString();
  }

  /// <summary>Exactly its monitor's size: a maximized window's frame runs past the edges, and the desktop isn't an app.</summary>
  static bool FullScreen(IntPtr h) {
    Rect r;
    if (h == IntPtr.Zero || IsZoomed(h) || !GetWindowRect(h, out r)) return false;
    string c = Class(h);
    if (c == "Progman" || c == "WorkerW") return false;
    MonitorInfo m = new MonitorInfo();
    m.Size = Marshal.SizeOf(m);
    return GetMonitorInfo(MonitorFromWindow(h, 2), ref m)
      && r.L == m.Monitor.L && r.T == m.Monitor.T && r.R == m.Monitor.R && r.B == m.Monitor.B;
  }

  static void Aim(int x, int y, int w, int h, int sx, int sy) {
    Point to = new Point(sx, sy);
    bool found = false;
    target = IntPtr.Zero;
    // Front to back, the first Chromium window whose page area is this size.
    EnumWindows(delegate(IntPtr top, IntPtr l) {
      if (!IsWindowVisible(top) || IsIconic(top) || Class(top) != "Chrome_WidgetWin_1") return true;
      EnumChildWindows(top, delegate(IntPtr c, IntPtr l2) {
        Rect r;
        if (Class(c) != "Chrome_RenderWidgetHostHWND" || !GetWindowRect(c, out r)) return true;
        if (Math.Abs(r.R - r.L - w) > 2 || Math.Abs(r.B - r.T - h) > 2) return true;
        to = new Point(r.L + x, r.T + y);
        target = top;
        found = true;
        return false;
      }, IntPtr.Zero);
      return !found;
    }, IntPtr.Zero);
    Point at;
    // Already there: the page sees no second move.
    if (GetCursorPos(out at) && Math.Abs(at.X - to.X) <= 2 && Math.Abs(at.Y - to.Y) <= 2) return;
    SetCursorPos(to.X, to.Y);
  }
}

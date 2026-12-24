# Starts Helm on this PC with a few apps open, and watches for windows, taskbars or the space for apps that keep changing.
param([int]$Screens = 1)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type @'
using System; using System.Text; using System.Collections.Generic; using System.Runtime.InteropServices;
public static class Look {
  public struct R { public int l, t, r, b; public override string ToString() { return l + "," + t + "," + r + "," + b; } }
  delegate bool Each(IntPtr h, IntPtr x);
  [DllImport("user32.dll")] static extern bool EnumWindows(Each e, IntPtr x);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsZoomed(IntPtr h);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out R r);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [StructLayout(LayoutKind.Sequential)] struct Info { public int size; public R all, work; public int flags; }
  delegate bool EachScreen(IntPtr m, IntPtr dc, ref R r, IntPtr x);
  [DllImport("user32.dll")] static extern bool EnumDisplayMonitors(IntPtr dc, IntPtr clip, EachScreen e, IntPtr x);
  [DllImport("user32.dll")] static extern bool GetMonitorInfo(IntPtr m, ref Info i);
  [DllImport("user32.dll")] public static extern bool MoveWindow(IntPtr h, int x, int y, int w, int t, bool draw);
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr c);
  /** Every screen, with the part of it that apps get. */
  public static List<string> Screens() {
    var all = new List<string>();
    EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, (IntPtr m, IntPtr dc, ref R r, IntPtr x) => {
      var i = new Info { size = Marshal.SizeOf(typeof(Info)) }; GetMonitorInfo(m, ref i); all.Add(i.all + " apps " + i.work); return true; }, IntPtr.Zero);
    return all;
  }
  public static string Space() { return string.Join(" | ", Screens()); }
  public static List<string> Windows() {
    var all = new List<string>();
    EnumWindows((h, x) => {
      var c = new StringBuilder(99); var t = new StringBuilder(99); R r;
      GetClassName(h, c, 99); GetWindowText(h, t, 99); GetWindowRect(h, out r);
      if (IsWindowVisible(h) && r.r - r.l > 60 && r.b - r.t > 20) all.Add(h + " " + c + " '" + t + "' " + r + (IsZoomed(h) ? " max" : ""));
      return true; }, IntPtr.Zero);
    return all;
  }
}
'@
[Look]::SetProcessDpiAwarenessContext([IntPtr]-4) | Out-Null
New-Item -ItemType Directory -Force shots | Out-Null
function Shot($name) {
  $b = [System.Windows.Forms.SystemInformation]::VirtualScreen
  $i = New-Object System.Drawing.Bitmap $b.Width, $b.Height
  $g = [System.Drawing.Graphics]::FromImage($i)
  $g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size)
  $i.Save("$PWD\shots\$name.png")
  # Also in the log, small, for whoever can only read that.
  $small = New-Object System.Drawing.Bitmap $i, ([int]($b.Width / 1.6)), ([int]($b.Height / 1.6))
  $m = New-Object System.IO.MemoryStream
  $small.Save($m, [System.Drawing.Imaging.ImageFormat]::Jpeg)
  "PICTURE $name $([Convert]::ToBase64String($m.ToArray()))"
}
if (-not (Get-Process explorer -ErrorAction SilentlyContinue)) { Start-Process explorer.exe; Start-Sleep 8 }
"explorer: $((Get-Process explorer -ErrorAction SilentlyContinue).Count)  screens: $([Look]::Space())"
if ([Look]::Screens().Count -ne $Screens) { throw "expected $Screens screens" }
Start-Process notepad.exe; Start-Process mspaint.exe -ErrorAction SilentlyContinue; Start-Process -WindowStyle Maximized cmd.exe; Start-Sleep 4
$before = [Look]::Space()
"before: space $before"; [Look]::Windows(); Shot 'before'

New-Item -ItemType Directory -Force node_modules\electron\dist\resources\native | Out-Null
Copy-Item native\target\release\helm-native.exe node_modules\electron\dist\resources\native\
Remove-Item shots\pid.txt, shots\presses.txt -ErrorAction SilentlyContinue
$driver = Start-Process node -ArgumentList 'e2e/windows.mjs' -PassThru -NoNewWindow
$last = $null; $lastSpace = ''; $settled = 0; $changes = 0
$clock = [Diagnostics.Stopwatch]::StartNew(); $n = 0
while ($clock.Elapsed.TotalSeconds -lt 96) {
  $space = [Look]::Space(); $now = [Look]::Windows()
  if ($null -ne $last) {
    $diff = @(Compare-Object @($last | Sort-Object) @($now | Sort-Object) | ForEach-Object { "$($_.SideIndicator) $($_.InputObject)" })
    if ($space -ne $lastSpace) { $diff += "space $space" }
    if ($diff.Count) {
      $t = $clock.Elapsed.TotalSeconds
      if ($t -gt 88) { $settled++ }
      if ($changes++ -lt 80) { "{0:n2}s" -f $t; $diff | ForEach-Object { "   $_" } }
    }
  }
  $last = $now; $lastSpace = $space
  if ($n++ % 250 -eq 60) { Shot "helm-$n" }
  Start-Sleep -Milliseconds 50
}
Shot 'helm-end'
Get-Content shots\presses.txt
$helm = Get-Process -Id (Get-Content shots\pid.txt)
"changes: $changes in all, $settled after the first 88 seconds, with nothing pressed"
"problem: $(Get-Content $env:APPDATA\Helm\problem.txt -ErrorAction SilentlyContinue)"
Get-Content $env:APPDATA\Helm\log.txt -ErrorAction SilentlyContinue
"Helm still runs: $(-not $helm.HasExited)"
$during = [Look]::Space()
Stop-Process -Id $helm.Id -Force -ErrorAction SilentlyContinue; Start-Sleep 4 # like a crash
"--- after the crash"; Get-Content $env:APPDATA\Helm\log.txt -ErrorAction SilentlyContinue -Tail 4
"after: space $([Look]::Space())"; [Look]::Windows(); Shot 'after'
if ($during -eq $before) { throw 'Helm did not get its space' }
if ([Look]::Space() -ne $before) { throw 'Apps did not get their space back' }
if (-not ([Look]::Windows() -match 'Shell_TrayWnd')) { throw 'The taskbar did not come back' }
if (-not (Select-String -Quiet 'done$' shots\presses.txt)) { throw 'The presses took too long' }
if (Select-String -Quiet FAILED shots\presses.txt) { throw 'A press failed' }
if ($settled -gt 3) { throw "Helm keeps changing the screen: $settled changes after it should have settled" }

param([Parameter(Mandatory = $true)][string]$Config)
$ErrorActionPreference = 'Stop'
$cfg = Get-Content -Raw -LiteralPath $Config | ConvertFrom-Json

Add-Type @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class W {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc p, IntPtr l);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr c);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  public static void Aware() { SetProcessDpiAwarenessContext(new IntPtr(-4)); }
  public static string[] Find(uint pid) {
    var found = new List<string>();
    EnumWindows((h, l) => {
      uint p; GetWindowThreadProcessId(h, out p);
      if (p != pid || !IsWindowVisible(h)) return true;
      RECT c, w; GetClientRect(h, out c); GetWindowRect(h, out w);
      var s = new StringBuilder(256); GetWindowText(h, s, 256);
      found.Add(string.Format("{0}|{1}|{2}|{3}|{4}|{5}|{6}", c.R - c.L, c.B - c.T, w.R - w.L, w.B - w.T, GetDpiForWindow(h), h.ToInt64(), s));
      return true;
    }, IntPtr.Zero);
    return found.ToArray();
  }
}
"@
[W]::Aware()

function Wait-Quiet {
  if (-not $cfg.quietMaxPercent) { return $null }
  $load = -1.0
  $deadline = [DateTime]::UtcNow.AddSeconds($cfg.quietWaitSeconds)
  do {
    try { $load = [math]::Round((Get-Counter '\Processor(_Total)\% Processor Time' -SampleInterval 1 -MaxSamples 1).CounterSamples[0].CookedValue, 1) } catch { return -1.0 }
    if ($load -le $cfg.quietMaxPercent) { break }
  } while ([DateTime]::UtcNow -lt $deadline)
  return $load
}

function New-Start {
  $psi = [Diagnostics.ProcessStartInfo]::new($cfg.exe)
  $psi.UseShellExecute = $false
  $psi.Arguments = [string]$cfg.argumentString
  foreach ($name in @($cfg.unsetEnv)) { if ($name) { $psi.Environment.Remove($name) | Out-Null } }
  if ($cfg.env) { foreach ($pair in $cfg.env.PSObject.Properties) { $psi.Environment[$pair.Name] = [string]$pair.Value } }
  return $psi
}

function Stop-App($process) {
  if ($process.HasExited) { return }
  $process.CloseMainWindow() | Out-Null
  if (-not $process.WaitForExit(3000)) { $process.Kill() }
}

function Read-Memory([int]$id) {
  $c = Get-CimInstance Win32_PerfRawData_PerfProc_Process -Filter "IDProcess = $id"
  if (-not $c) { throw "no perf counters for pid $id" }
  $g = @(Get-CimInstance Win32_PerfRawData_GPUPerformanceCounters_GPUProcessMemory | Where-Object { $_.Name -like "pid_${id}_*" })
  $dedicated = $null; $shared = $null
  if ($g.Count -gt 0) {
    $dedicated = [double](($g | Measure-Object DedicatedUsage -Sum).Sum)
    $shared = [double](($g | Measure-Object SharedUsage -Sum).Sum)
  }
  return @{
    wsPrivateBytes = [double]$c.WorkingSetPrivate; privateBytes = [double]$c.PrivateBytes
    peakWorkingSetBytes = [double]$c.WorkingSetPeak; threads = [int]$c.ThreadCount; handles = [int]$c.HandleCount
    gpuDedicatedBytes = $dedicated; gpuSharedBytes = $shared; gpuCounters = @($g | ForEach-Object { $_.Name })
  }
}

function Read-Cpu($process) {
  $process.Refresh()
  return @{ totalMs = $process.TotalProcessorTime.TotalMilliseconds; userMs = $process.UserProcessorTime.TotalMilliseconds; qpc = [Diagnostics.Stopwatch]::GetTimestamp() }
}

function Wait-Until([long]$qpc) {
  while ([Diagnostics.Stopwatch]::GetTimestamp() -lt $qpc) { Start-Sleep -Milliseconds 10 }
}

function Invoke-Steady {
  $quiet = Wait-Quiet
  $freq = [Diagnostics.Stopwatch]::Frequency
  $t0 = [Diagnostics.Stopwatch]::GetTimestamp()
  $process = [Diagnostics.Process]::Start((New-Start))
  try {
    # measure.ps1 sleeps Settle seconds after Process.Start and then reads once; this does the same.
    Wait-Until ($t0 + [long]($cfg.settleSeconds * $freq))
    if ($process.HasExited) { return @{ mode = 'steady'; exited = $true; exitCode = $process.ExitCode } }
    $first = Read-Memory $process.Id
    $cpu0 = Read-Cpu $process
    $windows = @([W]::Find([uint32]$process.Id))
    $modules = @($process.Modules | ForEach-Object { @{ path = $_.FileName; bytes = (Get-Item -LiteralPath $_.FileName).Length } })
    $children = @(Get-CimInstance Win32_Process -Filter "ParentProcessId = $($process.Id)" | ForEach-Object { "$($_.Name)#$($_.ProcessId)" })
    Wait-Until ($cpu0.qpc + [long]($cfg.idleSeconds * $freq))
    $cpu1 = Read-Cpu $process
    $last = Read-Memory $process.Id
    return @{
      mode = 'steady'; exited = $false; pid = $process.Id; t0Qpc = $t0; qpcFrequency = $freq; systemCpuBeforePercent = $quiet
      first = $first; last = $last; windows = $windows; modules = $modules; children = $children
      idle = @{ cpuMs = $cpu1.totalMs - $cpu0.totalMs; userMs = $cpu1.userMs - $cpu0.userMs; qpcStart = $cpu0.qpc; qpcEnd = $cpu1.qpc }
    }
  } finally { Stop-App $process }
}

function Invoke-Launch {
  $quiet = Wait-Quiet
  $freq = [Diagnostics.Stopwatch]::Frequency
  $psi = New-Start
  $t0 = [Diagnostics.Stopwatch]::GetTimestamp()
  $process = [Diagnostics.Process]::Start($psi)
  try {
    Start-Sleep -Milliseconds ([int]($cfg.seconds * 1000))
    return @{ mode = 'launch'; pid = $process.Id; t0Qpc = $t0; qpcFrequency = $freq; systemCpuBeforePercent = $quiet; exited = $process.HasExited }
  } finally { Stop-App $process }
}

function Add-PixelSampler {
Add-Type @"
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
public static class P {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc p, IntPtr l);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr h, ref POINT p);
  [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(POINT p);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, uint flags);

  static IntPtr Largest(uint pid) {
    IntPtr best = IntPtr.Zero; long area = 0;
    EnumWindows((h, l) => {
      uint p; GetWindowThreadProcessId(h, out p);
      if (p != pid || !IsWindowVisible(h)) return true;
      RECT c; GetClientRect(h, out c);
      long a = (long)(c.R - c.L) * (c.B - c.T);
      if (a > area) { area = a; best = h; }
      return true;
    }, IntPtr.Zero);
    return best;
  }

  [DllImport("user32.dll")] static extern IntPtr GetDC(IntPtr h);
  [DllImport("gdi32.dll")] static extern IntPtr CreateCompatibleDC(IntPtr dc);
  [DllImport("gdi32.dll")] static extern IntPtr CreateDIBSection(IntPtr dc, ref BITMAPINFO bi, uint usage, out IntPtr bits, IntPtr section, uint offset);
  [DllImport("gdi32.dll")] static extern IntPtr SelectObject(IntPtr dc, IntPtr obj);
  [DllImport("gdi32.dll")] static extern bool BitBlt(IntPtr dst, int x, int y, int w, int h, IntPtr src, int sx, int sy, uint rop);
  [StructLayout(LayoutKind.Sequential)] public struct BITMAPINFO { public int Size, Width, Height; public short Planes, BitCount; public int Compression, SizeImage, XPels, YPels, ClrUsed, ClrImportant; }

  static IntPtr screen = IntPtr.Zero, memory = IntPtr.Zero, bitmap = IntPtr.Zero, bits = IntPtr.Zero;
  static int bw = 0, bh = 0;

  // Plain BitBlt from the screen DC: no cursor is drawn into it. The memory DC and DIB are reused across samples.
  static int[] Grab(int x, int y, int w, int h) {
    if (screen == IntPtr.Zero) { screen = GetDC(IntPtr.Zero); memory = CreateCompatibleDC(screen); }
    if (bitmap == IntPtr.Zero || bw != w || bh != h) {
      var bi = new BITMAPINFO { Size = 40, Width = w, Height = -h, Planes = 1, BitCount = 32 };
      bitmap = CreateDIBSection(screen, ref bi, 0, out bits, IntPtr.Zero, 0);
      SelectObject(memory, bitmap); bw = w; bh = h;
    }
    BitBlt(memory, 0, 0, w, h, screen, x, y, 0x00CC0020);
    var px = new int[w * h];
    Marshal.Copy(bits, px, 0, px.Length);
    return px;
  }
  static bool Near(int argb, int rgb, int tol) {
    int r = (argb >> 16) & 255, g = (argb >> 8) & 255, b = argb & 255;
    return Math.Abs(r - ((rgb >> 16) & 255)) <= tol && Math.Abs(g - ((rgb >> 8) & 255)) <= tol && Math.Abs(b - (rgb & 255)) <= tol;
  }

  // Samples back to back until the label shows. Region is in points, relative to the client centre.
  public static string Wait(uint pid, int bg, int text, double dx0, double dy0, double dx1, double dy1, long timeoutTicks) {
    long freq = Stopwatch.Frequency, start = Stopwatch.GetTimestamp(), hit = 0, firstVisible = 0, prev = 0;
    int samples = 0, occluded = 0, flash = 0, cw = 0, ch = 0; uint dpi = 0; var gaps = new List<double>();
    IntPtr hwnd = IntPtr.Zero; int matched = 0; bool bgOk = false;
    while (Stopwatch.GetTimestamp() - start < timeoutTicks) {
      long now = Stopwatch.GetTimestamp();
      if (hwnd == IntPtr.Zero || !IsWindowVisible(hwnd)) { hwnd = Largest(pid); if (hwnd == IntPtr.Zero) continue; }
      if (IsIconic(hwnd)) continue;
      RECT c; GetClientRect(hwnd, out c);
      cw = c.R - c.L; ch = c.B - c.T; dpi = GetDpiForWindow(hwnd);
      if (cw < 8 || ch < 8) continue;
      double s = dpi / 96.0;
      var o = new POINT { X = 0, Y = 0 }; ClientToScreen(hwnd, ref o);
      int rx = o.X + (int)Math.Round(cw / 2.0 + dx0 * s), ry = o.Y + (int)Math.Round(ch / 2.0 + dy0 * s);
      int rw = Math.Max(1, (int)Math.Round((dx1 - dx0) * s)), rh = Math.Max(1, (int)Math.Round((dy1 - dy0) * s));
      var centre = new POINT { X = rx + rw / 2, Y = ry + rh / 2 };
      uint owner; GetWindowThreadProcessId(GetAncestor(WindowFromPoint(centre), 2), out owner);
      if (owner != pid) { occluded++; continue; }
      if (firstVisible == 0) firstVisible = now;
      var region = Grab(rx, ry, rw, rh);
      matched = 0;
      int blankCount = 0;
      foreach (int px in region) { if (Near(px, text, 40)) matched++; if (Near(px, 0xFFFFFF, 8) || Near(px, 0x000000, 8)) blankCount++; }
      // A visible window whose label region is almost all pure white or pure black is a flash. The label's own
      // colour is near white, so "is not the background" cannot be the test: a white window would match it.
      if (blankCount >= region.Length * 0.9) flash++;
      bgOk = false;
      if (matched >= 25) { var corner = Grab(o.X + 4, o.Y + 4, 1, 1); bgOk = Near(corner[0], bg, 6); }
      samples++;
      if (prev != 0) gaps.Add((now - prev) * 1000.0 / freq);
      prev = now;
      if (bgOk && matched >= 25) { hit = now; break; }
    }
    gaps.Sort();
    double med = gaps.Count == 0 ? -1 : gaps[gaps.Count / 2], max = gaps.Count == 0 ? -1 : gaps[gaps.Count - 1];
    return string.Format(System.Globalization.CultureInfo.InvariantCulture,
      "{{\"hitQpc\":{0},\"firstVisibleQpc\":{1},\"samples\":{2},\"occluded\":{3},\"flash\":{11},\"gapMedianMs\":{4:F3},\"gapMaxMs\":{5:F3},\"clientW\":{6},\"clientH\":{7},\"dpi\":{8},\"lastMatched\":{9},\"lastBgOk\":{10}}}",
      hit, firstVisible, samples, occluded, med, max, cw, ch, dpi, matched, bgOk ? "true" : "false", flash);
  }
}
"@
}

function Invoke-Pixels {
  Add-PixelSampler
  $quiet = Wait-Quiet
  $freq = [Diagnostics.Stopwatch]::Frequency
  $psi = New-Start
  $t0 = [Diagnostics.Stopwatch]::GetTimestamp()
  $process = [Diagnostics.Process]::Start($psi)
  try {
    $region = $cfg.pixelRegion
    $json = [P]::Wait([uint32]$process.Id, [int]$cfg.pixelBg, [int]$cfg.pixelText, [double]$region[0], [double]$region[1], [double]$region[2], [double]$region[3], [long]($cfg.seconds * $freq))
    $sample = $json | ConvertFrom-Json
    return @{ mode = 'pixels'; pid = $process.Id; t0Qpc = $t0; qpcFrequency = $freq; systemCpuBeforePercent = $quiet; exited = $process.HasExited; sample = $sample }
  } finally { Stop-App $process }
}
function Invoke-Probe {
  $psi = New-Start
  $psi.RedirectStandardOutput = $true; $psi.RedirectStandardError = $true
  $process = [Diagnostics.Process]::Start($psi)
  $out = $process.StandardOutput.ReadToEndAsync(); $err = $process.StandardError.ReadToEndAsync()
  try { Start-Sleep -Milliseconds ([int]($cfg.seconds * 1000)) } finally { Stop-App $process }
  $out.Wait(3000) | Out-Null; $err.Wait(3000) | Out-Null
  return @{ mode = 'probe'; pid = $process.Id; output = ($out.Result + "`n" + $err.Result) }
}

$result = switch ($cfg.mode) { 'steady' { Invoke-Steady } 'launch' { Invoke-Launch } 'probe' { Invoke-Probe } 'pixels' { Invoke-Pixels } default { throw "unknown mode $($cfg.mode)" } }
Write-Output ('BENCH-JSON ' + ($result | ConvertTo-Json -Depth 6 -Compress))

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
    threads = [int]$c.ThreadCount; handles = [int]$c.HandleCount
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

function Invoke-Probe {
  $psi = New-Start
  $psi.RedirectStandardOutput = $true; $psi.RedirectStandardError = $true
  $process = [Diagnostics.Process]::Start($psi)
  $out = $process.StandardOutput.ReadToEndAsync(); $err = $process.StandardError.ReadToEndAsync()
  try { Start-Sleep -Milliseconds ([int]($cfg.seconds * 1000)) } finally { Stop-App $process }
  $out.Wait(3000) | Out-Null; $err.Wait(3000) | Out-Null
  return @{ mode = 'probe'; pid = $process.Id; output = ($out.Result + "`n" + $err.Result) }
}

$result = switch ($cfg.mode) { 'steady' { Invoke-Steady } 'launch' { Invoke-Launch } 'probe' { Invoke-Probe } default { throw "unknown mode $($cfg.mode)" } }
Write-Output ('BENCH-JSON ' + ($result | ConvertTo-Json -Depth 6 -Compress))

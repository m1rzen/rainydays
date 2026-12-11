// A Windows job counts descendants even after intermediate parents exit. Keep the
// job handle in this monitor, outside the job, and attach the gated launcher first.
export const windowsJob = String.raw`
$ErrorActionPreference = 'Stop'
$dir = $env:CODING_EVAL_CAPTURE_DIR
[Environment]::SetEnvironmentVariable('CODING_EVAL_CAPTURE_DIR', $null)
$config = Get-Content -LiteralPath (Join-Path $dir 'command.json') -Raw -Encoding UTF8 | ConvertFrom-Json
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;
public sealed class CaptureJob : IDisposable {
  [StructLayout(LayoutKind.Sequential)] struct Basic {
    public long ProcessTime, JobTime; public uint Flags; public UIntPtr Min, Max;
    public uint Processes; public UIntPtr Affinity; public uint Priority, Scheduling;
  }
  [StructLayout(LayoutKind.Sequential)] struct Limits {
    public Basic Basic; public ulong ReadOps, WriteOps, OtherOps, ReadBytes, WriteBytes, OtherBytes;
    public UIntPtr ProcessMemory, JobMemory, PeakProcess, PeakJob;
  }
  [StructLayout(LayoutKind.Sequential)] struct Accounting {
    public long User, Kernel, PeriodUser, PeriodKernel; public uint Faults, Total, Active, Terminated;
  }
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern IntPtr CreateJobObject(IntPtr attr, string name);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool SetInformationJobObject(IntPtr job, int kind, ref Limits limits, int size);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool QueryInformationJobObject(IntPtr job, int kind, out Accounting value, int size, IntPtr length);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool TerminateJobObject(IntPtr job, uint code);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
  IntPtr handle;
  public CaptureJob() {
    handle = CreateJobObject(IntPtr.Zero, null);
    if (handle == IntPtr.Zero) throw new Win32Exception();
    var limits = new Limits(); limits.Basic.Flags = 0x2000;
    if (!SetInformationJobObject(handle, 9, ref limits, Marshal.SizeOf(typeof(Limits)))) { var error = new Win32Exception(); Dispose(); throw error; }
  }
  public void Attach(Process process) {
    if (!AssignProcessToJobObject(handle, process.Handle)) throw new Win32Exception();
  }
  public uint Active() {
    Accounting a;
    if (!QueryInformationJobObject(handle, 1, out a, Marshal.SizeOf(typeof(Accounting)), IntPtr.Zero)) throw new Win32Exception();
    return a.Active;
  }
  public void Stop() { if (!TerminateJobObject(handle, 1)) throw new Win32Exception(); }
  public void Dispose() { if (handle != IntPtr.Zero) { CloseHandle(handle); handle = IntPtr.Zero; } }
}
'@
$job = New-Object CaptureJob
$gate = $null
$attached = $false
$result = @{status=$null; errorCode=$null; message=$null}
try {
  $start = New-Object Diagnostics.ProcessStartInfo
  $start.FileName = $config.node
  $start.Arguments = '"' + $config.moduleFile + '" --payload "' + $dir + '"'
  $start.UseShellExecute = $false
  $start.CreateNoWindow = $true
  $gate = [Diagnostics.Process]::Start($start)
  $job.Attach($gate)
  $attached = $true
  [IO.File]::WriteAllText((Join-Path $dir 'ready'), '1')
  $clock = [Diagnostics.Stopwatch]::StartNew()
  $stdout = New-Object IO.FileInfo((Join-Path $dir 'stdout'))
  $stderr = New-Object IO.FileInfo((Join-Path $dir 'stderr'))
  while ($true) {
    $stdout.Refresh()
    $stderr.Refresh()
    $active = $job.Active()
    if ($stdout.Length + $stderr.Length -gt $config.maxOutputBytes) { $result.errorCode = 'ENOBUFS' }
    elseif ($active -eq 0) { break }
    elseif ($clock.ElapsedMilliseconds -ge $config.timeout) { $result.errorCode = 'ETIMEDOUT' }
    if ($result.errorCode) {
      if ($active -gt 0) {
        if ($result.errorCode -eq 'ETIMEDOUT' -and !$gate.HasExited) {
          $killer = Join-Path ([Environment]::SystemDirectory) 'taskkill.exe'
          & $killer /PID $gate.Id /T /F *> $null
          if ($LASTEXITCODE -ne 0 -and !$gate.HasExited) { throw "taskkill /T /F failed for evaluation child $($gate.Id) (exit $LASTEXITCODE)" }
        }
        # The original PID can be gone. Job membership still identifies the exact survivors.
        $job.Stop()
        while ($job.Active() -gt 0) { Start-Sleep -Milliseconds 10 }
      }
      break
    }
    Start-Sleep -Milliseconds 15
  }
  if (!$result.errorCode) {
    $result = Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $dir 'payload.json') | ConvertFrom-Json
  }
} catch {
  $result = @{status=$null; errorCode='ECLEANUP'; message=$_.Exception.Message}
} finally {
  if (!$attached -and $gate -and !$gate.HasExited) { $gate.Kill() }
  $job.Dispose()
  if ($gate) { $gate.Dispose() }
}
[IO.File]::WriteAllText((Join-Path $dir 'receipt.json'), ($result | ConvertTo-Json -Compress))
`;

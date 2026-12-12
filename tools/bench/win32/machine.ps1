$os = Get-CimInstance Win32_OperatingSystem
$gpus = @(Get-CimInstance Win32_VideoController | ForEach-Object { @{ name = $_.Name; driver = $_.DriverVersion; mode = "$($_.CurrentHorizontalResolution)x$($_.CurrentVerticalResolution)@$($_.CurrentRefreshRate)" } })
$result = @{
  os = "$($os.Caption) build $($os.BuildNumber)"
  cpu = (Get-CimInstance Win32_Processor | Select-Object -First 1).Name
  memoryGb = [math]::Round($os.TotalVisibleMemorySize / 1MB, 1)
  powerPlan = ((powercfg /getactivescheme) -join ' ').Trim()
  gpus = $gpus
}
Write-Output ('BENCH-JSON ' + ($result | ConvertTo-Json -Depth 5 -Compress))

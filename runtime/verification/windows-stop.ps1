# Run from a trusted checkout on an assigned native Windows 10/11 test user.
$ErrorActionPreference = 'Stop'
if ([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT) {
    throw 'Run this check natively on Windows.'
}
Push-Location (Join-Path $PSScriptRoot '..')
try {
    $target = (go env GOOS)
    if ($LASTEXITCODE -ne 0 -or $target -ne 'windows') { throw 'Use a native Windows Go toolchain targeting Windows.' }
    go version
    Get-CimInstance Win32_OperatingSystem | Select-Object Caption, Version, BuildNumber, OSArchitecture
    go test -v -count=1 -timeout 90s -run '^TestWindowsJobOwnedStop$' ./execution
    if ($LASTEXITCODE -ne 0) { throw 'Windows owned-job stop verification failed.' }
} finally {
    Pop-Location
}

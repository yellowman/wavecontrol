# Install a source checkout or a prebuilt Windows package for the current user.
[CmdletBinding()]
param([switch]$FilesOnly)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 3.0
$Root = Join-Path $env:LOCALAPPDATA 'WaveControl'
$App = Join-Path $Root 'app'
$Config = Join-Path $Root 'wavecontrol.env'
$Launcher = Join-Path $Root 'start-wavecontrol.bat'

function New-RandomKey([int]$Length) {
    $Bytes = New-Object byte[] $Length
    $Generator = [Security.Cryptography.RandomNumberGenerator]::Create()
    try {
        $Generator.GetBytes($Bytes)
        return [Convert]::ToBase64String($Bytes)
    } finally { $Generator.Dispose() }
}

function Initialize-LocalDatabase {
    # A new data key is only appropriate for a new, empty database.
    $Secret = Read-Host 'PostgreSQL password for wavecontrol' -AsSecureString
    $Password = [Net.NetworkCredential]::new('', $Secret).Password
    if (!$Password) { throw 'Database password required.' }
    $Admin = Read-Host 'First WaveControl administrator name'
    $AdminSecret = Read-Host 'New WaveControl administrator password' -AsSecureString
    $AdminPassword = [Net.NetworkCredential]::new('', $AdminSecret).Password
    if (!$Admin.Trim() -or !$AdminPassword) { throw 'Administrator name and password required.' }
    $Confirmation = Read-Host 'Confirm administrator password' -AsSecureString
    if ($AdminPassword -cne [Net.NetworkCredential]::new('', $Confirmation).Password) { throw 'Passwords do not match.' }
    $env:WAVECONTROL_DSN = 'postgres://wavecontrol:' + [Uri]::EscapeDataString($Password) + '@127.0.0.1:5432/wavecontrol?sslmode=disable'
    $env:WAVECONTROL_JWT_SECRET = New-RandomKey 48
    $env:WAVECONTROL_DATA_KEY = New-RandomKey 32
    $Lines = @("WAVECONTROL_DSN=$env:WAVECONTROL_DSN", "WAVECONTROL_JWT_SECRET=$env:WAVECONTROL_JWT_SECRET", "WAVECONTROL_DATA_KEY=$env:WAVECONTROL_DATA_KEY")
    $Temp = Join-Path $Root ([guid]::NewGuid().ToString())
    [IO.File]::WriteAllLines($Temp, [string[]]$Lines)
    $Initialized = $false
    try {
        $env:WAVECONTROL_BOOTSTRAP_USERNAME = $Admin
        $env:WAVECONTROL_BOOTSTRAP_PASSWORD = $AdminPassword
        & (Join-Path $App 'wavecontrol.exe') -init-db -workdir $App
        if ($LASTEXITCODE -ne 0) { throw 'Database initialization failed.' }
        $Initialized = $true
        [IO.File]::Move($Temp, $Config)
    } finally {
        $env:WAVECONTROL_BOOTSTRAP_USERNAME = $null
        $env:WAVECONTROL_BOOTSTRAP_PASSWORD = $null
        if (Test-Path -LiteralPath $Temp) {
            if ($Initialized) { Write-Warning "Keep the generated configuration at $Temp and move it to $Config." }
            else { Remove-Item -LiteralPath $Temp }
        }
    }
}

function Install-Application([string]$Package) {
    $Expected = ((Get-Content -LiteralPath (Join-Path $Package 'wavecontrol.exe.sha256') -Raw) -split '\s+')[0]
    $Actual = (Get-FileHash -LiteralPath (Join-Path $Package 'wavecontrol.exe') -Algorithm SHA256).Hash
    if ($Expected -ne $Actual) { throw 'Executable checksum mismatch.' }
    $Stage = Join-Path $Root ([guid]::NewGuid().ToString())
    $Old = Join-Path $Root ([guid]::NewGuid().ToString())
    [void][IO.Directory]::CreateDirectory($Stage)
    try {
        foreach ($Name in @('wavecontrol.exe','web','migrations','schema.sql','wavecontrol.env.example',
                'run-wavecontrol.ps1','WINDOWS_HOST.md','README.md','ALERTING.md','SYSMON_WEB_ALERTER.md')) {
            Copy-Item -LiteralPath (Join-Path $Package $Name) -Destination $Stage -Recurse
        }
        if (!(Test-Path -LiteralPath (Join-Path $Stage 'web\index.html') -PathType Leaf)) { throw 'Missing UI assets.' }
        if (Test-Path -LiteralPath $App) {
            if (!(Test-Path -LiteralPath (Join-Path $App '.wavecontrol-install'))) { throw "Unmanaged directory at $App" }
            if (Get-Process -Name wavecontrol -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq (Join-Path $App 'wavecontrol.exe') }) {
                throw 'Stop WaveControl before updating.'
            }
            [IO.Directory]::Move($App, $Old)
        }
        try {
            [IO.File]::WriteAllText((Join-Path $Stage '.wavecontrol-install'), $Actual)
            [IO.Directory]::Move($Stage, $App)
        } catch {
            if (Test-Path -LiteralPath $Old) { [IO.Directory]::Move($Old, $App) }
            throw
        }
        Copy-Item -LiteralPath (Join-Path $Package 'start-wavecontrol.bat') -Destination $Launcher -Force
        if (Test-Path -LiteralPath $Old) { Remove-Item -LiteralPath $Old -Recurse -Force }
    } finally {
        if (Test-Path -LiteralPath $Stage) { Remove-Item -LiteralPath $Stage -Recurse -Force }
    }
}

if (!(Test-Path -LiteralPath $Root)) {
    [void][IO.Directory]::CreateDirectory($Root)
    $Sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    & "$env:SystemRoot\System32\icacls.exe" $Root /inheritance:r /grant:r ("*{0}:(OI)(CI)F" -f $Sid) '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F'
    if ($LASTEXITCODE -ne 0) { throw 'Could not set private installation permissions.' }
}
foreach ($Name in @('firmware','backups')) {
    [void][IO.Directory]::CreateDirectory((Join-Path $Root $Name))
}
if (Test-Path -LiteralPath (Join-Path $PSScriptRoot 'build.ps1')) {
    $Build = Join-Path $Root ([guid]::NewGuid().ToString())
    $Arch = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64' -or $env:PROCESSOR_ARCHITEW6432 -eq 'ARM64') { 'arm64' } else { 'amd64' }
    try {
        & (Join-Path $PSScriptRoot 'build.ps1') -Architecture $Arch -OutputDirectory $Build
        Install-Application $Build
    } finally {
        if (Test-Path -LiteralPath $Build) { Remove-Item -LiteralPath $Build -Recurse -Force }
    }
} else {
    Install-Application $PSScriptRoot
}
Write-Host "Installed in $Root"
Write-Host "Start with $Launcher"
if ($FilesOnly) { return }

if (!(Test-Path -LiteralPath $Config)) {
    Write-Host 'Quick setup requires an empty local PostgreSQL database named wavecontrol owned by the wavecontrol role.'
    $Choice = Read-Host 'Initialize this database now? [y/N]'
    if ($Choice -eq 'y') {
        Initialize-LocalDatabase
    } else {
        Write-Host "For an existing database, restore the original wavecontrol.env to $Root."
        Write-Host "For manual configuration, use $App\wavecontrol.env.example and $App\WINDOWS_HOST.md."
        return
    }
}
if ((Read-Host 'Start WaveControl now? [Y/n]') -ne 'n') {
    & (Join-Path $App 'run-wavecontrol.ps1') -WorkDirectory $Root
    exit $LASTEXITCODE
}

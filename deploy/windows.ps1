#Requires -Version 5.1
# Run from a verified, extracted release as the user who owns the HC session.
[CmdletBinding()]
param(
    [Parameter(Position=0)]
    [ValidateSet('Install','Start','Stop','Restart','Status','Rollback','EnableStartup','DisableStartup')]
    [string]$Action='Status',
    [switch]$StartAtLogon,
    [ValidatePattern('^[a-fA-F0-9]{64}$')]
    [string]$ExpectedActive
)
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
[Console]::OutputEncoding=[System.Text.Encoding]::UTF8
if ($env:OS -ne 'Windows_NT') { throw 'Windows is required.' }
$who=[Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
if ($Action -ne 'Status' -and $who.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'Use a regular, non-elevated PowerShell window for Amber Web.'
}
if ($StartAtLogon -and $Action -ne 'Install') { throw 'Use -StartAtLogon only with Install.' }
$app=Join-Path $env:LOCALAPPDATA 'Programs\AmberWeb'
$manager=Join-Path $app 'windows.ps1'
$binRoot=Join-Path $app 'versions'
$config=Join-Path $env:APPDATA 'Amber Web\amber-web.toml'
$startup=Join-Path ([Environment]::GetFolderPath('Startup')) 'Amber Web.lnk'
$active=Join-Path $app 'active.txt'
$previous=Join-Path $app 'previous.txt'
$log=Join-Path $app 'server.log'

function Read-Version([string]$pointer) {
    if (!(Test-Path -LiteralPath $pointer -PathType Leaf)) { return }
    $v=(Get-Content -LiteralPath $pointer -Raw).Trim()
    if ($v -notmatch '^[a-fA-F0-9]{64}$') { throw "Invalid version pointer $pointer" }
    return $v
}
function Get-Binary([string]$version) {
    if (!$version) { throw 'No installed version. Extract the archive and run windows.ps1 Install.' }
    return Join-Path $binRoot "$version\amber-web.exe"
}
function Write-Version([string]$pointer,[string]$version) {
    $tmp=$pointer+'.'+[guid]::NewGuid().ToString('N')
    [IO.File]::WriteAllText($tmp,$version,[Text.Encoding]::ASCII)
    if ([IO.File]::Exists($pointer)) {
        [IO.File]::Replace($tmp,$pointer,($tmp+'.old'))
        [IO.File]::Delete($tmp+'.old')
    }
    else { [IO.File]::Move($tmp,$pointer) }
}
function Get-AmberProcess([string]$bin) {
    Get-Process -Name 'amber-web' -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $bin }
}
function Stop-Amber([string]$bin) {
    foreach ($p in @(Get-AmberProcess $bin)) {
        $p.Kill()
        if (!$p.WaitForExit(10000)) { throw "Could not stop Amber Web $($p.Id)" }
    }
}
function Test-Config([string]$bin) {
    $raw=& $bin --config $config --check-config
    if ($LASTEXITCODE -ne 0) { throw "Check HC and $config" }
    return ($raw | ConvertFrom-Json)
}
function Start-Amber([string]$bin) {
    if (Get-AmberProcess $bin) { return }
    $settings=Test-Config $bin
    if ($settings.local.ready -or $settings.netbird.ready) {
        throw 'Another Amber Web is using the configured listener. Check Status and the port.'
    }
    $p=Start-Process -FilePath $bin -WorkingDirectory $app -WindowStyle Hidden -PassThru -ArgumentList ('--config "' + $config + '"') -RedirectStandardOutput (Join-Path $app 'server.out') -RedirectStandardError $log
    try {
        for ($i=0; $i -lt 50; $i++) {
            if ($p.WaitForExit(300)) { throw "Amber Web exited. Check $log" }
            $ready=Test-Config $bin
            if ($ready.local.ready) {
                $base=$ready.local.url.TrimEnd('/')
                $web=Invoke-RestMethod "$base/version.json" -TimeoutSec 5
                $exe=& $bin --version-json | ConvertFrom-Json
                if ($web.assets -ne $exe.assets -or $web.commit -ne $exe.commit -or $web.build -ne $exe.build) {
                    throw 'The local listener returned a different build.'
                }
                $null=Invoke-RestMethod "$base/api" -Method Post -Headers @{Origin=$base} -ContentType 'application/json' -Body '{"op":"list"}' -TimeoutSec 15
                return
            }
            if (!$ready.local -and $ready.netbird.ready) { return }
        }
        throw "No configured listener became ready. Check $log"
    } catch {
        if (!$p.HasExited) { $p.Kill(); $null=$p.WaitForExit(10000) }
        throw
    }
}
function Set-Startup([bool]$enabled) {
    $shell=New-Object -ComObject WScript.Shell
    $link=$shell.CreateShortcut($startup)
    if ((Test-Path -LiteralPath $startup) -and !$link.Arguments.Contains($manager)) {
        throw "An unrelated startup item already exists at $startup"
    }
    if (!$enabled) {
        if (Test-Path -LiteralPath $startup) { Remove-Item -LiteralPath $startup }
        return
    }
    $link.TargetPath=Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    $link.Arguments='-NoProfile -NonInteractive -WindowStyle Hidden -File "'+$manager+'" Start'
    $link.WorkingDirectory=$app
    $link.Description='Start Amber Web for this user'
    $link.Save()
}

function Switch-Version([string]$old,[string]$next) {
    $target=Get-Binary $next
    if ((Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash -ne $next) {
        throw "Unexpected binary digest for $target"
    }
    $null=Test-Config $target
    if ($old -eq $next) { Start-Amber $target; return }
    $wasRunning=$false
    if ($old) {
        $before=Get-Binary $old
        $wasRunning=[bool](Get-AmberProcess $before)
        Stop-Amber $before
    }
    try {
        Start-Amber $target
        if ($old) { Write-Version $previous $old }
        Write-Version $active $next
    } catch {
        Stop-Amber $target
        if ($wasRunning) { Start-Amber $before }
        throw
    }
}

if ($Action -eq 'Install') {
    $source=Join-Path $PSScriptRoot 'amber-web.exe'
    if (!(Test-Path -LiteralPath $source -PathType Leaf)) { throw 'Run Install from the extracted Windows release.' }
    $null=New-Item -ItemType Directory -Path $binRoot -Force
}
if (!(Test-Path -LiteralPath $app -PathType Container)) { throw 'Amber Web is not installed for this account.' }
$lease=[IO.File]::Open((Join-Path $app 'manager.lock'),'OpenOrCreate','ReadWrite','None')
try {
    $current=Read-Version $active
    if ($ExpectedActive -and ($Action -ne 'Install' -or $current -ne $ExpectedActive)) {
        throw 'The active Amber Web version changed before this upgrade.'
    }
    if ($Action -eq 'Install') {
        $next=(Get-FileHash -LiteralPath $source -Algorithm SHA256).Hash
        $out=Join-Path $binRoot $next
        $null=New-Item -ItemType Directory -Path $out -Force
        $bin=Get-Binary $next
        if (!(Test-Path -LiteralPath $bin)) { Copy-Item -LiteralPath $source -Destination $bin }
        if ((Get-FileHash -LiteralPath $bin -Algorithm SHA256).Hash -ne $next) { throw 'Binary copy failed.' }
        foreach ($item in @('licenses','amber-web.example.toml','README.md')) {
            Copy-Item -LiteralPath (Join-Path $PSScriptRoot $item) -Destination $out -Recurse -Force
        }
        if (!(Test-Path -LiteralPath $config)) {
            $null=& $bin --config $config --init-config
            if ($LASTEXITCODE -ne 0) { throw "Unable to create $config" }
        }
        Switch-Version $current $next
        Copy-Item -LiteralPath $PSCommandPath -Destination $manager -Force
        if ($StartAtLogon) { Set-Startup $true }
    } else {
        $bin=Get-Binary $current
        switch ($Action) {
            'Stop' { Stop-Amber $bin; Write-Output 'Amber Web stopped. HC sessions are unchanged.'; return }
            'Start' { Start-Amber $bin }
            'Restart' { $null=Test-Config $bin; Stop-Amber $bin; Start-Amber $bin }
            'Rollback' { Switch-Version $current (Read-Version $previous) }
            'EnableStartup' { Set-Startup $true }
            'DisableStartup' { Set-Startup $false }
        }
    }
    $bin=Get-Binary (Read-Version $active)
    $instance=Get-AmberProcess $bin
    $settings=Test-Config $bin
    [pscustomobject]@{
        version=(& $bin --version-json | ConvertFrom-Json)
        processId=$instance.Id
        desktopSession=$instance.SessionId
        startup=(Test-Path -LiteralPath $startup)
        config=$config
        session=$settings.session
        local=$settings.local
        netbird=$settings.netbird
        log=$log
    } | ConvertTo-Json -Depth 4
} finally {
    $lease.Dispose()
}

#Requires -Version 7
param([ValidateSet('present','preprod','test-all','proof-cards','clean','cards','cards-check','yaci-cards','yaci-app','yaci-present','shared','shared-setup','shared-preprod','shared-rehearse','shared-addresses','shared-proof','frontend','lace','yaci-ui','test','test-local','yaci','proof','build','scaffold-check')]
      [string]$Task = 'present')
$ErrorActionPreference = 'Stop'
$previousPath = $env:Path
Push-Location $PSScriptRoot
try {
    $paths = @($previousPath, (Join-Path $HOME '.aiken/bin'))
    if ($IsWindows -and $env:LOCALAPPDATA) {
        $tools = Join-Path $env:LOCALAPPDATA 'Kado/tools'
        $paths += @("$tools/Aiken-1.1.24", "$tools/just-1.59.0", "$tools/cardano-init-v0.5.0")
    }
    $env:Path = $paths -join [IO.Path]::PathSeparator
    if ($Task -in 'present','preprod') {
        $npm = if ($IsWindows) { 'npm.cmd' } else { 'npm' }
        & $npm run "launch:$Task"
    } else {
        just $Task
    }
    if ($LASTEXITCODE -ne 0) { throw "Cardo could not complete $Task." }
} finally {
    $env:Path = $previousPath
    Pop-Location
}

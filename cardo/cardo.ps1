#Requires -Version 7
param([ValidateSet('present','preprod','test-all','proof-cards','clean','cards','cards-check','yaci-cards','yaci-app','yaci-present','shared','shared-setup','shared-preprod','shared-rehearse','shared-addresses','shared-proof','frontend','lace','yaci-ui','test','test-local','yaci','proof','build','scaffold-check')]
      [string]$Task = 'present')
$ErrorActionPreference = 'Stop'
$previousPath = $env:Path
Push-Location $PSScriptRoot
try {
    $tools = Join-Path $env:LOCALAPPDATA 'Kado/tools'
    $env:Path = "$tools/Aiken-1.1.24;$tools/just-1.59.0;$tools/cardano-init-v0.5.0;$previousPath"
    just $Task
    if ($LASTEXITCODE -ne 0) { throw "Cardo could not complete $Task." }
} finally {
    $env:Path = $previousPath
    Pop-Location
}

#Requires -Version 7
param([ValidateSet('setup','serve','rehearse','addresses')][string]$Task='serve')
$ErrorActionPreference = 'Stop'
$dir = Join-Path $env:LOCALAPPDATA 'Kado/shared-preprod'
$vault = Join-Path $dir 'actors.dpapi'
$old = @($env:KADO_LAB_MERCHANT_KEY, $env:KADO_SHARED_SECOND_KEY, $env:KADO_SHARED_DEMO)
Push-Location $PSScriptRoot
try {
    New-Item -ItemType Directory -Path $dir -Force | Out-Null
    $lock = [IO.File]::Open((Join-Path $dir 'server.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
    if (!(Test-Path -LiteralPath $vault)) {
        if ($Task -notin @('setup','addresses')) { throw 'Prepare three test accounts with the addresses task.' }
        $keys = node --input-type=module -e "import {generatePrivateKey} from '@lucid-evolution/lucid'; console.log(Array.from({length:3},()=>generatePrivateKey()).join(','))"
        if ($LASTEXITCODE -ne 0 -or !$keys) { throw 'Could not create test accounts.' }
        $keys | ConvertTo-SecureString -AsPlainText -Force | ConvertFrom-SecureString | Set-Content -LiteralPath $vault -NoNewline
    }
    $protected = Get-Content -Raw -LiteralPath $vault | ConvertTo-SecureString
    $accounts = [Net.NetworkCredential]::new('', $protected).Password.Split(',')
    if ($accounts.Count -ne 3) { throw 'Invalid test account file.' }
    $env:KADO_LAB_MERCHANT_KEY = $accounts[0]
    $env:KADO_SHARED_SECOND_KEY = $accounts[1]
    $env:KADO_SHARED_DEMO = if ($Task -ne 'serve') { $accounts[2] } else { $null }
    Set-Location ../..
    if ($Task -eq 'serve') {
        node --env-file-if-exists=.env.local src/server.js --shared-preprod
    } elseif ($Task -eq 'rehearse') {
        node --env-file-if-exists=.env.local cardano/shared/flow.mjs preprod
    } else {
        node --env-file-if-exists=.env.local cardano/shared/setup.js $Task
    }
    if ($LASTEXITCODE -ne 0) { throw 'The Preprod step did not complete.' }
} finally {
    $env:KADO_LAB_MERCHANT_KEY, $env:KADO_SHARED_SECOND_KEY, $env:KADO_SHARED_DEMO = $old
    if ($lock) { $lock.Dispose() }
    Pop-Location
}

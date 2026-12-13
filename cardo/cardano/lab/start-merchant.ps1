#Requires -Version 7
$ErrorActionPreference = 'Stop'
$dir = Join-Path $env:LOCALAPPDATA 'Kado/preprod'
$vault = Join-Path $dir 'demo.dpapi'
$previous = $env:KADO_LAB_MERCHANT_KEY
Push-Location (Join-Path $PSScriptRoot '../..')
try {
    New-Item -ItemType Directory -Path $dir -Force | Out-Null
    $lock = [IO.File]::Open((Join-Path $dir 'demo.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
    if (!$previous -and (Test-Path -LiteralPath $vault)) {
        $protected = Get-Content -Raw -LiteralPath $vault | ConvertTo-SecureString
        $env:KADO_LAB_MERCHANT_KEY = [Net.NetworkCredential]::new('', $protected).Password.Split(',')[1]
        if (!$env:KADO_LAB_MERCHANT_KEY) { throw 'Test merchant key missing.' }
    }
    node --env-file-if-exists=.env.local src/server.js --lab --lace
    if ($LASTEXITCODE -ne 0) { throw 'Could not start the test merchant.' }
} finally {
    $env:KADO_LAB_MERCHANT_KEY = $previous
    if ($lock) { $lock.Dispose() }
    Pop-Location
}

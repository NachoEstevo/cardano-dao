param([ValidateSet('status','fund','settle','collect','reclaim','cancel')][string]$Action = 'status')
$ErrorActionPreference = 'Stop'
if (!$IsWindows) { throw 'These test keys require PowerShell 7 on Windows with DPAPI.' }
$dir = Join-Path $env:LOCALAPPDATA 'Kado/preprod'
$file = Join-Path $dir 'demo.dpapi'
$lock = $null
Push-Location $PSScriptRoot
try {
  New-Item -ItemType Directory -Path $dir -Force | Out-Null
  # Keep the plan exclusive across processes, including the first wallet creation.
  $lock = [IO.File]::Open((Join-Path $dir 'demo.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
  if (!(Test-Path -LiteralPath $file)) {
    if ($Action -ne 'status') { throw 'Create the test wallet with status first.' }
    if (Test-Path -LiteralPath (Join-Path $dir 'reserve.json')) { throw 'The existing plan keys are missing.' }
    $fresh = node --input-type=module -e "import {generatePrivateKey} from '@lucid-evolution/lucid';console.log([generatePrivateKey(),generatePrivateKey()].join(','))"
    if ($LASTEXITCODE -ne 0 -or !$fresh) { throw 'Could not generate the test keys.' }
    $fresh | ConvertTo-SecureString -AsPlainText -Force | ConvertFrom-SecureString | Set-Content -LiteralPath $file -NoNewline
  }
  $protected = Get-Content -Raw -LiteralPath $file | ConvertTo-SecureString
  [Net.NetworkCredential]::new('', $protected).Password | node --env-file-if-exists=../.env.local preprod.js $Action
  if ($LASTEXITCODE -ne 0) { throw "Preprod action $Action did not complete." }
} finally {
  if ($lock) { $lock.Dispose() }
  Pop-Location
}

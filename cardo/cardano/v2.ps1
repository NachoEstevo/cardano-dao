param([ValidateSet('status','fund','settle','resume','collect','refund','recover','probe')][string]$Action='status',
  [ValidatePattern('^[a-f0-9]{64}$')][string]$WalletFunding)
$ErrorActionPreference = 'Stop'
if (!$IsWindows) { throw 'This test requires PowerShell 7 and DPAPI on Windows.' }
$dir = Join-Path $env:LOCALAPPDATA 'Kado/preprod'
$lock = $null
Push-Location $PSScriptRoot
try {
  if (!(Test-Path -LiteralPath (Join-Path $dir 'demo.dpapi'))) { throw 'Initialize the local wallet with ./cardano/preprod.ps1 status.' }
  $lock = [IO.File]::Open((Join-Path $dir 'demo.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
  $keys = Get-Content -Raw -LiteralPath (Join-Path $dir 'demo.dpapi') | ConvertTo-SecureString
  $cert = Join-Path $dir 'attestor.dpapi'
  if (!(Test-Path -LiteralPath $cert)) {
    if ((Test-Path -LiteralPath (Join-Path $dir 'committed.json')) -or (Get-ChildItem -LiteralPath $dir -Filter 'editor-*.json')) { throw 'Attestor key missing.' }
    $new = node --input-type=module -e "import {generatePrivateKey} from '@lucid-evolution/lucid';console.log(generatePrivateKey())"
    if ($LASTEXITCODE -ne 0 -or !$new) { throw 'Error creando certificador.' }
    $new | ConvertTo-SecureString -AsPlainText -Force | ConvertFrom-SecureString | Set-Content -LiteralPath $cert -NoNewline
  }
  $signer = Get-Content -Raw -LiteralPath $cert | ConvertTo-SecureString
  $pair = [Net.NetworkCredential]::new('', $keys).Password
  ($pair + ',' + [Net.NetworkCredential]::new('', $signer).Password) | node --env-file-if-exists=../.env.local v2.js $Action $WalletFunding
  if ($LASTEXITCODE -ne 0) { throw "Preprod V2 action $Action did not complete." }
} finally {
  if ($lock) { $lock.Dispose() }
  Pop-Location
}

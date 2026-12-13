param([Parameter(Mandatory)][ValidateSet('run','recover')][string]$Action)
$ErrorActionPreference = 'Stop'
$dir = Join-Path $env:LOCALAPPDATA 'Kado/preprod'
$lock = [IO.File]::Open((Join-Path $dir 'demo.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
try {
  $protected = Get-Content -Raw -LiteralPath (Join-Path $dir 'demo.dpapi') | ConvertTo-SecureString
  [Net.NetworkCredential]::new('', $protected).Password | node "$PSScriptRoot/preprod.js" $Action
  if ($LASTEXITCODE -ne 0) { throw 'Interrupted exercise. Review the record before continuing.' }
} finally {
  $lock.Dispose()
}

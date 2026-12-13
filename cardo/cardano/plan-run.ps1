param(
  [Parameter(Mandatory)][string]$Plan,
  [Parameter(Mandatory)][ValidateRange(2,6)][int]$Cycle
)
$ErrorActionPreference = 'Stop'
if (!$IsWindows) { throw 'This test requires PowerShell 7 and DPAPI on Windows.' }
$receipt = (Resolve-Path -LiteralPath $Plan).ProviderPath
$dir = Join-Path $env:LOCALAPPDATA 'Kado/preprod'
$lock = $null
Push-Location $PSScriptRoot
try {
  $lock = [IO.File]::Open((Join-Path $dir 'demo.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
  $keys = Get-Content -Raw -LiteralPath (Join-Path $dir 'demo.dpapi') | ConvertTo-SecureString
  $cert = Get-Content -Raw -LiteralPath (Join-Path $dir 'attestor.dpapi') | ConvertTo-SecureString
  $operator = [Net.NetworkCredential]::new('', $keys).Password.Split(',')[1]
  ($operator + ',' + [Net.NetworkCredential]::new('', $cert).Password) |
    node --env-file-if-exists=../.env.local plan-run.js $receipt $Cycle
  if ($LASTEXITCODE -ne 0) { throw 'Renewal incomplete. Check the local record before taking action.' }
} finally {
  if ($lock) { $lock.Dispose() }
  Pop-Location
}

#Requires -Version 7
[CmdletBinding(DefaultParameterSetName = 'EndToEnd')]
param(
    [ValidateRange(1024, 65535)][int]$IndexerPort = 18080,
    [ValidateRange(1024, 65535)][int]$AdminPort = 18000,
    [Parameter(ParameterSetName = 'Smoke')][switch]$SmokeOnly,
    [Parameter(ParameterSetName = 'Cards')][switch]$Cards,
    [Parameter(ParameterSetName = 'CardsUI', Mandatory)][switch]$CardsUI,
    [Parameter(ParameterSetName = 'CardsUI')][switch]$Landing,
    [Parameter(ParameterSetName = 'Interactive')][switch]$Interactive
)

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
$context = 'desktop-linux'
$image = 'bloxbean/yaci-cli:0.12.0@sha256:da19478266ec2ff2c82bf5211ca8a2f5f18692f871d50ebce1c86d9d48e2e38d'
$name = 'kado-yaci-' + [Guid]::NewGuid().ToString('N').Substring(0, 12)
$indexer = "http://127.0.0.1:$IndexerPort/api/v1"
$admin = "http://127.0.0.1:$AdminPort"

if ($IndexerPort -eq $AdminPort) { throw 'The indexer and admin API need separate ports.' }
if (!$SmokeOnly) {
    $null = Get-Command node -CommandType Application
    if ($Cards -and !(Test-Path -LiteralPath "$PSScriptRoot/../treasury/plutus.json")) {
        throw 'Run aiken build cardano/treasury before the cards trial.'
    }
    if (!$CardsUI -and !$Cards -and !(Test-Path -LiteralPath "$PSScriptRoot/../lab/plutus.json")) {
        throw 'Run aiken build cardano/lab before the end-to-end test.'
    }
}

$engine = docker --context $context info --format '{{.OSType}}'
if ($LASTEXITCODE -ne 0 -or $engine -ne 'linux') {
    throw 'Start the Docker Desktop Linux engine.'
}

$previousIndexer = $env:INDEXER_URL
$previousAdmin = $env:YACI_ADMIN_URL
$container = $null

try {
    Write-Host "Starting $name with $image"
    $container = docker --context $context run --rm --detach --init --name $name --label 'project=kado' --label "run=$name" `
        --publish "127.0.0.1:${IndexerPort}:8080" --publish "127.0.0.1:${AdminPort}:10000" `
        --env 'NODEMODE=companion' --env 'ogmios_enabled=true' `
        --entrypoint /app/yaci-cli $image up --enable-yaci-store
    if ($LASTEXITCODE -ne 0 -or $container -notmatch '^[0-9a-f]{64}$') {
        throw 'Docker could not start Yaci.'
    }

    $deadline = [DateTime]::UtcNow.AddSeconds(150)
    $firstHeight = $null
    $lastProbe = 'Waiting for the node and indexer'
    do {
        $running = docker --context $context inspect --format '{{.State.Running}}' $container 2>$null
        if ($running -ne 'true') { throw "Container $name exited before the network was ready." }

        try {
            $tip = (Invoke-RestMethod "$admin/local-cluster/api/admin/devnet/tip" -TimeoutSec 5 -NoProxy).tips |
                Where-Object nodeName -eq 'node-1' | Select-Object -First 1
            $block = Invoke-RestMethod "$indexer/blocks/latest" -TimeoutSec 5 -NoProxy
            if ($null -ne $tip.blockNumber -and $block.hash -match '^[0-9a-f]{64}$') {
                if ($null -eq $firstHeight) { $firstHeight = $tip.blockNumber }
                if ($tip.blockNumber -gt $firstHeight -and $block.height -ge $firstHeight) {
                    $parameters = Invoke-RestMethod "$indexer/epochs/latest/parameters" -TimeoutSec 5 -NoProxy
                    if ($parameters.cost_models_raw.PlutusV3.Count -gt 0) { break }
                    $lastProbe = 'Waiting for the Plutus V3 cost model from Yaci Store'
                }
            }
        } catch {
            $lastProbe = $_.Exception.Message
        }
        if ([DateTime]::UtcNow -ge $deadline) { throw "Yaci was not ready after 150 seconds. $lastProbe" }
        Start-Sleep -Seconds 2
    } while ($true)

    Write-Host "Yaci ready. Node at block $($tip.blockNumber), indexer at $($block.height), protocol $($parameters.protocol_major_ver)."
    if (!$SmokeOnly) {
        $env:INDEXER_URL = $indexer
        $env:YACI_ADMIN_URL = $admin
        if ($CardsUI) {
            $options = @('--yaci')
            if ($Landing) { $options += '--landing' }
            node "$PSScriptRoot/../../platform/run.js" @options
            if ($LASTEXITCODE -ne 0) { throw "Cardo exited with code $LASTEXITCODE." }
        } elseif ($Cards) {
            node "$PSScriptRoot/../../platform/dev/yaci.js"
            if ($LASTEXITCODE -ne 0) { throw "Card funding rehearsal failed ($LASTEXITCODE)." }
        } elseif ($Interactive) {
            node --env-file-if-exists="$PSScriptRoot/../../.env.local" "$PSScriptRoot/../../src/server.js" --wallet --product --lab --yaci
            if ($LASTEXITCODE -ne 0) { throw "Lab server exited with code $LASTEXITCODE." }
        } else {
            node "$PSScriptRoot/flow.mjs"
            if ($LASTEXITCODE -ne 0) { throw "Cardano test exited with code $LASTEXITCODE." }
            node "$PSScriptRoot/../shared/flow.mjs" yaci
            if ($LASTEXITCODE -ne 0) { throw "Shared account test exited with code $LASTEXITCODE." }
            node "$PSScriptRoot/../shared/race.mjs"
            if ($LASTEXITCODE -ne 0) { throw "Shared account race exited with code $LASTEXITCODE." }
            node "$PSScriptRoot/account.mjs"
            if ($LASTEXITCODE -ne 0) { throw "Unified account test failed ($LASTEXITCODE)." }
        }
    }
} finally {
    $env:INDEXER_URL = $previousIndexer
    $env:YACI_ADMIN_URL = $previousAdmin
    if ($container -match '^[0-9a-f]{64}$') {
        docker --context $context stop --timeout 10 $container 2>$null | Out-Null
        if ($LASTEXITCODE -ne 0) {
            $stillExists = docker --context $context ps --all --quiet --filter "id=$container"
            if ($LASTEXITCODE -ne 0 -or $stillExists) { throw "Could not confirm cleanup of $name." }
        }
    }
}

$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or -not $env:RUNNER_TEMP) {
    throw 'This test creates a synthetic Windows user on the disposable GitHub runner.'
}

$suffix = [Guid]::NewGuid().ToString('N')
$name = 'PlaneTest' + $suffix.Substring(0, 8)
$root = [IO.Path]::GetFullPath((Join-Path $env:ProgramData ('Plane-ci-' + $suffix)))
$account = $null
$planeElectronNode = $env:ELECTRON_RUN_AS_NODE

try {
    Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
    New-Item -ItemType Directory -Path $root | Out-Null
    Copy-Item -LiteralPath 'desktop/node_modules/electron/dist' -Destination (Join-Path $root 'electron') -Recurse
    Copy-Item -LiteralPath 'test/dpapi-app' -Destination (Join-Path $root 'app') -Recurse
    $electron = Join-Path $root 'electron/electron.exe'
    $app = Join-Path $root 'app'

    foreach ($mode in @('create', 'read')) {
        $runner = Start-Process -FilePath $electron -ArgumentList "`"$app`" $mode `"$root`"" -WorkingDirectory $root -WindowStyle Hidden -Wait -PassThru
        if ($runner.ExitCode -ne 0 -or -not (Test-Path -LiteralPath (Join-Path $root "$mode.passed"))) {
            throw "DPAPI smoke test failed in the original Windows profile ($mode)."
        }
    }
    Copy-Item -LiteralPath (Join-Path $root 'original-profile') -Destination (Join-Path $root 'copied-profile') -Recurse
    $password = ConvertTo-SecureString ([Guid]::NewGuid().ToString('N') + 'Aa1!') -AsPlainText -Force
    $account = New-LocalUser -Name $name -Password $password -Description 'Disposable Plane CI profile'
    Add-LocalGroupMember -SID ([Security.Principal.SecurityIdentifier]'S-1-5-32-545') -Member $account
    & icacls.exe $root /grant ('*' + $account.SID.Value + ':(OI)(CI)(M)') | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Could not grant the synthetic user access to the fixtures.' }

    $credential = [PSCredential]::new("$($env:COMPUTERNAME)\$name", $password)
    $secondary = Start-Process -FilePath $electron -ArgumentList "`"$app`" deny `"$root`"" -Credential $credential -LoadUserProfile -WorkingDirectory $root -WindowStyle Hidden -Wait -PassThru
    if ($secondary.ExitCode -ne 0 -or -not (Test-Path -LiteralPath (Join-Path $root 'deny.passed'))) {
        throw 'A second Windows profile did not complete the DPAPI rejection test.'
    }
    Write-Output 'DPAPI restored the synthetic key only in the original Windows profile.'
} finally {
    if ($null -ne $planeElectronNode) { $env:ELECTRON_RUN_AS_NODE = $planeElectronNode }
    if ($account) { Remove-LocalUser -SID $account.SID }
    if (Test-Path -LiteralPath $root) {
        $target = (Resolve-Path -LiteralPath $root).ProviderPath
        if ([IO.Path]::GetDirectoryName($target) -eq $env:ProgramData -and [IO.Path]::GetFileName($target) -eq ('Plane-ci-' + $suffix)) {
            Remove-Item -LiteralPath $target -Recurse -Force
        }
    }
}

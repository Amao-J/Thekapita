[CmdletBinding()]
param(
    [string]$OutputPath = (Join-Path $env:USERPROFILE 'Downloads\restaurant-photo-worklist.csv'),
    [string]$Service = 'Thekapita'
)

$ErrorActionPreference = 'Stop'
$railway = Get-Command railway -ErrorAction Stop
$remotePath = "/tmp/restaurant-photo-worklist-$([guid]::NewGuid().ToString('N')).csv"
$repositoryRoot = Split-Path -Parent $PSScriptRoot
Push-Location $repositoryRoot

try {
    & $railway.Source ssh --service $Service --environment production python manage.py export_restaurant_photo_worklist --out $remotePath
    if ($LASTEXITCODE -ne 0) {
        throw "The production export command failed with exit code $LASTEXITCODE."
    }

    $csvLines = & $railway.Source ssh --service $Service --environment production cat $remotePath
    if ($LASTEXITCODE -ne 0) {
        throw "Could not read the exported CSV from the Railway service (exit code $LASTEXITCODE)."
    }

    $csv = $csvLines -join "`r`n"
    if (-not $csv.StartsWith('id,name,slug,category,address,phone,save_image_as,image_status,storage_prefix')) {
        throw 'Railway did not return the expected restaurant worklist CSV.'
    }

    $fullPath = [System.IO.Path]::GetFullPath($OutputPath)
    $parent = Split-Path -Parent $fullPath
    if ($parent) {
        [System.IO.Directory]::CreateDirectory($parent) | Out-Null
    }
    $encoding = New-Object System.Text.UTF8Encoding($true)
    [System.IO.File]::WriteAllText($fullPath, $csv + "`r`n", $encoding)
    Write-Output "Saved production restaurant photo worklist to $fullPath"
}
finally {
    try {
        & $railway.Source ssh --service $Service --environment production rm -f -- $remotePath
        if ($LASTEXITCODE -ne 0) {
            Write-Warning "Could not remove temporary export $remotePath from the Railway service."
        }
    }
    catch {
        Write-Warning "Could not remove temporary export $remotePath from the Railway service: $($_.Exception.Message)"
    }
    Pop-Location
}

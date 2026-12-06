<#
.SYNOPSIS
Installs or links the archive-project BetterGravity plugin locally on Windows.

.DESCRIPTION
Copies or creates a directory junction for archive-project/ into the local BetterGravity plugins directory.

.PARAMETER Destination
Target plugin directory. Defaults to $env:APPDATA\BetterGravity\plugins\archive-project.

.PARAMETER Link
Creates a directory junction (no elevation required) instead of copying files.

.PARAMETER Force
Replaces an existing target directory or junction at Destination.
#>
[CmdletBinding()]
param(
    [string]$Destination = (Join-Path $env:APPDATA "BetterGravity\plugins\archive-project"),
    [switch]$Link,
    [switch]$Force
)

$ErrorActionPreference = "Stop"

$Source = Join-Path (Split-Path -Parent $PSScriptRoot) "archive-project"
if (-not (Test-Path -LiteralPath $Source)) {
    throw "Plugin source folder not found: $Source"
}

$ParentDir = Split-Path -Parent $Destination
if (-not (Test-Path -LiteralPath $ParentDir)) {
    New-Item -ItemType Directory -Path $ParentDir -Force | Out-Null
}

if (Test-Path -LiteralPath $Destination) {
    if (-not $Force) {
        throw "Destination already exists: $Destination. Re-run with -Force to replace it."
    }
    Remove-Item -LiteralPath $Destination -Recurse -Force
}

if ($Link) {
    New-Item -ItemType Junction -Path $Destination -Target $Source | Out-Null
    Write-Host "Linked plugin junction: $Destination -> $Source"
} else {
    Copy-Item -Path $Source -Destination $Destination -Recurse -Force
    Write-Host "Copied plugin to: $Destination"
}

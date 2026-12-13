param(
    [Parameter(Mandatory)][string] $Directory,
    [Parameter(Mandatory)][string[]] $Files
)

$ErrorActionPreference = 'Stop'
if (-not $env:WINDOWS_PUBLISHER) {
    throw 'Missing Windows publisher'
}

$package = Get-Content package.json -Raw | ConvertFrom-Json
$version = ($package.version -split '-', 2)[0]

foreach ($name in $Files) {
    $file = Join-Path $Directory $name
    $info = (Get-Item -LiteralPath $file).VersionInfo
    $productVersion = "$($info.ProductMajorPart).$($info.ProductMinorPart).$($info.ProductBuildPart)"
    if ($info.ProductName -cne $package.productName -or $productVersion -cne $version) {
        throw "Unexpected product name or version on $name"
    }

    $signature = Get-AuthenticodeSignature -LiteralPath $file
    if ($signature.Status -ne 'Valid' -or $signature.SignatureType -ne 'Authenticode') {
        throw "Invalid Authenticode signature on $name"
    }

    $publisher = $signature.SignerCertificate.GetNameInfo('SimpleName', $false)
    if ($publisher -cne $env:WINDOWS_PUBLISHER) {
        throw "Unexpected publisher on $name"
    }
    if (-not $signature.TimeStamperCertificate) {
        throw "Missing timestamp on $name"
    }
}

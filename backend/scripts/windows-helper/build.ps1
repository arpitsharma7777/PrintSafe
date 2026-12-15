$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$repo = (Resolve-Path (Join-Path $PSScriptRoot '../../..')).ProviderPath
$out = Join-Path $repo 'dist/windows-helper'
$cache = Join-Path $out 'build-inputs'
$null = New-Item -ItemType Directory -Force -Path $out,$cache
$compiler = Join-Path $env:WINDIR 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
$nodeBase = 'https://nodejs.org/dist/v22.24.0'

function Download($url, $name) {
    $file = Join-Path $cache $name
    if (!(Test-Path -LiteralPath $file)) {
        Invoke-WebRequest -UseBasicParsing $url -OutFile "$file.partial"
        Move-Item -LiteralPath "$file.partial" -Destination $file -Force
    }
    return $file
}

function VerifyPublisher($file,$publisher) {
    $signature = Get-AuthenticodeSignature -FilePath $file
    if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch $publisher) {
        throw "Publisher verification failed: $(Split-Path -Leaf $file)"
    }
}

$node = Download "$nodeBase/win-x64/node.exe" 'node-v22.24.0-x64.exe'
$manifest = Download "$nodeBase/SHASUMS256.txt" 'node-v22.24.0-sha.txt'
$checksum = Select-String -LiteralPath $manifest -Pattern '^[0-9a-f]{64}\s+win-x64/node\.exe$'
if (!$checksum -or (Get-FileHash -LiteralPath $node -Algorithm SHA256).Hash -ne ($checksum.Line -split '\s+')[0]) {
    throw 'Node.js checksum verification failed.'
}
VerifyPublisher $node 'CN=OpenJS Foundation'
$sumatra = Download 'https://www.sumatrapdfreader.org/dl/rel/3.6.1/SumatraPDF-3.6.1-64.zip' 'sumatra-3.6.1-x64.zip'
if ((Get-FileHash -LiteralPath $sumatra -Algorithm SHA256).Hash -ne '98B33A518D42986856D225064B0CD2D3643ECF78CBF84AB873D26CC51877A544') {
    throw 'SumatraPDF checksum verification failed.'
}

$stage = Join-Path $out ('build-' + [Guid]::NewGuid().ToString('N'))
$payload = Join-Path $stage 'payload'
$modules = Join-Path $payload 'backend/node_modules'
$null = New-Item -ItemType Directory -Force -Path $modules
try {
    Copy-Item -LiteralPath $node -Destination (Join-Path $payload 'node.exe')
    Expand-Archive -LiteralPath $sumatra -DestinationPath (Join-Path $stage 'sumatra')
    $engine = Join-Path $stage 'sumatra/SumatraPDF-3.6.1-64.exe'
    VerifyPublisher $engine 'Krzysztof Kowalczyk'
    Copy-Item -LiteralPath $engine -Destination (Join-Path $payload 'backend/SumatraPDF.exe')

    $backend = Join-Path $repo 'backend'
    $source = @'
const fs = require("node:fs");
const packages = JSON.parse(fs.readFileSync(process.argv[2])).packages;
delete packages[""];
console.log(JSON.stringify(packages));
'@
    $lock = $source | & $node - (Join-Path $backend 'package-lock.json') | ConvertFrom-Json
    if ($LASTEXITCODE) { throw 'Could not read locked backend dependencies.' }
    foreach ($name in @('pdf-lib','@pdf-lib/standard-fonts','@pdf-lib/upng','pako','tslib','pdf-to-printer')) {
        $from = Join-Path $backend "node_modules/$name"
        $to = Join-Path $modules $name
        $package = Get-Content -LiteralPath (Join-Path $from 'package.json') -Raw | ConvertFrom-Json
        if ($package.version -ne $lock."node_modules/$name".version) { throw "Install the locked backend dependency: $name" }
        if ($name -eq 'pdf-to-printer') {
            $null = New-Item -ItemType Directory -Force -Path (Join-Path $to 'dist')
            Copy-Item -LiteralPath (Join-Path $from 'package.json'),(Join-Path $from 'LICENSE') -Destination $to
            Copy-Item -LiteralPath (Join-Path $from 'dist/bundle.js') -Destination (Join-Path $to 'dist')
        } else {
            $null = New-Item -ItemType Directory -Force -Path (Split-Path -Parent $to)
            Copy-Item -LiteralPath $from -Destination $to -Recurse
        }
    }

    foreach ($name in @('scripts/windowsPrintHelper.js','scripts/windows-helper/worker.js','src/modules/jobs/pdfUtils.js',
                         'src/modules/printer/windowsHelperProtocol.js','src/utils/validators.js','src/utils/AppError.js')) {
        $to = Join-Path $payload "backend/$name"
        $null = New-Item -ItemType Directory -Force -Path (Split-Path -Parent $to)
        Copy-Item -LiteralPath (Join-Path $backend $name) -Destination $to
    }
    $licenses = Join-Path $payload 'Licenses'
    $null = New-Item -ItemType Directory -Path $licenses
    Copy-Item -LiteralPath (Join-Path $repo 'LICENSE') -Destination (Join-Path $licenses 'PrintSafe.txt')
    Copy-Item -LiteralPath (Download 'https://raw.githubusercontent.com/nodejs/node/v22.24.0/LICENSE' 'Node-v22.24.0-LICENSE.txt') -Destination (Join-Path $licenses 'Node.js.txt')
    foreach ($name in @('COPYING','COPYING.BSD')) {
        $notice = "SumatraPDF-$name.txt"
        Copy-Item -LiteralPath (Download "https://raw.githubusercontent.com/sumatrapdfreader/sumatrapdf/3.6.1rel/$name" $notice) -Destination (Join-Path $licenses $notice)
    }
    'SumatraPDF 3.6.1 portable release and matching source instructions: https://github.com/sumatrapdfreader/sumatrapdf/releases/tag/3.6.1rel',
    "$nodeBase/node-v22.24.0.tar.gz is the matching Node.js source.",
    'JavaScript module license notices are in backend/node_modules.' | Set-Content -LiteralPath (Join-Path $licenses 'Third-party.txt') -Encoding ASCII

    $common = @('/nologo','/codepage:65001','/target:winexe','/platform:x64','/optimize+')
    $installer = @('/r:System.Windows.Forms.dll','/r:System.IO.Compression.dll','/r:Microsoft.CSharp.dll',(Join-Path $PSScriptRoot 'Installer.cs'))
    & $compiler @common "/out:$(Join-Path $payload 'PrintSafeHelper.exe')" /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:System.Security.dll /r:System.Web.Extensions.dll (Join-Path $PSScriptRoot 'Helper.cs')
    if ($LASTEXITCODE) { throw 'Helper compilation failed.' }
    & $compiler @common "/out:$(Join-Path $payload 'Uninstall.exe')" @installer
    if ($LASTEXITCODE) { throw 'Uninstaller compilation failed.' }
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $zip = Join-Path $stage 'payload.zip'
    [IO.Compression.ZipFile]::CreateFromDirectory($payload,$zip,[IO.Compression.CompressionLevel]::Optimal,$false)
    $setup = Join-Path $stage 'PrintSafe-Helper-Setup.exe'
    & $compiler @common "/out:$setup" "/resource:$zip,PrintSafePayload" @installer
    if ($LASTEXITCODE) { throw 'Installer compilation failed.' }
    $verification = Join-Path $stage ('package-check-' + [Guid]::NewGuid().ToString('N'))
    $result = Start-Process -FilePath $setup -ArgumentList ('--verify-package "' + $verification + '"') -WindowStyle Hidden -Wait -PassThru
    if ($result.ExitCode) { throw "Installer verification failed: $($result.ExitCode)" }
    Copy-Item -LiteralPath $setup -Destination $out -Force
    $hash = Get-FileHash -LiteralPath (Join-Path $out 'PrintSafe-Helper-Setup.exe') -Algorithm SHA256
    ($hash.Hash.ToLowerInvariant() + '  PrintSafe-Helper-Setup.exe') | Set-Content -LiteralPath (Join-Path $out 'PrintSafe-Helper-Setup.exe.sha256') -Encoding ASCII
    'Installer self-test EXIT=0 (WinForms launch, pairing input, DPAPI restart recovery and printer discovery)'
    $hash
} finally {
    $resolved = (Resolve-Path -LiteralPath $stage).ProviderPath
    if ($resolved -eq $stage -and (Split-Path -Parent $resolved) -eq $out -and
        (Split-Path -Leaf $resolved) -match '^build-[a-f0-9]{32}$' -and
        !((Get-Item -LiteralPath $resolved).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        Remove-Item -LiteralPath $resolved -Recurse -Force
    }
}

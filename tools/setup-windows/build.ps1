$ErrorActionPreference='Stop'
$root=(Resolve-Path "$PSScriptRoot\..\..").Path
$net='C:\Windows\Microsoft.NET\Framework64\v4.0.30319'
$ico="$root\dist\.icon-ico\icon.ico"
if(!(Test-Path -LiteralPath $ico)){ $ico="$root\release\.icon-ico\icon.ico" }
if(!(Test-Path -LiteralPath $ico)){throw "Gere o pacote Windows antes de compilar o instalador."}
$dir=New-Item -ItemType Directory -Force -Path "$root\dist\setup"
$pkg=Join-Path $dir 'chaos.nupkg'
if(!(Test-Path -LiteralPath $pkg)){
    Invoke-WebRequest 'https://api.nuget.org/v3-flatcontainer/chaos.nacl.standard/1.0.0/chaos.nacl.standard.1.0.0.nupkg' -OutFile $pkg
}
if((Get-FileHash -LiteralPath $pkg).Hash -ne '99D1411A75F24D18F963DB82BD325AC9C099265CF5AD139FA1B5D66E237C5A0B'){throw 'Pacote NuGet divergente'}
Add-Type -AssemblyName System.IO.Compression.FileSystem
$dll=Join-Path $dir 'Chaos.NaCl.dll'
$z=[IO.Compression.ZipFile]::OpenRead($pkg)
try{[IO.Compression.ZipFileExtensions]::ExtractToFile($z.GetEntry('lib/netstandard2.0/Chaos.NaCl.dll'),$dll,$true)}
finally{$z.Dispose()}
if((Get-FileHash -LiteralPath $dll).Hash -ne 'F442B14191F55536E7B72EC83A056F5ED1C55AAA2F44A0F95F00A4A24A286311'){throw 'DLL divergente'}
$out="$root\dist\FloasSMP-Setup.exe"
& "$net\csc.exe" /nologo /platform:x64 /optimize+ /codepage:65001 /r:System.Web.Extensions.dll /r:Microsoft.CSharp.dll "/r:$net\netstandard.dll" "/r:$dll" "/resource:$dll,crypto.dll" "/resource:$root\build\icon.png,flower.png" "/win32icon:$ico" /target:winexe "/out:$out" "$PSScriptRoot\Setup.cs"
if($LASTEXITCODE){throw 'Falha na compilação do instalador'}
Get-FileHash -LiteralPath $out

# Gives a test machine a second, virtual screen. Only for machines that are thrown away afterwards: it installs a driver.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$dir = "$env:RUNNER_TEMP\screen"; New-Item -ItemType Directory -Force $dir | Out-Null; Set-Location $dir
$head = @{ Authorization = "Bearer $env:GITHUB_TOKEN" }
function Get-Release($repo, $match) {
  $assets = (Invoke-RestMethod "https://api.github.com/repos/$repo/releases?per_page=10" -Headers $head) | ForEach-Object { $_.assets }
  $asset = $assets | Where-Object { $_.name -match $match } | Select-Object -First 1
  if (-not $asset) { throw "no $match in $repo, only: $($assets.name -join ', ')" }
  Write-Host "$repo $($asset.browser_download_url)"
  Invoke-WebRequest $asset.browser_download_url -OutFile "$($repo.Split('/')[1]).zip"
  Expand-Archive "$($repo.Split('/')[1]).zip" -DestinationPath $repo.Split('/')[1] -Force
}
Get-Release 'nefarius/nefcon' '^nefcon.*\.zip$'
Get-Release 'VirtualDrivers/Virtual-Display-Driver' '(?i)(driver|signed).*(x64|x86).*\.zip$'
$inf = Get-ChildItem -Recurse -Filter MttVDD.inf | Select-Object -First 1
$cat = Get-ChildItem $inf.DirectoryName -Filter *.cat | Select-Object -First 1
$store = New-Object System.Security.Cryptography.X509Certificates.X509Store 'TrustedPublisher', 'LocalMachine'
$store.Open('ReadWrite'); $store.Add((Get-AuthenticodeSignature $cat.FullName).SignerCertificate); $store.Close()
New-Item -ItemType Directory -Force C:\VirtualDisplayDriver | Out-Null
Get-ChildItem $inf.DirectoryName -Filter vdd_settings.xml | Copy-Item -Destination C:\VirtualDisplayDriver
$nefcon = Get-ChildItem -Recurse -Filter nefconw.exe | Where-Object FullName -match 'x64' | Select-Object -First 1
$p = Start-Process $nefcon.FullName -ArgumentList 'install', "`"$($inf.FullName)`"", 'Root\MttVDD' -PassThru
$p.WaitForExit(60000) | Out-Null; Write-Host "nefcon: $($p.ExitCode)"
Start-Sleep 5; DisplaySwitch.exe /extend; Start-Sleep 6
Get-PnpDevice -Class Display | Format-Table -AutoSize | Out-String | Write-Host
Get-CimInstance Win32_VideoController | Select-Object Name, CurrentHorizontalResolution, CurrentVerticalResolution | Out-String | Write-Host

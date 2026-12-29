param([switch]$WithVocals)
$ErrorActionPreference = 'Stop'
$trainerRoot = Join-Path $PSScriptRoot '..\resources\trainer'
$trainerPython = Join-Path $trainerRoot '.venv\Scripts\python.exe'
if (-not (Test-Path -LiteralPath $trainerPython)) {
  py -3.11 -m venv (Join-Path $trainerRoot '.venv')
  if ($LASTEXITCODE -ne 0) { throw 'Python 3.11 is required.' }
}
& $trainerPython -X utf8 -m pip install --timeout 180 --retries 5 -r (Join-Path $trainerRoot 'requirements.txt')
if ($LASTEXITCODE -ne 0) { throw 'Trainer dependency installation failed.' }
& $trainerPython -X utf8 -m pip install --timeout 180 --retries 5 torch==2.2.2 torchaudio==2.2.2 --index-url https://download.pytorch.org/whl/cpu
if ($LASTEXITCODE -ne 0) { throw 'Audio alignment dependency installation failed.' }
if ($WithVocals) {
  & $trainerPython -X utf8 -m pip install --timeout 180 --retries 5 demucs==4.0.1
  if ($LASTEXITCODE -ne 0) { throw 'Demucs installation failed.' }
}
if (-not (Get-Command ffmpeg -ErrorAction SilentlyContinue)) { throw 'Install FFmpeg and add it to PATH.' }
$trainerJsReady = $false
if (Get-Command node -ErrorAction SilentlyContinue) {
  $trainerNodeVersion = & node --version
  $trainerJsReady = $LASTEXITCODE -eq 0 -and $trainerNodeVersion -match '^v(\d+)\.' -and [int]$Matches[1] -ge 22
}
if (-not $trainerJsReady -and (Get-Command deno -ErrorAction SilentlyContinue)) {
  $trainerDenoVersion = & deno --version
  $trainerJsReady = $LASTEXITCODE -eq 0 -and ($trainerDenoVersion[0] -match '^deno (\d+)\.(\d+)\.') -and ([int]$Matches[1] -gt 2 -or ([int]$Matches[1] -eq 2 -and [int]$Matches[2] -ge 3))
}
if (-not $trainerJsReady) { throw 'YouTube extraction requires Node.js 22+ or Deno 2.3+ on PATH.' }
Write-Output 'Trainer dependencies ready.'

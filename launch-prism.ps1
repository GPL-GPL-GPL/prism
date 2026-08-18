# Prism one-click launcher: starts the local server if it isn't running,
# then opens the app window in Chrome.
$ErrorActionPreference = "SilentlyContinue"
$port = 5199
$root = Split-Path -Parent $MyInvocation.MyCommand.Path

$up = $false
try {
  $c = New-Object Net.Sockets.TcpClient
  $c.Connect("127.0.0.1", $port)
  $up = $c.Connected
  $c.Close()
} catch {}

if (-not $up) {
  Start-Process -WindowStyle Hidden -FilePath "cmd.exe" `
    -ArgumentList "/c", "npx vite preview --port $port --strictPort" `
    -WorkingDirectory $root
  # give vite a moment to bind
  for ($i = 0; $i -lt 20; $i++) {
    Start-Sleep -Milliseconds 250
    try {
      $c = New-Object Net.Sockets.TcpClient
      $c.Connect("127.0.0.1", $port)
      if ($c.Connected) { $c.Close(); break }
    } catch {}
  }
}

Start-Process chrome "--app=http://localhost:$port"

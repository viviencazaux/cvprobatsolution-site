$port = if ($args.Count -gt 0) { [int]$args[0] } else { 8080 }
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$listener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Any, $port)
$listener.Start()

$contentTypes = @{
  ".html" = "text/html; charset=utf-8"
  ".css" = "text/css; charset=utf-8"
  ".js" = "text/javascript; charset=utf-8"
  ".jpg" = "image/jpeg"
  ".jpeg" = "image/jpeg"
  ".png" = "image/png"
  ".svg" = "image/svg+xml"
  ".webp" = "image/webp"
  ".woff2" = "font/woff2"
  ".ico" = "image/x-icon"
  ".xml" = "application/xml; charset=utf-8"
  ".txt" = "text/plain; charset=utf-8"
}

$published = @("index.html", "mentions-legales.html", "politique-confidentialite.html",
               "styles.css", "script.js", "animations.js", "legal-config.js", "robots.txt", "sitemap.xml")
$assetPath = '^assets/(?:fonts/)?[a-zA-Z0-9_-]+\.(?:png|jpe?g|webp|svg|ico|woff2|txt)$'
$securityHeaders = @(
  "X-Content-Type-Options: nosniff"
  "X-Frame-Options: DENY"
  "Referrer-Policy: strict-origin-when-cross-origin"
  "Permissions-Policy: camera=(), microphone=(), geolocation=()"
  "Content-Security-Policy: default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'none'"
) -join "`r`n"

while ($true) {
  $client = $listener.AcceptTcpClient()
  try {
    $stream = $client.GetStream()
    $reader = [System.IO.StreamReader]::new($stream, [System.Text.Encoding]::ASCII, $false, 1024, $true)
    $requestLine = $reader.ReadLine()

    while ($reader.ReadLine()) {}

    if ($requestLine -notmatch '^(GET|HEAD) ') {
      $reply = [System.Text.Encoding]::ASCII.GetBytes("HTTP/1.1 405 Method Not Allowed`r`nAllow: GET, HEAD`r`nConnection: close`r`n`r`n")
      $stream.Write($reply, 0, $reply.Length)
      continue
    }

    $urlPath = "/"
    if ($requestLine -match "^[A-Z]+ ([^ ]+) HTTP/") {
      $urlPath = $Matches[1].Split("?")[0]
    }

    if ($urlPath -eq "/") {
      $urlPath = "/index.html"
    }

    $relativePath = [System.Uri]::UnescapeDataString($urlPath).TrimStart("/")
    $filePath = [System.IO.Path]::GetFullPath((Join-Path $root $relativePath))

    if (($relativePath -notin $published -and $relativePath -notmatch $assetPath) -or
        -not (Test-Path -LiteralPath $filePath -PathType Leaf)) {
      $body = [System.Text.Encoding]::UTF8.GetBytes("Not found")
      $header = "HTTP/1.1 404 Not Found`r`n$securityHeaders`r`nContent-Type: text/plain; charset=utf-8`r`nContent-Length: $($body.Length)`r`nConnection: close`r`n`r`n"
      $headerBytes = [System.Text.Encoding]::ASCII.GetBytes($header)
      $stream.Write($headerBytes, 0, $headerBytes.Length)
      $stream.Write($body, 0, $body.Length)
      continue
    }

    $bytes = [System.IO.File]::ReadAllBytes($filePath)
    $ext = [System.IO.Path]::GetExtension($filePath).ToLowerInvariant()
    $contentType = if ($contentTypes.ContainsKey($ext)) { $contentTypes[$ext] } else { "application/octet-stream" }
    $responseHeader = "HTTP/1.1 200 OK`r`n$securityHeaders`r`nContent-Type: $contentType`r`nContent-Length: $($bytes.Length)`r`nConnection: close`r`n`r`n"
    $responseHeaderBytes = [System.Text.Encoding]::ASCII.GetBytes($responseHeader)
    $stream.Write($responseHeaderBytes, 0, $responseHeaderBytes.Length)
    if ($requestLine -notmatch '^HEAD ') {
      $stream.Write($bytes, 0, $bytes.Length)
    }
  } catch {
  } finally {
    $client.Close()
  }
}

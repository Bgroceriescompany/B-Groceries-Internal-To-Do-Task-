$ErrorActionPreference = 'Stop'
$envFile = Join-Path $PSScriptRoot '../.env'
if (-not (Test-Path -LiteralPath $envFile -PathType Leaf)) {
    throw 'Initialize the root .env with node ops/init-env.mjs first.'
}

$template = (Read-Host 'Paste the URL copied from Supabase Connect without editing it').Trim()
if ($template -cnotlike '*`[YOUR-DATABASE-PASSWORD`]*') {
    throw 'Leave [YOUR-DATABASE-PASSWORD] in the copied URL. Enter your database password at the next prompt only.'
}
$sessionPattern = '^postgres(?:ql)?://[a-z0-9_]+\.[a-z0-9]+:\[YOUR-DATABASE-PASSWORD\]@[a-z0-9-]+\.pooler\.supabase\.com:5432/postgres(?:\?[^#\r\n]*)?$'
$directPattern = '^postgres(?:ql)?://[a-z0-9_]+:\[YOUR-DATABASE-PASSWORD\]@db\.[a-z0-9]+\.supabase\.co:5432/postgres(?:\?[^#\r\n]*)?$'
if ($template -notmatch $sessionPattern -and $template -notmatch $directPattern) {
    throw 'Copy the Direct connection or Session pooler URI on port 5432 from Supabase Connect, leaving the password placeholder intact.'
}

$securePassword = Read-Host 'Enter your Supabase database password (input is hidden)' -AsSecureString
try {
    if ($securePassword.Length -eq 0) { throw 'A database password is required.' }
    $password = [System.Net.NetworkCredential]::new('', $securePassword).Password
    $url = $template.Split('?')[0].Replace('[YOUR-DATABASE-PASSWORD]', [Uri]::EscapeDataString($password))
    $setting = 'SUPABASE_DATABASE_URL="' + $url + '?sslmode=verify-full&schema=bgroceries"'
    $lines = @([IO.File]::ReadAllLines($envFile) | Where-Object { $_ -notmatch '^\s*(?:export\s+)?SUPABASE_DATABASE_URL\s*=' })
    [IO.File]::WriteAllLines($envFile, @($lines + $setting))
} finally {
    $securePassword.Dispose()
}

Write-Output 'Saved the backend Supabase connection in the root .env.'

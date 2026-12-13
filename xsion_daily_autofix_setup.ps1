# XSION 日次時間修正 Windows タスク登録（標準PowerShell 5.1対応）
# 注意：X'sionで月間タイムカードが表示されるURLを入力してください。
# ログインや二段階認証は自動突破しません。
$ErrorActionPreference = 'Stop'
$taskName = 'XSION_Daily_TimeCorrection'
Write-Host 'X''sionの日次時間修正：毎日自動起動設定' -ForegroundColor Cyan
$url = (Read-Host 'X''sionの「月間タイムカード」画面URLを貼り付けてEnter').Trim().Trim('"')
$uri = $null
if (-not [Uri]::TryCreate($url, [UriKind]::Absolute, [ref]$uri) -or
    $uri.Scheme -ne 'https' -or
    $uri.Host -ne 'xsion-service.com' -or
    -not $uri.AbsolutePath.StartsWith('/nagashimaresort')) {
  throw 'URLがX''sionの対象ページではありません。https://xsion-service.com/nagashimaresort... を指定してください。'
}
if ($uri.Fragment) { throw 'URL末尾の #... を削除してから入力してください。' }
$timeText=(Read-Host '毎日の起動時刻を24時間制で入力（空欄なら23:30）').Trim()
if (-not $timeText) { $timeText='23:30' }
if ($timeText -notmatch '^([01]\d|2[0-3]):[0-5]\d$') { throw '起動時刻は 23:30 形式にしてください。' }
$edgePaths=@(
  "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
  "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe",
  "$env:LOCALAPPDATA\Microsoft\Edge\Application\msedge.exe"
)
$edge=$edgePaths | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
if (-not $edge) { throw 'Edge本体を見つけられません。EdgeがインストールされているPCで実行してください。' }
$target=$url+'#xsion-autofix'
$action=New-ScheduledTaskAction -Execute $edge -Argument ('--new-window "'+$target+'"')
$trigger=New-ScheduledTaskTrigger -Daily -At $timeText
$principal=New-ScheduledTaskPrincipal -UserId ([Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType Interactive -RunLevel Limited
$settings=New-ScheduledTaskSettingsSet -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Minutes 10)
Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
Write-Host ('登録完了：毎日 '+$timeText+' にEdgeで対象ページを開きます。') -ForegroundColor Green
Write-Host ('登録タスク名：'+$taskName)
Write-Host 'PCがスリープ中・ユーザー未ログイン・X''sionがサインアウト中は実行できない場合があります。'

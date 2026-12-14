# Установка AlphaDate Helper с автообновлением.
# Запуск: PowerShell -> вставить команду из README.
param([string]$Repo = 'bodickr32-cmyk/alphadate-helper')
$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$Dir = Join-Path $env:USERPROFILE 'AlphaDateHelper'
$Ext = Join-Path $Dir 'extension'
New-Item -ItemType Directory -Force $Ext | Out-Null

# Настройки обновлятора.
@{ repo = $Repo; extensionDir = $Ext } | ConvertTo-Json | Set-Content (Join-Path $Dir 'updater.json') -Encoding UTF8

# Скачиваем скрипт обновления и сразу ставим расширение.
Invoke-WebRequest "https://raw.githubusercontent.com/$Repo/main/tools/update.ps1" -OutFile (Join-Path $Dir 'update.ps1') -UseBasicParsing
& powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $Dir 'update.ps1')
if (-not (Test-Path (Join-Path $Ext 'manifest.json'))) { throw "Не удалось скачать расширение, смотри $Dir\update.log" }

# Свои ключи: в отдельный файл, его обновление не трогает.
$cfgFile = Join-Path $Ext 'config.local.json'
if (-not (Test-Path $cfgFile)) {
  Write-Host ''
  Write-Host 'Ключи можно ввести сейчас или потом в настройках расширения (Enter = пропустить).'
  $ds = Read-Host 'Ключ DeepSeek (sk-...)'
  $tg = Read-Host 'Токен своего Telegram-бота от @BotFather'
  $id = Read-Host 'Свой chat_id в Telegram (если знаешь)'
  $o = [ordered]@{}
  if ($ds) { $o.deepseekKey = $ds.Trim() }
  if ($tg) { $o.telegramToken = $tg.Trim() }
  if ($id) { $o.telegramChatId = $id.Trim() }
  $o | ConvertTo-Json | Set-Content $cfgFile -Encoding UTF8
}

# Скрытый запуск обновления каждые 15 минут.
$vbs = Join-Path $Dir 'update-hidden.vbs'
"CreateObject(""WScript.Shell"").Run ""powershell -NoProfile -ExecutionPolicy Bypass -File """"$Dir\update.ps1"""""", 0" | Set-Content $vbs -Encoding ASCII
$action  = New-ScheduledTaskAction -Execute 'wscript.exe' -Argument ('"' + $vbs + '"')
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 15) -RepetitionDuration (New-TimeSpan -Days 3650)
Register-ScheduledTask -TaskName 'AlphaDateHelper-Update' -Action $action -Trigger $trigger -Force | Out-Null

Write-Host ''
Write-Host 'Готово. Осталось один раз подключить расширение в Chrome:'
Write-Host '  1) открой chrome://extensions и включи «Режим разработчика» (справа вверху)'
Write-Host '  2) «Загрузить распакованное» и выбери папку:'
Write-Host "     $Ext"
Write-Host 'Дальше обновления приходят сами (проверка каждые 15 минут).'

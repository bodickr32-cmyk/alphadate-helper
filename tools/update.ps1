# Обновление расширения AlphaDate Helper с GitHub.
# Запускается планировщиком задач каждую минуту. Настройки берёт из updater.json рядом со скриптом.
$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$cfg  = Get-Content (Join-Path $PSScriptRoot 'updater.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$Repo = $cfg.repo
$Ext  = $cfg.extensionDir
$Log  = Join-Path $PSScriptRoot 'update.log'
function Write-Log($t) { Add-Content $Log ("{0:yyyy-MM-dd HH:mm}  {1}" -f (Get-Date), $t) -Encoding UTF8 }

# Старые установки проверяли раз в 15 минут: один раз переводим задачу на проверку каждую минуту.
$mark = Join-Path $PSScriptRoot 'schedule-1m.ok'
if (-not (Test-Path $mark)) {
  try {
    $trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 1) -RepetitionDuration (New-TimeSpan -Days 3650)
    Set-ScheduledTask -TaskName 'AlphaDateHelper-Update' -Trigger $trigger -ErrorAction Stop | Out-Null
    Set-Content $mark 'ok'
    Write-Log 'проверка обновлений теперь каждую минуту'
  } catch { Write-Log ('не смог поменять расписание: ' + $_.Exception.Message) }
}

try {
  # 1) Сравниваем версию на GitHub с установленной.
  $remote = ((Invoke-WebRequest "https://raw.githubusercontent.com/$Repo/main/manifest.json?t=$([DateTime]::UtcNow.Ticks)" -UseBasicParsing).Content | ConvertFrom-Json).version
  $localManifest = Join-Path $Ext 'manifest.json'
  $local = ''
  if (Test-Path $localManifest) { $local = (Get-Content $localManifest -Raw -Encoding UTF8 | ConvertFrom-Json).version }
  if ($remote -eq $local) { exit 0 }

  # 2) Скачиваем архив репозитория.
  $tmp = Join-Path $env:TEMP ('adh_' + [guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory $tmp | Out-Null
  $zip = Join-Path $tmp 'src.zip'
  Invoke-WebRequest "https://github.com/$Repo/archive/refs/heads/main.zip" -OutFile $zip -UseBasicParsing
  Expand-Archive $zip -DestinationPath $tmp
  $src = (Get-ChildItem $tmp -Directory | Select-Object -First 1).FullName

  # 3) Копируем файлы. Свои ключи (config.local.json) не трогаем. manifest.json кладём последним:
  #    расширение перезагрузится, только когда все остальные файлы уже на месте.
  New-Item -ItemType Directory -Force $Ext | Out-Null
  Get-ChildItem $src -Recurse -File | Where-Object { $_.Name -notin @('manifest.json', 'config.local.json') } | ForEach-Object {
    $rel = $_.FullName.Substring($src.Length + 1)
    $dst = Join-Path $Ext $rel
    New-Item -ItemType Directory -Force (Split-Path $dst) | Out-Null
    Copy-Item $_.FullName $dst -Force
  }
  # Сам скрипт обновления тоже обновляем.
  Copy-Item (Join-Path $src 'tools\update.ps1') (Join-Path $PSScriptRoot 'update.ps1') -Force
  Copy-Item (Join-Path $src 'manifest.json') $localManifest -Force

  Remove-Item $tmp -Recurse -Force
  Write-Log "обновлено: $local -> $remote"
} catch {
  Write-Log ("ошибка: " + $_.Exception.Message)
}

# AlphaDate Helper

Расширение Chrome для панели оператора alpha.date: звук новых сообщений, заготовки ответов через DeepSeek, подтверждение и автопилот через Telegram.

## Установка (один раз)

1. Открой командную строку или PowerShell (Пуск → набери cmd) и вставь:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -Command "[Net.ServicePointManager]::SecurityProtocol='Tls12'; irm https://raw.githubusercontent.com/bodickr32-cmyk/alphadate-helper/main/tools/install.ps1 -OutFile $env:TEMP\adh-install.ps1; & $env:TEMP\adh-install.ps1"
```

2. Скрипт спросит ключи (можно пропустить и вписать потом в настройках расширения):
   - **ключ DeepSeek** — свой, с platform.deepseek.com;
   - **токен Telegram-бота** — у каждого СВОЙ бот: напиши @BotFather → /newbot. Один бот на двоих не работает: нажатия кнопок будут уходить не тому человеку.
3. В Chrome: `chrome://extensions` → включи «Режим разработчика» → «Загрузить распакованное» → выбери папку `C:\Users\<ты>\AlphaDateHelper\extension`.
4. В настройках расширения нажми «Подключить» в разделе Telegram (перед этим отправь своему боту /start).

## Обновления

Ничего делать не нужно. Каждые 15 минут Windows проверяет GitHub, скачивает новую версию, расширение само перезагружается вместе с вкладками AlphaDate и пишет в Telegram «🔄 Расширение обновлено». Журнал: `%USERPROFILE%\AlphaDateHelper\update.log`.

Ключи лежат в `extension\config.local.json`, обновление их не трогает, на GitHub они не попадают.

## Удаление

```powershell
Unregister-ScheduledTask -TaskName AlphaDateHelper-Update -Confirm:$false; Remove-Item -Recurse -Force $env:USERPROFILE\AlphaDateHelper
```
и удали расширение в `chrome://extensions`.

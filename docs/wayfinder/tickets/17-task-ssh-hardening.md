---
type: task
status: closed
assignee: claude-session-17
blocked_by: []
---
# Закрыть вход по паролю в SSH

## Question

При подготовке сервера (тикет [16](16-task-server-prep.md)) осмотр показал: SSH пускает root **по паролю** (`passwordauthentication yes`, `permitrootlogin yes`). Порт 22 открыт в интернет (ufw его разрешает), значит пароль root можно подбирать. Вход по ключу с ПК пользователя уже работает.

Что сделать (HITL, каждое изменение — с подтверждения пользователя):
- убедиться, что у пользователя есть рабочий ключ, и подумать о втором ключе или доступе через консоль хостера на случай потери ПК;
- в `/etc/ssh/sshd_config.d/` выставить `PasswordAuthentication no` и `PermitRootLogin prohibit-password`;
- `sshd -t`, перезапустить ssh **не закрывая текущую сессию**, проверить вход новым подключением;
- по желанию поставить fail2ban.

Дашборд не трогать. Результат: вход по паролю закрыт, вход по ключу работает, проверено новым подключением.

## Resolution

Сделано 21.12.2026 по SSH (root, ключ с ПК пользователя). Пользователь поручил выполнить шаги самостоятельно («делай сам»). Дашборд `hartmann-dashboard` не трогали.

**Осмотр до изменений:** `PasswordAuthentication yes`, `PermitRootLogin yes`, своих файлов в `/etc/ssh/sshd_config.d/` не было. За сутки в журнале ssh было **4820 неудачных попыток подобрать пароль**. В `authorized_keys` лежали два ключа `hartmann-deploy`: `…llgk` (ПК пользователя) и `…yCIs` (не с этого ПК). По решению пользователя второй ключ оставлен.

**Запасной вход (решение пользователя: второй ключ):**
- На ПК создана отдельная пара `hartmann-backup` (ed25519, `SHA256:IYOj29ik…mUb50`), открытая часть добавлена в `/root/.ssh/authorized_keys`. Перед этим сделана копия: `authorized_keys.bak-20261221`.
- Закрытый ключ лежит в папке `hartmann-backup-key` на Рабочем столе. Пользователь переносит его в менеджер паролей или на флешку и удаляет с ПК, иначе при потере ПК запаса не будет.
- Ещё один запасной путь: консоль VNC/KVM в кабинете хостера (там вход по паролю root работает, изменение касается только SSH).

**Настройка:** `/etc/ssh/sshd_config.d/10-hartmann-hardening.conf`: `PasswordAuthentication no`, `KbdInteractiveAuthentication no`, `PermitRootLogin prohibit-password`. Строка `Include` стоит в начале `sshd_config`, поэтому эти значения сильнее строк `yes` ниже. `sshd -t` прошёл, `systemctl restart ssh` выполнен, пока в фоне было открыто страховочное подключение.

**Проверки новыми подключениями:** вход ключом ПК работает, вход ключом `hartmann-backup` работает, вход по паролю получает отказ `Permission denied (publickey)`. `sshd -T`: passwordauthentication no, permitrootlogin without-password. Дашборд и nginx active, `mydash.asia` отвечает 307, как раньше.

**fail2ban:** не ставили (решение пользователя): когда пароль закрыт, подбирать нечего.

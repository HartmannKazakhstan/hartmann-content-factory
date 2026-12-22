# Восстановление из Резервной копии

Копии делает сервис (тикет 33, `src/services/backup.ts`): каждую ночь в 03:00 по Астане и по кнопке
Настройки → «Хранение и копии» → «Сделать сейчас».

- **Что внутри:** `content-factory.db` (снимок базы, проверен перед шифрованием), `.env` (все ключи) и `README.txt`
  (когда сделана, сборка, номер схемы базы). Файлы Видео не копируются — они на Площадках (тикет 15).
- **Шифрование:** `age` открытым ключом `/opt/content-factory/backup.pub`. Закрытый ключ есть только у пользователя
  (менеджер паролей), на сервере его нет — сервер свою копию расшифровать не может.
- **Где лежат:** 7 последних — на сервере в `/opt/content-factory/backups/copies/`
  (`content-factory-ГГГГ-ММ-ДД-ЧЧММ.tar.age`); 30 последних — в Telegram, в личном чате бота с Админом,
  выбранным в «Куда присылать копии».
- **Проверка:** раз в месяц сервис сверяет контрольную сумму последней копии, смотрит, что ночные копии идут и уходят в
  Telegram, и присылает Уведомление. Кнопка «Проверить» — то же самое сейчас.

## Расшифровать копию на ПК (Windows)

Нужна программа `age` (с github.com/FiloSottile/age, раздел Releases, `age-…-windows-amd64.zip`) и файл закрытого
ключа (строка `AGE-SECRET-KEY-1…`, сохранить в `ключ.txt`, никуда не пересылать).

```powershell
age.exe -d -i ключ.txt -o копия.tar content-factory-2026-12-23-0300.tar.age
tar -xf копия.tar
```

Появятся `content-factory.db`, `.env`, `README.txt`. Базу можно открыть любым просмотрщиком SQLite
(например, DB Browser for SQLite) — так проверяется, что копия годная. `.env` содержит ключи: после проверки удалить.

## Восстановить сервер из копии

Нужен доступ root по SSH (ключ).

1. **Остановить службы:** `systemctl stop content-web content-worker`.
2. **Отложить текущее:** `mkdir -p /root/before-restore && cp -a /opt/content-factory/data/content-factory.db* /opt/content-factory/.env /root/before-restore/`.
3. **Взять копию** (из Telegram или с сервера `backups/copies/` через `scp`) и расшифровать **на ПК**, как выше.
   Закрытый ключ на сервер не копировать.
4. **Залить на сервер** `content-factory.db` и `.env` (`scp`), затем:
   ```sh
   rm -f /opt/content-factory/data/content-factory.db-wal /opt/content-factory/data/content-factory.db-shm
   mv content-factory.db /opt/content-factory/data/content-factory.db
   mv .env /opt/content-factory/.env
   chown content:content /opt/content-factory/data/content-factory.db /opt/content-factory/.env
   chmod 600 /opt/content-factory/.env
   ```
5. **Запустить:** `systemctl start content-web content-worker`; проверить `curl -s 127.0.0.1:3100/api/health`
   (`schema` не меньше, чем в `README.txt` копии) и вход в панель.
6. Если копия старее текущей сборки — ничего не делать: миграции только добавляют, новая сборка поднимет базу сама.
   Если сборка старее копии — «Обновление сервера» → `deploy` текущей `main`.
7. Файлы Видео, загруженные после копии, остались на диске; Видео, которых нет в копии, в панели не появятся —
   их файлы в `data/videos/<номер>/` можно удалить вручную.
8. Записать в тикет (или Журнал): когда, из какой копии, что потеряно между копией и сбоем.

Быстрый откат только кода (без базы) — «Обновление сервера» → `rollback`; копия базы перед каждым обновлением лежит в
`/opt/content-factory/backups/pre-update/<сборка>/`.

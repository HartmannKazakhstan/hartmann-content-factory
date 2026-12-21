# Контент-завод — код сервиса

Одна программа на TypeScript (Node 22). Из неё собираются две службы сервера (тикет 16):

| Файл | Служба | Что делает |
|---|---|---|
| `dist/web.js` | `content-web` | панель (Fastify API + React-статика из `dist/public`), позже — бот |
| `dist/worker.js` | `content-worker` | планировщик, загрузки на Площадки, ИИ |

База — SQLite через встроенный `node:sqlite` (без нативных модулей), миграции в `src/db/migrations.ts`
применяются сами при запуске. Сборка — `esbuild` в один файл на службу, `node_modules` на сервере не нужны.

## Запустить локально

Нужен Node 22.13+ (или 24).

```powershell
cd app
npm install
npm test            # автотесты (внешние API — заглушки, наружу ничего не уходит)
npm run dev:web     # API на http://127.0.0.1:3100, база в ../data/content-factory.db
npm run dev:panel   # панель на http://localhost:5173 (запросы /api идут на dev:web)
```

Проверить сборку как на сервере: `npm run build`, затем `npm run start:web` — панель и API на http://127.0.0.1:3100.

Настройки через окружение: `PORT` (3100), `HOST` (127.0.0.1), `DATABASE_PATH` (`../data/content-factory.db`), `PUBLIC_DIR`.

## Устройство

```
src/
  web.ts, worker.ts      точки входа служб
  server.ts              Fastify: /api/health, статика панели
  config.ts              настройки из окружения
  db/                    открытие базы и миграции
  domain/                правила: статусы Видео и Публикации, права, Слоты, Режим публикации
  platforms/adapter.ts   адаптер Площадки и FakeAdapter для тестов
web/                     React-панель (Vite)
test/                    автотесты (Vitest)
deploy/server/           скрипты на сервере для обновления (см. ниже)
```

Новая миграция — новый элемент в конце `migrations` со следующим номером. Старые не менять:
откат на прошлую сборку работает с уже обновлённой базой, поэтому миграции только добавляют.

## Автотесты и обновление сервера (GitHub Actions)

- **Тесты** (`.github/workflows/ci.yml`): каждый push в `main` — `typecheck`, `test`, `build`. Сервер не трогается.
- **Обновление сервера** (`.github/workflows/deploy.yml`): только вручную —
  GitHub → Actions → «Обновление сервера» → Run workflow, или
  `gh workflow run deploy.yml -R HartmannKazakhstan/hartmann-content-factory -f action=deploy`.
  - `deploy` — собрать и протестировать на машине GitHub, отправить архив `dist/` на сервер;
  - `rollback` — вернуть прошлую сборку;
  - `status` — что сейчас стоит.

На сервере (`/opt/content-factory/app`):

```
releases/<время>-<sha>/   последние 3 сборки
dist -> releases/...      текущая (её запускают content-web и content-worker)
```

Шаги `deploy`: распаковать архив от пользователя `content` → остановить службы → копия базы в
`/opt/content-factory/backups/pre-update/<сборка>/` (хранятся 3) → переключить `dist` → запустить службы →
дождаться `/api/health` с новой сборкой. Не ответила за 30 с — сами возвращаемся на прежнюю.

### Ключ обновлений

Отдельный пользователь `content-deploy` и ключ SSH только для GitHub Actions:

- в `authorized_keys` — `restrict,command="/usr/local/bin/content-deploy-gate"`: оболочки нет,
  проброса портов и терминала нет, выполняется только `deploy <sha>`, `rollback` или `status`;
- `sudo` разрешён только на `/usr/local/sbin/content-release` (`deploy/server/sudoers-content-deploy`);
- скрипт трогает только `/opt/content-factory/app`, копию базы и службы `content-web`/`content-worker`.

Секреты репозитория (задаются через `gh secret set`, в чат не попадают):
`DEPLOY_SSH_KEY` (закрытый ключ), `DEPLOY_HOST`, `DEPLOY_KNOWN_HOSTS`.

Установка на сервер (от root, один раз):

```bash
install -m 755 content-deploy-gate /usr/local/bin/
install -m 700 content-release /usr/local/sbin/
install -m 440 sudoers-content-deploy /etc/sudoers.d/content-deploy && visudo -cf /etc/sudoers.d/content-deploy
useradd --system --create-home --home-dir /var/lib/content-deploy --shell /bin/sh content-deploy
install -d -m 700 -o content-deploy -g content-deploy /var/lib/content-deploy/.ssh
echo 'restrict,command="/usr/local/bin/content-deploy-gate" <открытый ключ>' > /var/lib/content-deploy/.ssh/authorized_keys
chown content-deploy: /var/lib/content-deploy/.ssh/authorized_keys && chmod 600 /var/lib/content-deploy/.ssh/authorized_keys
```

# Живой каталог MyDoc API и готовность к пилотированию (`LIVE-READ-PILOT`)

Документ описывает архитектуру безопасного шлюза чтения живого тестового стенда MyDoc API v1.1.0, процедуру развёртывания в 1 процесс без автоскейлинга, проверку мобильных сборок Android / iOS и регламент пилотного запуска у заказчика (ТОО «La Fiesta Petro» · проект MyDoc).

---

## 1. Архитектура и границы безопасности

Мобильные сборки (`Android APK` и `iOS Expo Go`) **никогда** не обращаются напрямую к `https://api.my-doc.kz` и **не содержат** токенов подписчика, паролей или персональных данных:

1. **Изоляция секрета подписчика:** заголовок `Authorization` (сырой токен подписчика MyDoc без префикса `Bearer`) хранится исключительно в секретах окружения серверного процесса (`MYDOC_SUBSCRIBER_TOKEN`).
2. **Единая FIFO-очередь 1 запрос / 2 секунды (`sharedMyDocPacer`):** все запросы к стенду MyDoc проходят через единую последовательную очередь внутри **одного** процесса Node 22.13+ / 24 LTS (`numInstances: 1` / `numReplicas: 1`). Веерные параллельные опросы исключены.
3. **Кэш 60 секунд + Single-Flight дедупликация:** повторные запросы жюри и команды к `/v1/live/branches`, `/v1/live/services`, `/v1/live/staff`, `/v1/live/availability` отдаются из памяти мгновенно (`cached: true`), а одновременные запросы разных устройств склеиваются в один поход в МИС.
4. **Строгое обезличивание и фильтрация полей на сервере:**
   - из `/api/branches` удаляются `bin`, `director` и любые 12-значные идентификаторы;
   - из `/api/bookingstaff` полностью удаляются `fullname` (ФИО реальных врачей) и `photo`, специалистам присваиваются нейтральные метки `Специалист #1`, `Специалист #2` (даже если фамилия попала в поле должности, она вычищается);
   - разрешены только согласованные тестовые филиалы (`MYDOC_ALLOWED_BRANCH_IDS=2,19`), любой другой `branch_id` получает `HTTP 403`;
   - любые прямые пути `/api/*` закрыты (`HTTP 404`), любые `POST` в режиме каталога отклоняются (`HTTP 405`).
5. **Даты и время строго в UTC+5 (`Asia/Almaty`):** формат `YYYY-MM-DD` и `HH:MM` без `Z` и смещений; длительность услуги сверяется с шириной окна (`to - from >= requiredDurationSeconds`).
6. **Честная обработка ошибок (нулевой тихий откат в мок):** при авиарежиме или недоступности шлюза экран показывает явное предупреждение с кнопкой «Повторить» и никогда не подменяет живой ответ синтетическими данными.

---

## 2. Запуск постоянного HTTPS-шлюза (1 процесс Node 24 LTS)

### Локально или на VPS / Docker

```sh
docker build -t omn10pus-mydoc-gateway .
docker run -d --name omn10pus-mydoc-gateway --restart unless-stopped \
  -p 18874:18874 \
  -e HOST=0.0.0.0 \
  -e PORT=18874 \
  -e MYDOC_SUBSCRIBER_TOKEN="<СЕКРЕТНЫЙ_ТОКЕН_ПОДПИСЧИКА_БЕЗ_BEARER>" \
  -e MYDOC_ALLOWED_BRANCH_IDS="2,19" \
  -e MYDOC_ALLOW_PUBLIC_TEST_CATALOG="1" \
  omn10pus-mydoc-gateway
```

Или напрямую через Node 22.13+ / 24 LTS:

```sh
HOST=0.0.0.0 PORT=18874 \
MYDOC_SUBSCRIBER_TOKEN="<СЕКРЕТ>" \
MYDOC_ALLOWED_BRANCH_IDS=2,19 \
MYDOC_ALLOW_PUBLIC_TEST_CATALOG=1 \
node backend/mydoc-live-read-cli.mjs --live-read --public-test-catalog
```

### Render / Railway (готовые конфиги в корне репозитория)
- `render.yaml` (`numInstances: 1`, `healthCheckPath: /health`)
- `railway.json` (`numReplicas: 1`, `healthcheckPath: /health`)
- Единственный секрет, задаваемый вручную в панели хостинга: `MYDOC_SUBSCRIBER_TOKEN`.

### Инструментальная проверка развёрнутого шлюза

```sh
export PILOT_ORIGIN='https://<ваш-домен-шлюза>'
node scripts/verify-live-gateway.mjs "$PILOT_ORIGIN"
```

Скрипт проверяет `/health` (`writeEnabled=false`), оба филиала, `cached=true` на втором запросе, отсутствие `bin`/`director`/`fullname`, цепочку `services -> staff -> availability` и негативные гарды (`POST -> 405`, `/api/appointments -> 404`, `branch_id=999 -> 403`).

---

## 3. Выпуск изолированных мобильных сборок с `PILOT_ORIGIN`

Фоллбэк `6aee3bbafe24` (`android-qa-6aee3bb` и `/ios/4ec55132dd767993cb08/`) остаётся нетронутым. Новые сборки выпускаются строго рядом:

### iOS (Expo Go · SDK 58, отдельная папка `/ios/<REV>/`)

```sh
node scripts/iphone-release.mjs build --pilot-origin "$PILOT_ORIGIN" --out-dir dist-iphone-pilot https://omn10pus-medtech-demo.vercel.app/ios/
node scripts/iphone-release.mjs check --pilot-origin "$PILOT_ORIGIN" --out-dir dist-iphone-pilot https://omn10pus-medtech-demo.vercel.app/ios/
# После копирования ТОЛЬКО новой папки dist-iphone-pilot/ios/<REV>/ рядом с /ios/4ec55132dd767993cb08/:
node scripts/iphone-release.mjs check-public --pilot-origin "$PILOT_ORIGIN" --out-dir dist-iphone-pilot https://omn10pus-medtech-demo.vercel.app/ios/
```

### Android (`arm64-v8a` release APK через GitHub Actions)

Запустите workflow на изолированной ветке `verify/android-pilot-*` (или через `workflow_dispatch` с параметром `pilot_origin=$PILOT_ORIGIN`), который проверяет `npm ci`, `npm run typecheck`, `npm test`, собирает подписанный `arm64-v8a` APK и публикует его в отдельный prerelease-тег `android-pilot-<short_sha>`.

---

## 4. Опциональная закрытая сверка и контролируемая запись (Волна 2A)

По умолчанию `readbackEnabled=false` и `writeEnabled=false`.
- **Точечная сверка уже созданного визита (`GET /v1/pilot`):** включается только при `MYDOC_ENABLE_READBACK=1` и отдельном `MYDOC_READBACK_ACCESS_CODE` (`Bearer`, 24–128 символов), сверяя ровно одну строку `GET /api/journal` без выдачи `patient_id` или токена.
- **Одна контролируемая запись по Сценарию А (`POST /v1/pilot/confirm`):** требует одновременно флага CLI `--enable-controlled-write`, `MYDOC_ENABLE_CONTROLLED_WRITE=1`, отдельного `MYDOC_WRITE_ACCESS_CODE`, локальной POSIX-папки `0700` (`MYDOC_WRITE_LEDGER_DIR`) и свежего 15-минутного допуска оператора. Автоповтор при таймауте запрещён.

---

## 5. План пилотирования у заказчика (критерий § 6.2 Положения)

1. **Развёртывание:** один Docker-контейнер шлюза (`node:24-bookworm-slim`, ОЗУ < 128 МБ) в контуре клиники или облаке РК рядом с МИС MyDoc; мобильные клиенты подключаются по HTTPS.
2. **Существующие данные (без рискованной миграции БД):** расписания, филиалы, прайс онлайн-услуг, врачи и журнал записей остаются в действующей МИС MyDoc как единственном источнике истины; существующие пациенты связываются по штатному `cl_id` (`mp_online_access=1`).
3. **Кто и как вносит новые данные:**
   - **Администратор / регистратура:** ведёт графики врачей, длительности и цены в штатном веб-кабинете MyDoc — изменения автоматически появляются в мобильном каталоге не позднее 60 секунд.
   - **Пациент:** выбирает филиал, услугу и окно `UTC+5`, отслеживает «Путь визита» (время приёма отдельно от готовности заключения).
   - **Врач:** работает со своим филиалом, сохраняет черновик протокола (скрытый от пациента) и публикует итог визита и следующий шаг с подтверждением.
4. **Метрика успеха пилота (20 сопоставимых визитов, 10 контрольных + 10 через приложение):** снижение уточняющих звонков в регистратуру о готовности заключения минимум на 2 из 10 без ухудшения медианного времени записи; стоп-кран пилота — любой дубль записи или показ черновика до публикации.

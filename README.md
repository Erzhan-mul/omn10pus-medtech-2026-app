<div align="center">

# MyDoc · «Путь визита» — Omn10pus

**Нативное мобильное приложение (Android + iOS) с защищённым BFF-шлюзом к живому MyDoc API v1.1.0, кросс-девайс синхронизацией `Android ↔ iPhone`, серверным RBAC `HTTP 403` и двумя безотказными модулями Clinical AI**

*MedTech Hackathon 2026 · Петропавловск (SKO Hub) · Кейс ТОО «La Fiesta Petro» (MyDoc)*

[![Android ARM64 APK](https://img.shields.io/badge/Android-ARM64%20APK%20(Verified)-16A34A?style=for-the-badge&logo=android&logoColor=white)](https://github.com/Erzhan-mul/omn10pus-medtech-2026-app/releases/download/android-pilot-4c6e187/Omn10pus-4c6e187ef207-arm64-QA.apk)
[![iOS Expo Go SDK 58](https://img.shields.io/badge/iOS-Expo%20Go%20SDK%2058%20(Vercel)-0284C7?style=for-the-badge&logo=apple&logoColor=white)](https://omn10pus-mydoc-pilot.vercel.app/ios/a40695d5879c21ad6369/)
[![Pitch PDF 7 Slides](https://img.shields.io/badge/Pitch%20Deck-7%20Slides%20%2B%202%20QR-0F766E?style=for-the-badge&logo=adobeacrobatreader&logoColor=white)](https://github.com/Erzhan-mul/omn10pus-medtech-2026-app/releases/download/android-pilot-4c6e187/Omn10pus-Pitch-pilot-4c6e187.pdf)

[![Tests](https://img.shields.io/badge/Tests-132%2F132%20PASS-16A34A?style=flat-square)](#техническое-качество-и-проверка)
[![TypeScript](https://img.shields.io/badge/TypeScript-0%20Errors-2563EB?style=flat-square)](#техническое-качество-и-проверка)
[![Zero-Trust](https://img.shields.io/badge/Zero--Trust%20Audit-0%20Secrets%20%7C%200%20PII-0D9488?style=flat-square)](#архитектура-и-безопасность)
[![BFF Runtime](https://img.shields.io/badge/BFF-Node%2024%20LTS%20%7C%200%20npm%20deps-1E293B?style=flat-square)](#готовность-к-пилоту-62-и-чистота-ис-56--58)
[![IP Clean](https://img.shields.io/badge/IP%20Hygiene-MIT%20%2F%20Apache--2.0%20%7C%200%20GPL-7C3AED?style=flat-square)](#готовность-к-пилоту-62-и-чистота-ис-56--58)

</div>

---

## Команда Omn10pus

- **Аңсар** ([a4ns](https://github.com/a4ns)) — координация команды и интеграция с MyDoc.
- **Ержан Мулдаш** ([Erzhan-mul](https://github.com/Erzhan-mul)) — дизайн интерфейса и UX мобильного прототипа, проверка демо на физическом iPhone.
- **Александр** ([font-weight](https://github.com/font-weight)) — проверка демо на физическом Android.

---

## Быстрый старт для экспертного жюри (без логина и пароля)

Оба нативных приложения запускаются **за 1 тап** без аккаунта команды, без паролей и без персональных данных. Проверены на физических смартфонах Android и iPhone.

| Артефакт | Прямая ссылка (публично, без входа) | Характеристики и SHA-256 |
|---|---|---|
| **Android (ARM64 APK)** | [**Скачать Omn10pus-4c6e187ef207-arm64-QA.apk**](https://github.com/Erzhan-mul/omn10pus-medtech-2026-app/releases/download/android-pilot-4c6e187/Omn10pus-4c6e187ef207-arm64-QA.apk) | `21 916 982` Б · Android 7+ · `arm64-v8a` · SHA-256 `f3a934b8…ed3c714` ([`SHA256SUMS`](https://github.com/Erzhan-mul/omn10pus-medtech-2026-app/releases/download/android-pilot-4c6e187/SHA256SUMS)) |
| **iOS (Expo Go SDK 58)** | [**Открыть на постоянном Vercel → `/ios/a40695d5879c21ad6369/`**](https://omn10pus-mydoc-pilot.vercel.app/ios/a40695d5879c21ad6369/) | iOS 16.4+ · App Store Expo Go · `11/11` файлов `check-public` PASS · JS `1 257 198` Б |
| **Презентация (7 слайдов)** | [**Открыть Omn10pus-Pitch-pilot-4c6e187.pdf**](https://github.com/Erzhan-mul/omn10pus-medtech-2026-app/releases/download/android-pilot-4c6e187/Omn10pus-Pitch-pilot-4c6e187.pdf) | `155 081` Б · 2 крупных QR-кода (проверены `zbarimg` 2/2) · SHA-256 `7928751a…b12dbf` |
| **Полная документация** | [**`docs/CHAMPIONSHIP-V2.md`**](docs/CHAMPIONSHIP-V2.md) | Руководство жюри, архитектура, лицензии § 5.6 и пилот § 6.2 |

> **Единый отпечаток исходников `mobile` на Android и iOS:** `ecdbf0030d6adbb3fef97e261f0dde21eace73aa1ac788a438ad3a91a57855ab` (`4c6e187ef207`, `132/132` тестов).

---

## Интерфейс приложения (реальные экраны Championship v2)

<table>
  <tr>
    <td align="center" width="20%">
      <img src="docs/screenshots/01-home.png" alt="Стартовый экран 1-тап без логина" width="180" /><br />
      <sub><b>1. Старт в 1 тап</b><br />Без стены логина и ПДн</sub>
    </td>
    <td align="center" width="20%">
      <img src="docs/screenshots/02-ai-triage-live.png" alt="AI Smart Triage по живому прайсу MyDoc" width="180" /><br />
      <sub><b>2. AI Smart Triage</b><br />Подбор по живому прайсу ₸</sub>
    </td>
    <td align="center" width="20%">
      <img src="docs/screenshots/03-medcard-ai-explain.png" alt="Медкарта MyDoc status=1 и PHP serialize парсер" width="180" /><br />
      <sub><b>3. Медкарта status=1</b><br />PHP <code>serialize()</code> + <code>a:0:{}</code></sub>
    </td>
    <td align="center" width="20%">
      <img src="docs/screenshots/05-sync-doctor-ai.png" alt="Живой сервер синхронизации Android и iPhone" width="180" /><br />
      <sub><b>4. Sync Android ↔ iPhone</b><br />Роли, кассы и изоляция</sub>
    </td>
    <td align="center" width="20%">
      <img src="docs/screenshots/04-diagnostics-rbac403.png" alt="Диагностика API для жюри и doctor-scope RBAC" width="180" /><br />
      <sub><b>5. Диагностика жюри</b><br />FIFO 2 с · RBAC <code>403</code></sub>
    </td>
  </tr>
</table>

---

## Проверка за 60 секунд (4 шага)

1. **AI Smart Triage + живой каталог MyDoc API + честный офлайн:**
   Откройте **«Живой каталог MyDoc API + AI-подбор»** → нажмите чип **`УЗИ почек / поясница`** → **«Подобрать услугу»** → **«Открыть окна»**. Убедитесь в живых ценах в `₸`, слотах `UTC+5` и обезличенных специалистах (`Специалист #1/#2`) в обоих филиалах (`MD` — 19 услуг, `MD-2` — 1 услуга). Включите авиарежим: экран покажет честную ошибку с кнопкой **«Повторить»** без тихого отката в мок.
2. **Живые протоколы `/patientseeing` (`status=1`) + живые кассы `/cashboxes` + AI «Понятный протокол»:**
   Проверьте блок **«Кассы филиала · живой MyDoc»** (`MD` — 5 касс: Kaspi, Halyk, Бонусы, Алатау, Наличные; `MD-2` — 2 кассы: Наличные, Безналичный). Откройте вкладку **«Медкарта»** → реальный протокол `status=1` (распарсен из PHP `serialize()` включая пустые заголовки `a:0:{}`) → нажмите **«AI: объяснить простым языком»** (видимый PII-щит `0 ФИО · 0 ИИН/БИН · 0 телефонов`, интерактивный чек-лист и медицинский дисклеймер).
3. **Реальный серверный RBAC (`HTTP 403 BRANCH_ACCESS_DENIED`):**
   Откройте вкладку **«Диагностика»** → убедитесь в `writeEnabled=false`, матрице прав 5 обезличенных врачей (`2` в `MD+MD-2`, `3` только в `MD`) → нажмите **«Тест прав: Врач MD → филиал MD-2»** → сервер вживую вернёт **`HTTP 403 BRANCH_ACCESS_DENIED`**.
4. **Живая синхронизация Android ↔ iPhone со словом «Маяк» + AI МКБ-10:**
   Откройте **«Синхронизация Android ↔ iPhone»** на двух смартфонах.
   - **Пациент (телефон 1):** нажмите **«Записаться (синхр. с сервером)»** в `MD`.
   - **Врач `MD+MD-2` (телефон 2):** нажмите «Обновить» (запись появляется за `<1 с`), откройте реальный шаблон MyDoc, впишите слово **«Маяк»**, нажмите **«AI: структурировать + МКБ-10»** (`status=0`, код `N20.0`) → **«Сохранить черновик (скрыт)»**.
   - **Пациент (телефон 1):** нажмите «Обновить» — слова **«Маяк»** нет (сервер вырезает черновики `status=0` на проводе).
   - **Врач (телефон 2):** нажмите **«Опубликовать пациенту»** → подтвердите публикацию.
   - **Пациент (телефон 1):** нажмите «Обновить» — слово **«Маяк»** и кнопка AI-объяснения сразу видны у той же записи, а будущий визит остался в **«Предстоящих»**. В филиале `MD-2` этой записи и баланса нет.

*(Автономный режим **«На этом устройстве»** также полностью сохранён на стартовом экране.)*

---

## Архитектура и безопасность

Мобильные клиенты **никогда** не хранят токен подписчика и **никогда** не обращаются к `api.my-doc.kz` напрямую. Весь трафик проходит через однопроцессный BFF-шлюз на `Node 24 LTS` (`0` сторонних npm-зависимостей).

```mermaid
flowchart LR
    A["Android ARM64 APK\n(GitHub Releases)"] -->|HTTPS · 0 secrets| BFF
    I["iOS Expo Go SDK 58\n(Vercel CDN)"] -->|HTTPS · 0 secrets| BFF

    subgraph BFF["Single-Process BFF · Node 24 LTS (numInstances: 1 · <128 MB RAM)"]
        P["FIFO Pacer (1 req / 2 s)\n+ Single-Flight + Cache 60–120 s"]
        PHP["Byte-Aware UTF-8\nPHP serialize() Parser + a:0:{}"]
        PII["PII & Secret Scrubber\n(0 ФИО · 0 ИИН/БИН · 0 photo)"]
        SYNC["Cross-Device Sync Store\n+ RBAC HTTP 403 + Draft Filter"]
        AI["2 Zero-Fail Clinical AI\n(<50 ms · PII Shield · 103 · МКБ-10)"]
    end

    P -->|GET only · server env Authorization| MIS["MyDoc API v1.1.0\n(MD + MD-2 · writeEnabled=false)"]
```

### Ключевые гарантии безопасности (проверено Zero-Trust аудитом)
- **Секреты только на сервере:** сырой заголовок `Authorization` (без `Bearer`) живёт исключительно в серверной переменной `MYDOC_SUBSCRIBER_TOKEN`. В APK, iOS JS-бандле, PDF и Git — `0` токенов и `0` прямых URL МИС.
- **Соблюдение лимитов МИС:** единая FIFO-очередь `>= 2000 мс` между запросами, склейка параллельных запросов (Single-Flight) и кэш `60 с` (каталог) / `120 с` (протоколы и кассы).
- **Байтовый UTF-8 парсер `PHP serialize()`:** [backend/php-serialize.mjs](backend/php-serialize.mjs) без `eval`/`Function`, режет кириллицу по байтам UTF-8 (`Buffer.from`), сохраняет пустые заголовочные группы `a:0:{}`, очищает HTML-таблицы и защищён лимитами `2 MiB` / глубина `64` / `10k` узлов + защитой от `__proto__`.
- **Обезличивание на сервере:** вырезаются `fullname`, `photo`, `bin`, `director`, `patient_id`, `user_id`, `token`, 12-значные ИИН/БИН, телефоны и email.
- **Жёсткие HTTP-гарды:** `POST /v1/live/* → 405`, `GET/POST /api/* → 404`, чужой `branch_id=999 → 403`, доступ врача MD к MD-2 `→ 403 BRANCH_ACCESS_DENIED`.
- **Защита от дублей записи:** атомарный POSIX-ledger (`0700`, `O_EXCL + fsync`) запрещает авторетрай `POST /appointments` при сетевом таймауте до сверки `GET /journal`.

---

## Честная матрица 4 контуров

| Контур | Что работает | Источник и честные границы |
|---|---|---|
| **1. Живой MyDoc API v1.1.0 (read-only)** | 2 филиала (`MD` 19 услуг, `MD-2` 1 услуга), цены в `₸`, слоты `UTC+5`, `12` опубликованных протоколов `/patientseeing` (`status=1`, `43/43` секций), `7` шаблонов врача, живые `/cashboxes` (`5` в `MD` vs `2` в `MD-2`), матрица прав `5` врачей | Живой тестовый API MyDoc через наш BFF (`writeEnabled=false` — публичные сборки не спамят общую МИС) |
| **2. Серверная синхронизация + RBAC 403** | Живой обмен `Android ↔ iPhone` за `<1 с`, скрытие черновиков `status=0` на сервере, 2-шаговая публикация без закрытия предстоящего визита, изоляция балансов/визитов филиалов, реальный `HTTP 403` | Серверный слой расширения Omn10pus (`mode: "server-sync"`, `mydocWriteEnabled: false`); отдельно подтверждён **1 прямой тестовый `POST /appointments` (MD, 13.12.2026 09:00–09:30 UTC+5) + read-only `GET /journal`** |
| **3. Два модуля Clinical AI** | **AI Smart Triage** (симптом RU/KZ → живые услуги MyDoc с ценами и флагом `103`) + **AI «Понятный протокол»** (PII-щит + чек-лист) и **AI-структурирование + МКБ-10** (строго в черновик `status=0`) | Локальный клинический NLP-движок в BFF (`<50 мс`, `0` отказов, `0` передачи ПДн в облако) + готовый опциональный hybrid LLM-слот (`OMN10PUS_AI_API_KEY`) только для обезличенного текста |
| **4. Пробелы API v1.1.0** | Вход пациента/врача (WhatsApp/пароль), права врача на уровне МИС, запись протокола в МИС, скачивание PDF/УЗИ, отмена/перенос и push | Честно задокументировано в [`docs/REVIEW.md`](docs/REVIEW.md) и [`docs/CHAMPIONSHIP-V2.md`](docs/CHAMPIONSHIP-V2.md); UI и контракты готовы к подключению сразу после выхода методов |

---

## Готовность к пилоту (§ 6.2) и чистота ИС (§§ 5.6, 5.8)

- **Развёртывание за 15 минут:** готовые [`Dockerfile`](Dockerfile) (`node:24-bookworm-slim`, `<128 МБ ОЗУ`, `0` сторонних npm в BFF), [`render.yaml`](render.yaml) (`numInstances: 1`) и [`railway.json`](railway.json) (`numReplicas: 1`).
- **0 миграции существующих данных:** МИС MyDoc остаётся единственным источником истины; существующие пациенты связываются по штатному `cl_id` (`mp_online_access=1`).
- **Регистратура ничего не меняет:** расписание, услуги и кассы ведутся в MyDoc как обычно и обновляются в мобильных приложениях за 60–120 секунд.
- **Дизайн пилота (20 визитов):** целевая метрика — снижение уточняющих звонков в регистратуру на `>= 2` из 10; жёсткий стоп-критерий при первом же дубле или показе черновика.
- **Юридическая чистота ИС (§§ 5.6, 5.8):** проверены все `9` prod-зависимостей, `2` dev-зависимости и всё дерево `package-lock.json` (`524` пакета) — **0 обязательных GPL/AGPL/LGPL/SSPL**, 100% пермиссивный стек (`MIT`, `Apache-2.0`, `BSD-3-Clause`, `OFL-1.1`). Подробный реестр — в [`docs/CHAMPIONSHIP-V2.md`](docs/CHAMPIONSHIP-V2.md).

---

## Техническое качество и проверка

**Ручная проверка Android:** [Александр (@font-weight)](https://github.com/font-weight) проверил демо `6aee3bb` на физическом Android и [зафиксировал результат в Issue №1](https://github.com/Erzhan-mul/omn10pus-medtech-2026-app/issues/1#issuecomment-7670674171). Этот прогон не относится к сборке `4c6e187`.

```bash
# 1. Установка зависимостей и полная проверка (Node 22.13+ / 24 LTS)
npm ci --no-audit --no-fund
npm run typecheck    # 0 ошибок TypeScript
npm test             # 132/132 автотестов PASS (0 внешних вызовов)

# 2. Последовательная проверка живого BFF-шлюза (read-only)
node scripts/verify-live-gateway.mjs "https://<your-gateway-origin>"
node scripts/verify-championship-v2.mjs "https://<your-gateway-origin>"

# 3. Запуск одного экземпляра BFF в Docker (<128 МБ ОЗУ)
docker build -t omn10pus-mydoc-bff .
docker run --rm -p 8787:8787 \
  -e MYDOC_SUBSCRIBER_TOKEN="<server-only-token>" \
  -e MYDOC_ALLOWED_BRANCH_IDS="2,19" \
  -e MYDOC_ALLOW_PUBLIC_TEST_CATALOG="1" \
  omn10pus-mydoc-bff
```

### Структура репозитория
- `App.tsx`, `ui/` — React Native + TypeScript (Expo SDK 58): `MyDocPilot.tsx` (каталог + AI Triage + Медкарта + Диагностика), `ChampionshipSync.tsx` (`Android ↔ iPhone` + RBAC `403` + AI МКБ-10), `Patient.tsx`, `Doctor.tsx`, `mydoc-championship-client.ts`, `mydoc-live-client.ts`.
- `backend/` — 0-зависимый BFF Node 24 LTS: `mydoc-live-read.mjs`, `mydoc-clinical.mjs`, `php-serialize.mjs`, `sync-store.mjs`, `clinical-ai.mjs`, `mydoc-transport.mjs`, `mydoc-booking-proof.mjs` и `132` автотеста (`*.test.mjs`).
- `scripts/` — воспроизводимая сборка и верификация iOS (`iphone-release.mjs`) и последовательные смоук-проверки BFF (`verify-live-gateway.mjs`, `verify-championship-v2.mjs`).
- `docs/` — [`CHAMPIONSHIP-V2.md`](docs/CHAMPIONSHIP-V2.md), [`REVIEW.md`](docs/REVIEW.md), [`MYDOC-CONTRACT.md`](docs/MYDOC-CONTRACT.md), [`LIVE-READ-PILOT.md`](docs/LIVE-READ-PILOT.md), [`DEMO.md`](docs/DEMO.md), [`IPHONE.md`](docs/IPHONE.md).

---

## Релизы и стабильный фоллбэк

- **Основной релиз (Latest):** [`android-pilot-4c6e187`](https://github.com/Erzhan-mul/omn10pus-medtech-2026-app/releases/tag/android-pilot-4c6e187) — Championship v2 (Android ARM64 APK + Pitch PDF + `SHA256SUMS`) + постоянный iOS [`omn10pus-mydoc-pilot.vercel.app/ios/a40695d5879c21ad6369/`](https://omn10pus-mydoc-pilot.vercel.app/ios/a40695d5879c21ad6369/).
- **Резервный автономный релиз:** [`android-qa-6aee3bb`](https://github.com/Erzhan-mul/omn10pus-medtech-2026-app/releases/tag/android-qa-6aee3bb) — стабильный фоллбэк `6aee3bbafe24` + версионный iOS [`omn10pus-medtech-demo.vercel.app/ios/4ec55132dd767993cb08/`](https://omn10pus-medtech-demo.vercel.app/ios/4ec55132dd767993cb08/) *(не использовать устаревший корневой `/ios/`)*.

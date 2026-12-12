# HTTP API и NEXUS LINK

Контракт Foundation и CORE v1. Реальный охват проверять по [состоянию](PROJECT_STATE.md) и `apps/web/app/api/v1/`. Корень `/api/v1`, UTF-8 JSON, приватные ответы без кэширования. Сервер извлекает владельца из проверенной сессии. Клиент не назначает себе owner_id. Для записи обязателен совпадающий Origin.

| Метод и путь | Вход | Ответ при успехе |
| --- | --- | --- |
| GET /health | Публичный, без тела | 200 `{"status":"ok"}` означает только ответ HTTP-процесса |
| POST /session | email, password, code из приложения TOTP | 200 `{"ok":true}`, HttpOnly cookie. Тело не возвращает сессию |
| DELETE /session | Без тела | 200 `{"ok":true}` после выхода |
| GET /dashboard | Приватный | 200 со снимком настроек, справочников и последних событий |
| PUT /settings | Все поля ниже, включая текущую revision | 200 с актуальной строкой настроек. Версия меняется при изменении данных |
| PUT /layout | layout и текущая revision | 200 с актуальными базовыми настройками. Перечитать GET /dashboard для полного результата |
| PUT /channels | channels и текущая revision | 200 с базовыми настройками. Каналы входят в общую ревизию |
| GET /notifications | level, state, before по необходимости | 200 с items (до 20 записей) и next (UUID для следующей страницы или null) |
| PUT /notifications | id (UUID уведомления), read (boolean) | 200 с ok=true, 404 для отсутствующей или недоступной записи |
| GET /projects | id и offset по необходимости | 200 со списком проектов, включая архив. С id возвращает подробности одной карточки |
| GET /tasks | id проекта и offset по необходимости | 200 с проектами вне архива, их этапами и задачами |
| POST /projects | Команда проекта, этапа, материала или связи с моделью | 200 с результатом и новой ревизией |
| POST /tasks | Создание, редактирование или смена колонки | 200 с результатом и ревизией проекта |
| GET /components | Необязательный id модели либо after | 200 с items и курсором next. По id выдаются также партии, назначения, связи и история |
| POST /components | Команда Arsenal, ключ повтора и текущая версия модели при изменении | 200 с идентификаторами, revision и replayed |

Пример входа в PUT /settings для локальной разработки

```json
{
  "display_name": "Инженер",
  "timezone": "Asia/Bishkek",
  "clock_seconds": true,
  "show_catalog": true,
  "revision": 1
}
```

Допустимые пояса первой версии — Asia/Bishkek, Asia/Almaty, Europe/Moscow и UTC. Неизвестные поля отклоняются. При конфликте клиент перечитывает снимок и повторно согласует правку. Не повторять запись вслепую.

Ошибки возвращаются в виде `{"error":{"code":"CONFLICT","message":"…"}}`. Коды HTTP 400 для неверного JSON или значений, 401 для отсутствующей сессии или неудачного входа, 403 для запрещённого доступа, 409 для конфликта версии, 429 для ограничения частоты, 503 для недоступной зависимости. Не передавать клиенту исключения SDK, SQL, cookie и детали учётной записи.

## Реализованный формат снимка

Источник типов — `packages/core/index.ts`. На верхнем уровне GET /dashboard возвращает workspace (имя), settings (структура PUT), local (флаг лаборатории), fetchedAt (серверное время снимка), projects (id, name, nullable status), components (id, name, nullable quantity) и events (id, type, created_at). Списки отражают записи справочников. События отсортированы от новых к старым, максимум 20. Отдельного GET /events пока нет.

Дополнительные поля GET /dashboard включают layout, channels, openTasks (число незавершённых задач проектов вне архива), unread (число непрочитанных) и recent (до трёх последних уведомлений).

- layout.active — UUID v4 выбранного профиля. В layout.profiles от 1 до 6 объектов с уникальными id, name и упорядоченным массивом widgets. Уникальность имени без учёта регистра, длина 1–32. Виджет содержит уникальный в профиле id (catalog, connections, events, summary или notifications) и size (half либо full). Пустой массив скрывает все виджеты.
- channels.inbox и channels.banner — логические значения. Баннер требует включённых входящих. Смена каналов не создаёт уведомление о самой смене.
- GET /notifications принимает level из all, info, warning, critical и state из all, read, unread. По умолчанию оба all. Для следующей страницы передать значение next как before. При смене фильтра начинать сначала. Уведомление содержит id, event_id, type, level, created_at и nullable read_at. Время прочтения назначает БД.

Верхняя граница JSON — 24 576 байт для POST /components, 12 288 байт для POST /projects и /tasks и 4096 байт для остальных записей. Для текущего экземпляра HTTP-процесса действуют окна по 60 секунд на 10 попыток входа, 60 правок и 180 чтений снимка, входящих, проектов, задач или оборудования. Общий лимит для всех процессов ещё предстоит проверить в I-04. При отсутствии серверной конфигурации dashboard возвращает 503 с кодом CONFIG. В лаборатории вход отключён, контекст тестовый.

## Проекты и задачи

Строгие типы входа и данных находятся в [packages/core/projects.ts](../packages/core/projects.ts). Чтение возвращает `{items,next}`. Отбор по id (UUID) необязателен. Сортировка по UUID, offset с нуля, максимум 100000. Клиент читает по 40 проектов до next=null, затем фильтрует и сортирует локально. Неизвестный id даёт 404. Карточка содержит поля проекта, revision, archived_at, open, total и UUID связанных компонентов. На доске и в подробной карточке заполняются tasks и milestones. Только по id выдаются stock (распределения с component_id, reserved и issued), resources и до 50 последних activity, без текстов прежних версий.

Каждая команда содержит action и новый request_id (UUID v4). Кроме project.create требуются project_id и положительная текущая revision. Для уже существующего дочернего объекта или модели обязателен также id. Команды create и update передают полный объект fields.

| Действия | Дополнительные поля |
| --- | --- |
| project.create, project.update | name, description, category, priority, status, due_on, budget. Статус из §7.3 кроме Archived, приоритет и статус могут быть null |
| project.archive, project.restore | Нет. Архив закрыт для всех других изменений |
| task.create, task.update | title, description, priority, stage, due_on, milestone_id (UUID этапа этого проекта или null) |
| task.move | stage напрямую, без fields |
| milestone.create, milestone.update | title, due_on, completed (boolean) |
| resource.create, resource.update | title, kind (device, document, repository, contact, experiment, link), url (HTTPS без учётных данных или null) |
| resource.hide, resource.restore, component.link, component.unlink | Только общие поля и id |

Имя или заголовок 1–120 символов, категория до 48, описание до 1500. due_on — YYYY-MM-DD либо null. budget — неотрицательная десятичная строка KGS до 12 цифр и двух знаков после точки либо null. Приоритеты low, normal, high, urgent. Колонки todo, doing и done.

Успех возвращает id объекта, project_id, revision и replayed. При потере ответа повторять ту же команду с тем же request_id. Повтор зафиксированного изменения отдаёт первый результат с replayed=true. Перенос в ту же колонку без изменений не создаёт события. При 409 KEY_REUSED нельзя применить ключ к другой команде. NAME_TAKEN учитывает архив. При PROJECT_CONFLICT или ARCHIVED перечитать карточку и согласовать правку с новой версией. Лента отражает операции с проектами без автоматической внешней доставки.

## Arsenal

Схемы в [packages/core/arsenal.ts](../packages/core/arsenal.ts). GET /components возвращает модели в порядке UUID, до 40 за запрос. Для следующей страницы передать next в after, остановиться при null. Параметр id не совмещается с after. Запрос неизвестной модели даёт 404. Базовая строка содержит поля модели, id, revision, quantity (всего), available (свободны), reserved, issued, known_cost (стоимость по известным ценам), unpriced (штук без цены). До первой партии четыре количества и стоимость равны null. Указание id также наполняет batches, allocations, links и history. Выдача и резерв считаются по активным назначениям. В архиве проекта они остаются видимыми.

Каждый POST /components содержит action и request_id (UUID v4). Во всех командах кроме component.create нужны component_id и revision. При изменении модели или партии передавать fields целиком. Количество целое, в назначении или возврате строго положительное. Число экземпляров модели ограничено диапазоном int4.

| Действия | Дополнительные поля |
| --- | --- |
| component.create, component.update | fields с name (1–160), model и manufacturer (до 120), category (до 64), specs и notes (до 1500), datasheet и photo (HTTPS без реквизитов, до 600, либо null) |
| batch.create, batch.update | fields с label (1–80), quantity (от нуля), location (до 120), purchased_on (YYYY-MM-DD либо null), unit_cost (строка в сомах с точностью до тыйына либо null), condition (unknown, new, good, repair, broken). Для обновления также batch_id |
| stock.allocate | batch_id, project_id, quantity и state (reserved или issued) |
| stock.issue | allocation_id существующего резерва. Переводит весь оставшийся резерв в выданные экземпляры |
| stock.release | allocation_id и quantity. Допускает частичный возврат или снятие части резерва |

Успех возвращает component_id, batch_id и allocation_id (последние два могут быть null), revision и replayed. Повтор с тем же request_id и содержимым возвращает прежний результат. HTTP 409 для KEY_REUSED, MODEL_TAKEN, BATCH_TAKEN, ARCHIVED, STOCK_CONFLICT (перечитать данные и согласовать новую правку), STOCK_SHORT (недостаточное количество) и STOCK_BUSY (правка затронула бы занятые экземпляры). При ошибке склад и история не меняются.

## Планируемые группы (§32)

- II — contacts, documents, relationships, interactions, events. Списки с ограничением размера страницы, непрозрачным курсором по паре времени и UUID, фильтрами в пределах доступного пространства.
- III–IV — devices, telemetry, commands и displays. Web принимает разрешённую команду с ключом идемпотентности. В транзакции сохраняет намерение и событие. HTTP 202 возвращает commandId и статус queued. Отдельный Gateway забирает задание по ограниченной роли, сверяет срок и права, публикует [MQTT](MQTT.md). Обновление через ACK, UI читает GET /commands/{id}. Результат доставки брокеру не подтверждает исполнение.
- V–VIII — transactions, integrations, protocols, внешняя доставка уведомлений и memories. Для критических операций хранить ключ, идентификатор владельца, вид действия, отпечаток входа и результат в БД. Тот же ключ с другим входом даёт 409. Лимиты выпуска применять до дорогостоящих действий.
- Gateway передаёт телеметрию, статусы и подтверждения через выделенные функции приёма с разрешениями только на назначенные устройства. Устройство и браузер не получают доступа к роли Gateway.

## Внутреннее событие

```ts
interface NexusEvent {
  id: string
  schemaVersion: 1
  type: string
  source: string
  subjectId?: string
  correlationId?: string
  timestamp: string
  payload: Record<string, unknown>
}
```

Время берётся из created_at в UTC, преобразование snake_case в camelCase выполняет адаптер LINK. workspace_id определяет область маршрутизации на сервере. Foundation хранит `workspace.created`, `settings.updated`, `layout.updated` и `channels.updated`. Последующие типы — §31.3. Consumer сверяет версию и разрешённый тип. Повтор отбрасывает по паре подписчик + id. Неизвестную версию изолирует до совместимого обновления.

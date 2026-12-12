# HTTP API и NEXUS LINK

Контракт NEXUS OS v1. Реальный охват проверять по [состоянию](PROJECT_STATE.md) и `apps/web/app/api/v1/`. Корень `/api/v1`, UTF-8 JSON, приватные ответы без кэширования. Сервер извлекает владельца из проверенной сессии. Клиент не назначает себе owner_id. Для записи обязателен совпадающий Origin.

| Метод и путь | Вход | Ответ при успехе |
| --- | --- | --- |
| GET /health | Публичный, без тела | 200 `{"status":"ok"}` означает только ответ HTTP-процесса |
| POST /setup | Только приватный локальный dev. enroll с email и password. Поле invite содержит сессию приглашения или восстановления первого входа. При возобновлении с сохранённым паролем поле отсутствует. verify с ticket и code | Одноразовая настройка TOTP. QR и ticket действуют для этого процесса в течение 5 минут. После подтверждения требуется обычный вход |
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
| GET /contacts, /documents | id либо after, оба необязательны | 200 с items и next, карточка по id включает историю |
| POST /contacts, /documents | Команда карточки соответствующего вида | 200 с id, revision и replayed |
| GET /devices | id либо after, оба необязательны | 200 с items и next. По id доступны история и версии конфигурации |
| POST /devices | Команда реестра, максимум 4096 байт | 200 с id, revision и replayed |
| POST /commands | type=device.ping либо display.apply, deviceId, request_id | 202 с состоянием команды |
| GET /commands | Обязательный id команды | 200 с состоянием запроса |
| GET /graph, POST /graph | Чтение узлов или изменение позиции и ручной связи | 200 со страницей либо revision и replayed |
| GET /search, /timeline | Строка поиска либо фильтр хронологии | 200 с items и next |
| GET /interactions | Фильтры ленты или один id | 200 с items и next, по id возможен 404 |
| GET /relationships | entityId, необязательные includeArchived и after | 200 с направленными связями и next |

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

Дополнительные поля GET /dashboard включают layout, channels, openTasks (число незавершённых задач проектов вне архива), unread (число непрочитанных) и recent (до трёх последних уведомлений). С 009 поле latestDevice содержит id и name последнего видимого зарегистрированного устройства или null. Связь с оборудованием этим не подтверждается.

- layout.active — UUID v4 выбранного профиля. В layout.profiles от 1 до 6 объектов с уникальными id, name и упорядоченным массивом widgets. Уникальность имени без учёта регистра, длина 1–32. Виджет содержит уникальный в профиле id (catalog, connections, events, summary или notifications) и size (half либо full). Пустой массив скрывает все виджеты.
- channels.inbox и channels.banner — логические значения. Баннер требует включённых входящих. Смена каналов не создаёт уведомление о самой смене.
- GET /notifications принимает level из all, info, warning, critical и state из all, read, unread. По умолчанию оба all. Для следующей страницы передать значение next как before. При смене фильтра начинать сначала. Уведомление содержит id, event_id, type, level, created_at и nullable read_at. Время прочтения назначает БД.

Верхняя граница JSON — 24 576 байт для POST /components, /contacts и /documents, 12 288 байт для POST /projects и /tasks и 4096 байт для остальных записей. Для текущего экземпляра HTTP-процесса действуют окна по 60 секунд на 10 попыток входа, 60 правок и 180 чтений снимка, входящих, проектов, задач, оборудования, контактов, документов, взаимодействий, связей, графа, поиска или хронологии. Общий лимит для всех процессов ещё предстоит проверить в I-04. При отсутствии серверной конфигурации dashboard возвращает 503 с кодом CONFIG. В лаборатории вход отключён, контекст тестовый.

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

## Контакты и документы

Схемы в [packages/core/directory.ts](../packages/core/directory.ts). GET /contacts и GET /documents возвращают до 40 записей в порядке UUID, включая архив. Для продолжения передать next в after до получения null. Параметр id выбирает одну запись и несовместим с after. У каждой записи есть revision, archived_at и projects с id, name, hidden и archived. Только по id заполняется activity до 50 последних событий. При отсутствии записи нужного вида в доступном пространстве возвращается 404 MISSING.

POST принимает JSON с action, request_id (UUID v4), kind (contact для /contacts или document для /documents). Кроме create нужны id и текущая revision. Неизвестные поля в HTTP-команде отклоняются.

| Действие | Дополнительные поля и эффект |
| --- | --- |
| create | Полные fields и project_id (UUID активного проекта или null) |
| update | Полные fields. Изменения общие для всех проектов |
| link, unlink | project_id. Связать или вернуть скрытую связь, либо скрыть только эту связь |
| archive, restore | Скрыть карточку во всех проектах либо вернуть её с прежней видимостью отдельных связей |
| erase | Только архивный контакт и точное confirm со значением «УДАЛИТЬ». Удаляет поля в текущей базе |

В fields обязательны title (1–120), category (до 64), notes (до 3000), url (HTTPS без учётных данных, до 600, либо null). Для контакта добавить organization и position (до 120), phone (40), email (254). Для документа добавить folder (120) и tags (до 12 разных без учёта регистра тегов по 1–32 символа без запятых). Для незаполненных полей передаются пустые строки и пустой массив тегов.

При потере ответа повторить идентичный запрос с тем же ключом. Повтор выдаёт предыдущий результат с replayed=true. Ошибки 409 включают CARD_CONFLICT, KEY_REUSED, ALREADY_LINKED и ARCHIVED. Обновить карточку перед следующей правкой. Быстрое resource.create через /projects создаёт карточку и связь. Для общих карточек правка через resource.update отклоняется, используйте update соответствующего справочника. В приватной среде к документу можно добавить файлы.

### Приватные файлы

GET /files?document=UUID возвращает до 100 последних версий. POST по тому же адресу принимает тело файла, Content-Length до 4 500 000 байт в production или 5 МиБ в development, X-Filename с encodeURIComponent имени. Форматы PDF, PNG, JPG, TXT и MD. Проверка сигнатур или UTF-8, без перезаписи. Имя и SHA-256 определяют версию. 201 при создании, 200 при повторе. GET с дополнительным параметром file=key выдаёт вложение после проверки SHA-256. Публичных ссылок нет. Требуются вход владельца и видимый документ, проверяемый под RLS. Лаборатория возвращает CONFIG.

## Interaction Engine

[Контракт](../packages/core/interactions.ts) доступен владельцу только для чтения. Оба списка возвращают до 30 строк. Для продолжения передать next (UUID последней строки) в after с прежними фильтрами. При next=null список завершён. Неизвестные и повторные параметры дают 400.

- GET /interactions принимает отдельный id либо совместимые entityId, source (projects, inventory, directory, devices, gateway или graph), correlationId, q (1–100 символов) и after. Поиск по актуальным названиям, коду и русской подписи действия, типу связи или UUID цепочки. Общая лента идёт от новых событий к старым, цепочка по correlationId в прямом порядке.
- Поля события — id, timestamp, source, action, status, correlationId, origin, destination и relationshipType. Идентификаторы сторон находятся в origin.id и destination.id. У действия без второй стороны destination и relationshipType равны null. Этапы проверки связи имеют общий correlationId = commandId. Ожидающие этапы получают pending, успешный ответ success, ошибки и отмена failed. Остальные сохранённые действия имеют success.
- GET /relationships требует entityId и принимает after и includeArchived (0 по умолчанию или 1). Обе стороны содержат id, kind, title, archived, project_id для задачи. hidden означает скрытие самой связи, inactive учитывает также архив любой стороны. Выдача по убыванию момента создания связи. Сырые payload и metadata в ответ не входят.

## Граф и общесистемный поиск

[Контракт](../packages/core/graph.ts). Чтение возвращает items и next. Для продолжения передать UUID из next как after с исходным фильтром. Неизвестные и дублирующиеся параметры отклоняются.

- GET /graph отдаёт до 50 узлов по UUID с названием, типом, проектом задачи, координатами x и y (до перемещения null), revision и исходящими edges. У ребра есть id, target и type.
- POST /graph требует action, id исходного узла, revision (изначально 0) и request_id UUID v4. Для move передать целочисленные x и y от −100000 до 100000. Для link или unlink нужны target и type (connected_to или depends_on). Запрещены петли и изменение служебных рёбер. При потере ответа повторять исходную команду с тем же ключом. При GRAPH_CONFLICT (409) перечитать состояние. Изменение связи фиксируется в журнале, для позиции распознаётся повтор последнего перемещения узла.
- GET /search требует q длиной 1–100 символов. Возвращает до 20 объектов и событий за запрос, сначала объекты. Учитываются названия, категории, описания, модель, теги, папки, контактные поля и названия действий. Возвращается краткий результат с переходом в карточку или событие.
- GET /timeline возвращает до 50 событий в обратном порядке времени и UUID. Фильтр projectId либо отдельное событие по id. Неизвестный или скрытый id даёт 404. Нет доступа к сырым payload.

## Реестр устройств · III-01

[Типы и ограничения](../packages/core/devices.ts). GET /devices возвращает до 40 записей по UUID, включая архив. Для продолжения передать next в after. Повторяющиеся параметры, неизвестные поля и сочетание id с after дают 400. Запрос по id недоступного устройства даёт 404. В projects видны флаги hidden и archived. В списке выдаются capabilities, allowed, config_version (последняя версия или null), а configs и activity заполняются только по id. Версии идут от новой к старой. В activity до 50 последних событий.

POST /devices принимает action и уникальный request_id (UUID v4). Кроме create нужны id и актуальная положительная revision. Повтор той же команды с тем же ключом возвращает прежний результат с replayed=true. Другие данные с тем же ключом, устаревшая ревизия, повтор активной связи и изменение архива дают 409. Недопустимые поля и значения дают 400. Состояние connection, last_seen_at, rssi и uptime_seconds доступны только для чтения.

| Действие | Данные |
| --- | --- |
| create, update | fields содержит name (1–120), controller (до 120), firmware (до 80), url (HTTPS без данных входа, до 600, или null). В create передать project_id или null |
| link, unlink | project_id активного проекта. Скрытие и возврат одной связи сохраняют карточку |
| component.set | component_id и целое quantity от 1 до 1 000 000. Добавляет модель, меняет количество либо восстанавливает связь |
| component.remove | component_id. Скрывает связь, сохраняет склад и историю |
| policy | Полные массивы capabilities и allowed без повторений из status, telemetry, events, ack, config, display, command. allowed входит в capabilities. Обязателен boolean confirm, при расширении прав только true |
| configure | Требует возможности config. В fields целое heartbeat_seconds (5–3600), report_seconds (null либо 1–86400 при наличии telemetry), timezone из настроек NEXUS. Создаёт следующую локальную версию без отправки |
| archive, restore | Архив скрывает запись во всех проектах и отзывает разрешения. Восстановление сохраняет версии, возможности и видимость отдельных связей |

GET /devices по id возвращает parts с id, name, quantity и available (null при неизвестном остатке). GET /components по id включает devices с id, name и quantity. История /interactions для device.component.added, updated и removed связывает устройство с моделью и возвращает previousQuantity и quantity. Ноль на границе добавления или удаления означает отсутствие в составе.

## Диагностика связи · III-02

POST /commands разрешает device.ping и display.apply с UUID устройства и ключом request_id формата UUID v4. Устройство должно быть вне архива с разрешениями command и ack. Нужен доступ владельца с aal2. Повтор с тем же ключом и устройством возвращает то же задание с текущим статусом. Смена устройства при повторе даёт 409. Не более одного активного задания на устройство, между новыми запросами минимум 5 с, иначе 429. Неподдерживаемая команда или дополнительное поле дают 400.

Ответ содержит commandId, deviceId, createdAt, expiresAt, attempts и status. GET /commands?id=<UUID> даёт 404 для чужого или неизвестного запроса. Статусы queued, published, accepted, completed, failed, rejected, cancelled, expired и timed_out описаны в [MQTT](MQTT.md). Само принятие задания не подтверждает связь.

В GET /dashboard поле gatewayOnline отражает свежесть сигнала процесса. В GET /devices добавлены gateway_online, status_at, heartbeat_seconds, measured_at, reported_firmware и last_command (только для запроса по id, иначе null). Варианты connection — unknown, online, offline и stale. Значения зависят от статуса и давности связи. Ручная версия прошивки хранится отдельно.

### SCADA и Display Studio

GET /scada?id=UUID&hours=1, 24 или 168 возвращает count, статистику RSSI в dBm (lo, avg, hi), свободной памяти в байтах (low, mean, high), points с UTC-временем начала интервала и n измерениями и latest до 20 последних строк. При пустой выборке статистика равна null. В CSV выгружаются интервалы, длина каждого равна hours × 30 секунд. POST /devices с action=limits, id, revision, request_id и полями rssi_min от −127 до 0, heap_min от 0 до 4294967295. Отключение каждого порога через null. Изменение вступает в силу со следующим свежим замером.

Для display.apply требуются дополнительно право display и screen с mode, brightness, interval, timezone, animation и text. [Ограничения](MQTT.md). В ответе на /devices?id=UUID поле screens содержит до 10 последних версий, запрос возвращает revision и commandId. Файл в ленте имеет источник directory, тип document.uploaded и ID карточки. История поддерживает также core, settings и notifications. Изменения статуса чтения сохраняют correlationId исходного события. Выбор проекта в ленте включает события его текущих устройств.

## Планируемые группы (§32)

- II — events. Списки с ограничением размера страницы, непрозрачным курсором по паре времени и UUID, фильтрами в пределах доступного пространства.
- III–IV — дополнительные команды, конфигурации и прошивки. Физические команды потребуют проверки модели, отдельных прав и подтверждения.
- V–VIII — transactions, integrations, protocols, внешняя доставка уведомлений и memories. Для критических операций хранить ключ, идентификатор владельца, вид действия, отпечаток входа и результат в БД. Тот же ключ с другим входом даёт 409. Лимиты выпуска применять до дорогостоящих действий.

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

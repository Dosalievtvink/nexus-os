# PostgreSQL и NEXUS CORE

Проект схемы v1 по §§2, 7–13, 20–25, 31, 34. Фактически применимые изменения определяются SQL в `supabase/migrations/`. Доступность на сервере фиксируется отдельно в [состоянии](PROJECT_STATE.md).

## Первая миграция

```mermaid
erDiagram
  AUTH_USERS ||--o| PROFILES : id
  PROFILES ||--o| WORKSPACES : owner_id
  WORKSPACES ||--|| SETTINGS : workspace_id
  WORKSPACES ||--o{ EVENTS : workspace_id
  WORKSPACES ||--o{ ENTITIES : workspace_id
  ENTITIES ||--o| PROJECTS : project
  ENTITIES ||--o| COMPONENTS : component
  ENTITIES ||--o{ RELATIONSHIPS : source
  ENTITIES ||--o{ RELATIONSHIPS : target
```

| Таблица | Ключи и поля | Инвариант |
| --- | --- | --- |
| profiles | id → auth.users, active | Администратор активирует заранее созданную учётную запись. Пользователь не меняет права |
| workspaces | id, owner_id → profiles, name | В I уникальный owner_id. При расширении снять ограничение отдельной миграцией |
| settings | workspace_id PK, display_name, timezone, clock_seconds, show_catalog, revision | Одна строка на пространство, запись с ожидаемой ревизией. Имя 1–48 символов после удаления краевых пробелов |
| events | id, workspace_id, type, source, schema_version, correlation_id, payload, created_at | Неизменяемая лента. Индекс workspace_id, created_at DESC, id DESC. Содержимое без значений чувствительных полей |
| entities | id, workspace_id, kind, archived_at | Реестр объектов. Доменная строка совпадает по UUID, пространству и типу |
| projects | id, workspace_id, kind, name, status | Самостоятельная карточка с допустимыми статусами §7.3. NULL до классификации |
| components | id, workspace_id, kind, name, quantity | Модель, количество ≥ 0 или неизвестно. Резервы появятся отдельно |
| relationships | id, workspace_id, source_id, target_id, type, metadata | Обе стороны ссылаются на пару (workspace_id, id). Запрет петли и дубликата направления одного типа |

Для изменяемых строк нужны created_at и updated_at, для событий достаточно времени добавления. UUID генерирует БД. Время хранится в timestamptz, передача в UTC, представление по умолчанию Asia/Bishkek. Архивирование сохраняет ссылки. Удаление персональных данных проектируется отдельно с учётом зависимостей.

## Доступ и операции

- Нет публичного чтения или самостоятельного создания профиля. Только активный владелец с уровнем MFA aal2 видит свои строки. Роль приложения не может выдавать права, менять workspace_id, править события или подделывать время.
- Чтение сводки через функцию `foundation_snapshot` с правами вызывающего. Право записи ограничено полями настроек. Обновление с условием на workspace_id и revision. Триггер проверяет фактическое изменение, повышает версию и добавляет `settings.updated` в той же транзакции. Повтор без изменения не создаёт события.
- Инициализация владельца выполняется доверенной ролью после создания Auth и MFA. Импортировать ровно восемь имён проектов и 18 позиций §2.1. Импорт идемпотентен. Не выводить число подключённых устройств из инвентаря. Доступ к исходным записям на первом экране только для чтения.

## Расширение по фазам

| Этап | Таблицы и связи | Особые проверки |
| --- | --- | --- |
| II | tasks → projects и milestones, component_allocations → components + projects, contacts, documents → files, interactions → entities, dashboard_widgets → конфигурация рабочего пространства | При резерве блокировать строку компонента в транзакции. Не превышать известный остаток. Не сохранять межпространственные ссылки |
| III–IV | devices → projects, device_capabilities, device_configs, telemetry, device_commands, firmware_versions, display_profiles | Отдельный стабильный device_id для MQTT. Уникальны пара устройство + message_id и command_id. Индекс (device, measured_at DESC), received_at для свежести. Конфигурации версионировать |
| V | accounts, transactions, budgets, subscriptions, experiments → experiment_results, ideas, decisions, история контактов и версии файлов | Сумма numeric(20,4), KGS по умолчанию, валюты раздельно. Связанные стороны внутреннего перевода исключить из доходов и расходов. Изменения бюджета атомарны |
| VI | integrations, repositories → deployments, snippets, webhooks, service_monitors → monitor_checks | Уникальный delivery_id в пределах интеграции. Ссылки на защищённые настройки, без содержимого секретов |
| VII | protocols → protocol_runs, notifications, очередь доставки, audit_logs | Уникальность запуска по триггеру и ключу действия. Аудит действий отделён от пользовательской ленты |
| VIII–IX | memories → источник и проект, опциональные embeddings, модели → устройства | Актуальность, подтверждение факта, версия модели и фильтр доступа до выдачи результатов |

## Изменение и восстановление

Новая упорядоченная миграция для каждого изменения. На чистой БД применить цепочку, прогнать проверки ограничений и прав под обычной ролью. Затем проверить переход с предыдущей версии на копии с данными. Для опасных изменений сначала экспорт и контрольное восстановление, затем совместимый переход чтения/записи, отдельное согласование удаления старых полей. Не применять тестовую схему Auth на Supabase. Реальное восстановление с файлами проверяется по §35 и задаче X-02.

# NEXUS OS

Персональная инженерная среда Dosaliev Nurzhigit. Закрытый проект. Начало новой сессии — [AGENTS.md](AGENTS.md) → [полное ТЗ](docs/MASTER_SPEC.md) → [состояние](docs/PROJECT_STATE.md) → [HANDOFF](docs/HANDOFF.md).

## NEXUS Development Memory

| Вопрос | Источник |
| --- | --- |
| Какие требования утверждены и какие решения обратимы? | [Требования](docs/USER_REQUIREMENTS.md) · [Решения](docs/DECISIONS.md) |
| Как связаны модули и данные? | [Архитектура](docs/ARCHITECTURE.md) · [PostgreSQL](docs/DATABASE.md) · [API](docs/API.md) |
| Как подключается оборудование? | [MQTT](docs/MQTT.md) · [NEXUS NODE](docs/HARDWARE.md) |
| Какие ограничения учитывать? | [Безопасность](docs/SECURITY.md) · [Дизайн](docs/DESIGN_SYSTEM.md) |
| Что делать дальше? | [Этапы](docs/ROADMAP.md) · [Задачи](docs/TASKS.md) · [Известные ограничения](docs/KNOWN_ISSUES.md) |
| Что изменилось? | [Журнал](docs/CHANGELOG.md) · `git log -- docs AGENTS.md` |

## Проверки из корня

Node.js 24, npm 12. Установить зависимости через `npm ci`. Команда `npm run check:memory` сверяет хеш, состав документации, ссылки и номера задач. `npm test` дополнительно разворачивает миграцию в одноразовой PGlite и проверяет права, целостность и актуальность настроек. Облачный доступ для тестов не нужен.

Не публиковать исходники, данные и конфигурации без разрешения владельца.

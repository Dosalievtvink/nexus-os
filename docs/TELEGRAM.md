# Telegram S1

Telegram S2 · Подготовлены /projects, /tasks, /add код_проекта название, /done код_задачи. Отдельная роль и хеш ключа summaryKey(env,"tasks") в nexus_tg.binding.task_hash. До подтверждения владельца не применять миграцию и не публиковать. Требуются проверка транзакций с откатом и проверка доступа. Облачная версия 11 пока открывает ссылки.

S2 Telegram · /tasks и /projects открывают списки и формы сайта, /web — быстрые переходы. Сводка содержит время по Бишкеку. Записи через Telegram нет. Проверить открытие ссылок после входа с телефона.
Приватный webhook nexus-telegram проверяет TG_WEBHOOK_SECRET, TG_OWNER_ID отправителя и личного чата. BOT_TOKEN используется для Telegram. NEXUS_ORIGIN по умолчанию https://nexusosv1.vercel.app. Проверка из корня — node --test telegram.test.mjs.
Сводка и обновление каждый раз вызывают telegram_summary через SUPABASE_ANON_KEY и отдельный ключ summaryKey(env). База хранит только SHA-256 от UTF-8 ключа в nexus_tg.binding.key_hash. Роль nexus_tg_counts ограничена RLS. При смене токена, ID или секрета заново привязать хеш в доверенной среде после проверки владельца. Для отзыва обнулить key_hash. Не логировать ключ, запросы и токены.
Входящие запросы без JWT допустимы только при проверке секрета webhook. Команда setup с заголовком X-Telegram-Bot-Api-Secret-Token проверяет имя и прежний адрес. Проверить /start, /status, 🔄 Обновить, /web и отказ чужому ID.

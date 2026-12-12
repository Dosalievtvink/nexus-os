import { readFileSync } from 'node:fs'

const tasks = readFileSync(new URL('../docs/TASKS.md', import.meta.url), 'utf8')
const count = (text) => (text.match(/^\| (?:0|[IVX]+)-\d+\b/gm) ?? []).length
const completed = tasks.split('## Выполнено')[1]?.split('\n## ')[0]
if (!completed || !count(tasks)) throw Error('Проверьте структуру разделов TASKS.md')
const done = count(completed)
const total = count(tasks)
console.log(
  `Локально выполнено ${done} из ${total} задач (${Math.round((done * 100) / total)}%). Облачная приёмка учитывается отдельно.`,
)

'use client'
import { useEffect, useState, type FormEvent } from 'react'
import Link from 'next/link'
import { setupLink } from '@nexus/core'
import { api, Failure } from '@/components/api'
import { Mark } from '@/components/mark'

type Enrollment = { ticket: string; qr: string }

export default function Setup() {
  const [link, receive] = useState<ReturnType<typeof setupLink>>()
  const invite = link?.session
  const [pending, setPending] = useState<Enrollment>()
  const [done, finish] = useState(false)
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  useEffect(() => {
    if (!location.hash && !location.search) return
    const callback = setupLink(new URL(location.href))
    history.replaceState(history.state, '', location.pathname)
    receive(callback)
  }, [])
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const fields = new FormData(form)
    const field = (name: string) => String(fields.get(name) ?? '')
    fail('')
    wait(true)
    try {
      if (pending) {
        await api('setup', 'POST', { step: 'verify', ticket: pending.ticket, code: field('code') })
        setPending(undefined)
        finish(true)
      } else {
        if (link === null) return
        if (invite && field('password') !== field('repeat')) throw new Error('Пароли не совпадают.')
        if (new TextEncoder().encode(field('password')).length > 72)
          throw new Error('Пароль превышает 72 байта. Используйте более короткую фразу.')
        const enrollment = await api<Enrollment>('setup', 'POST', {
          step: 'enroll',
          email: field('email').trim(),
          password: field('password'),
          invite,
        })
        receive(undefined)
        form.reset()
        setPending(enrollment)
      }
    } catch (e) {
      if (e instanceof Failure && e.code === 'SETUP_EXPIRED') setPending(undefined)
      fail(
        e instanceof Failure && e.code === 'AUTH'
          ? pending
            ? 'Проверьте код из приложения.'
            : 'Проверьте адрес почты. Если ссылка уже использована, откройте новое письмо восстановления. Если пароль уже сохранён, войдите с ним через /setup.'
          : e instanceof Error
            ? e.message
            : 'Не удалось завершить настройку',
      )
    } finally {
      wait(false)
    }
  }
  return (
    <main className="gate">
      <div className="stack">
        <Mark />
        {done ? (
          <>
            <h1>Владелец подтверждён</h1>
            <p>Проверка NEXUS CORE прошла. Войдите с паролем и следующим кодом из приложения.</p>
          </>
        ) : link === null ? (
          <>
            <h1>Ссылка недействительна</h1>
            <p role="alert">
              Откройте последнее письмо Supabase о восстановлении пароля на этом компьютере. Ранее
              использованное приглашение больше не действует.
            </p>
            <button className="ghost" onClick={() => receive(undefined)}>
              Пароль уже задан
            </button>
          </>
        ) : (
          <form className="stack" method="post" onSubmit={submit}>
            <h1>
              {pending ? 'Второй фактор' : link?.kind === 'recovery' ? 'Задайте новый пароль' : 'Первый вход'}
            </h1>
            {pending ? (
              <div className="stack" key="verify">
                <p>
                  Отсканируйте QR-код в приложении для двухфакторного входа. Не делитесь этим кодом. На
                  подтверждение есть 5 минут.
                </p>
                <img
                  alt="QR-код для приложения-аутентификатора"
                  width={220}
                  height={220}
                  style={{
                    maxWidth: '100%',
                    height: 'auto',
                    margin: 'auto',
                    background: 'white',
                    padding: 8,
                  }}
                  src={pending.qr}
                />
                <label>
                  Код из приложения
                  <input
                    name="code"
                    inputMode="numeric"
                    pattern="[0-9]{6}"
                    required
                    autoComplete="one-time-code"
                  />
                </label>
              </div>
            ) : (
              <div className="stack" key="enroll">
                <p className="muted">
                  {invite
                    ? 'Укажите почту, на которую пришло письмо. После сохранения пароля появится QR-код для Google Authenticator. Не обновляйте страницу.'
                    : 'Если пароль ещё не задан, откройте новую ссылку из письма Supabase на этом ПК. Если пароль сохранён, введите его для настройки аутентификатора.'}
                </p>
                <label>
                  Почта владельца
                  <input type="email" name="email" autoComplete="username" required />
                </label>
                <label>
                  {invite ? 'Придумайте пароль от 12 символов' : 'Пароль от 12 символов'}
                  <input
                    name="password"
                    type="password"
                    minLength={12}
                    maxLength={128}
                    required
                    autoComplete={invite ? 'new-password' : 'current-password'}
                  />
                </label>
                {invite && (
                  <label>
                    Повторите пароль
                    <input name="repeat" type="password" required autoComplete="new-password" />
                  </label>
                )}
              </div>
            )}
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
            <button className="primary" disabled={busy}>
              {busy
                ? 'Проверка…'
                : pending
                  ? 'Подтвердить'
                  : invite
                    ? 'Сохранить пароль и показать QR-код'
                    : 'Настроить второй фактор'}
            </button>
          </form>
        )}
        <Link className="action" href="/dashboard">
          Вход владельца
        </Link>
      </div>
    </main>
  )
}

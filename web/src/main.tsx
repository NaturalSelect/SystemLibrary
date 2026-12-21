import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ArrowRight, LockKeyhole, UserRound } from 'lucide-react'
import { forget, get, HttpError, message, request, type User } from './data'
import { Brand } from './ui'
import { Shelf } from './Shelf'
import './style.css'

function Login({ enter }: { enter: (user: User) => void }) {
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  return (
    <main className="login">
      <div className="login-art">
        <Brand />
        <div>
          <span>THE PRIVATE LIBRARY</span>
          <h1>
            在字里行间，
            <br />
            留一点时间给自己。
          </h1>
        </div>
        <img src="/shelf.svg" alt="" />
      </div>
      <section>
        <form
          className="stack"
          onSubmit={async (e) => {
            e.preventDefault()
            setLoading(true)
            const fields = Object.fromEntries(new FormData(e.currentTarget))
            try {
              enter(await (await request('/api/session', 'POST', fields)).json())
            } catch (e) {
              setError(message(e))
              setLoading(false)
            }
          }}
        >
          <Brand />
          <h1>欢迎回来</h1>
          <p>登录你的私人图书馆</p>
          <label>
            用户名
            <div className="field">
              <UserRound />
              <input name="name" placeholder="输入用户名" required autoComplete="username" />
            </div>
          </label>
          <label>
            密码
            <div className="field">
              <LockKeyhole />
              <input
                name="password"
                type="password"
                placeholder="输入密码"
                required
                autoComplete="current-password"
              />
            </div>
          </label>
          {error && (
            <div role="alert" className="error">
              {error}
            </div>
          )}
          <button className="primary" disabled={loading}>
            {loading ? '登录中…' : '进入书库'}
            <ArrowRight />
          </button>
        </form>
      </section>
    </main>
  )
}

function App() {
  const [user, setUser] = useState<User | null>()
  const [notice, setNotice] = useState('')
  useEffect(() => {
    function expired() {
      setUser(null)
      void forget()
    }
    get<User>('/api/session')
      .then(setUser)
      .catch((e) => {
        if (e instanceof HttpError && e.status === 401) expired()
        else {
          const offline = JSON.parse(localStorage.getItem('offline') || 'null')
          setUser(offline)
          if (!offline) setNotice(message(e))
        }
      })
    window.addEventListener('expired', expired)
    return () => window.removeEventListener('expired', expired)
  }, [])
  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => setNotice(''), 3600)
    return () => clearTimeout(timer)
  }, [notice])
  return (
    <>
      {user === undefined ? (
        <div className="loading">
          <Brand />
        </div>
      ) : user ? (
        <Shelf user={user} notify={setNotice} leave={() => setUser(null)} />
      ) : (
        <Login enter={setUser} />
      )}
      {notice && (
        <button className="toast" role="status" onClick={() => setNotice('')}>
          {notice}
        </button>
      )}
    </>
  )
}
createRoot(document.getElementById('root')!).render(<App />)

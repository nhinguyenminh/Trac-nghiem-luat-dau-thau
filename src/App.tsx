import { useEffect, useState } from "react"
import { Routes, Route, Link, useLocation } from "react-router-dom"
import { GraduationCap } from "lucide-react"
import { Analytics } from "@vercel/analytics/react"
import HomePage from "./pages/HomePage"
import ProfilePage from "./pages/ProfilePage"
import PracticePage from "./pages/PracticePage"
import QuizPage from "./pages/QuizPage"
import MockExamPage from "./pages/MockExamPage"
import { getCloudSyncDebugStatus } from "./services/CloudSyncService"
import { SUPABASE_AUTH_CHANGED_EVENT } from "./services/SupabaseAuthService"
import SUBJECT from "./config/subject"

function Header() {
  const { pathname } = useLocation()
  return (
    <header className="bg-ms-blue text-white shadow-md">
      <div className="mx-auto flex max-w-3xl items-center justify-between px-4 py-3">
        <Link to="/" className="flex items-center gap-2 font-semibold">
          <GraduationCap className="h-6 w-6" strokeWidth={2} />
          <span className="text-base sm:text-lg">{SUBJECT.headerTitle}</span>
        </Link>
        <nav className="flex items-center gap-1 text-sm">
          <Link
            to="/"
            className={`rounded-md px-3 py-1.5 transition-colors ${
              pathname === "/" ? "bg-white/20" : "hover:bg-white/10"
            }`}
          >
            Trang chủ
          </Link>
          <Link
            to="/quiz#settings"
            className={`rounded-md px-3 py-1.5 transition-colors ${
              pathname.startsWith("/quiz") ? "bg-white/20" : "hover:bg-white/10"
            }`}
          >
            Thiết lập
          </Link>
          <Link
            to="/quiz"
            className={`rounded-md px-3 py-1.5 transition-colors ${
              pathname === "/quiz" ? "bg-white/20" : "hover:bg-white/10"
            }`}
          >
            Ôn tập
          </Link>
          <Link
            to="/mock-exam"
            className={`rounded-md px-3 py-1.5 transition-colors ${
              pathname === "/mock-exam" ? "bg-white/20" : "hover:bg-white/10"
            }`}
          >
            Thi thử
          </Link>
          <Link
            to="/profile"
            className={`rounded-md px-3 py-1.5 transition-colors ${
              pathname === "/profile" ? "bg-white/20" : "hover:bg-white/10"
            }`}
          >
            Hồ sơ
          </Link>
        </nav>
      </div>
    </header>
  )
}

export default function App() {
  const [cloudStatus, setCloudStatus] = useState(() => getCloudSyncDebugStatus())

  useEffect(() => {
    const refresh = () => setCloudStatus(getCloudSyncDebugStatus())
    window.addEventListener(SUPABASE_AUTH_CHANGED_EVENT, refresh)
    return () => window.removeEventListener(SUPABASE_AUTH_CHANGED_EVENT, refresh)
  }, [])

  return (
    <div className="flex min-h-full flex-col bg-slate-50 text-slate-800">
      <Header />
      <main className="mx-auto w-full max-w-3xl flex-1 px-4 py-6 sm:py-10">
        <Routes>
          <Route path="/" element={<HomePage />} />
          <Route path="/quiz" element={<QuizPage />} />
          <Route path="/mock-exam" element={<MockExamPage />} />
          <Route path="/practice/:questionId" element={<PracticePage />} />
          <Route path="/profile" element={<ProfilePage />} />
        </Routes>
      </main>
      <footer className="border-t border-slate-200 py-4 text-center text-xs text-slate-500">
        <div>{SUBJECT.footerText}</div>
        <div className="mt-1">
          Cloud sync: {cloudStatus.enabled ? "ON" : "OFF"}
          {` (hasUrl=${cloudStatus.hasUrl ? "yes" : "no"}, hasAnonKey=${cloudStatus.hasAnonKey ? "yes" : "no"}, hasAuth=${cloudStatus.hasAuthSession ? "yes" : "no"})`}
        </div>
      </footer>
      <Analytics />
    </div>
  )
}

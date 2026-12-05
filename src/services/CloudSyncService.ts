import type { QuestionProgress } from "../types"
import { getSupabaseAuthSession, getSupabaseValidAccessToken } from "./SupabaseAuthService"

const PROFILES_KEY = "quiz-profiles-v1"
const ACTIVE_PROFILE_KEY = "quiz-active-profile-v1"
const PROGRESS_PREFIX = "quiz-progress-v2"
const STATS_PREFIX = "quiz-stats-v1"
const SETTINGS_PREFIX = "quiz-settings-v1"
const CLOUD_SYNC_EVENT = "quiz-cloud-sync-local-change"
const DEFAULT_HUB_API_URL = "https://hcnl-admin-hub.vercel.app"

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL?.trim() ?? ""
const SUPABASE_ANON_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY?.trim() ?? ""
const HUB_API_URL = (import.meta.env.VITE_HUB_API_URL?.trim() || DEFAULT_HUB_API_URL).replace(/\/+$/, "")
let hasLoggedCloudConfigWarning = false

export interface CloudSyncDebugStatus {
  enabled: boolean
  hasUrl: boolean
  hasAnonKey: boolean
  hasAuthSession: boolean
  hubUrl: string
}

interface LocalStats {
  total: number
  correct: number
  wrong: number
}

interface LocalSettings {
  autoNext: boolean
  showNextButton: boolean
  allowRepeat: boolean
  questionScope: "all" | "first200" | "after200" | "supplement50"
  practiceMode: "normal" | "focusWrongAndStale"
  selectedCategories: string[]
}

interface LocalProfile {
  id: string
  name: string
  password: string
  createdAt: string
  lastLoginAt: string
}

interface LocalSnapshot {
  profiles: LocalProfile[]
  activeProfileId: string | null
  progressByProfile: Record<string, QuestionProgress[]>
  statsByProfile: Record<string, LocalStats>
  settingsByProfile: Record<string, LocalSettings>
}

function isSupabaseConfigured() {
  return SUPABASE_URL.length > 0 && SUPABASE_ANON_KEY.length > 0 && HUB_API_URL.length > 0
}

function logCloudConfigWarning() {
  if (hasLoggedCloudConfigWarning) return
  hasLoggedCloudConfigWarning = true
  console.warn("[cloud-sync] disabled: missing Supabase Auth or Hub API env", {
    hasUrl: SUPABASE_URL.length > 0,
    hasAnonKey: SUPABASE_ANON_KEY.length > 0,
    hubUrl: HUB_API_URL,
  })
}

function normalizeSnapshotFromHub(raw: unknown): LocalSnapshot | null {
  if (!raw || typeof raw !== "object") return null
  const candidate = raw as Partial<LocalSnapshot>
  const profiles: LocalProfile[] = Array.isArray(candidate.profiles)
    ? candidate.profiles.filter(
        (p): p is LocalProfile =>
          Boolean(p && typeof p === "object" && typeof p.id === "string" && typeof p.name === "string"),
      )
    : []

  const progressByProfile: Record<string, QuestionProgress[]> = {}
  if (candidate.progressByProfile && typeof candidate.progressByProfile === "object") {
    for (const [profileId, items] of Object.entries(candidate.progressByProfile)) {
      if (!Array.isArray(items)) continue
      progressByProfile[profileId] = items
        .map((item) => {
          const rec = item as unknown as Record<string, unknown>
          const questionId = Number(rec?.questionId)
          if (!Number.isInteger(questionId) || questionId <= 0) return null
          const status = rec?.status
          if (status !== "unseen" && status !== "correct" && status !== "wrong") return null
          const rawUpdated = rec?.lastUpdated
          const lastUpdated =
            rawUpdated instanceof Date
              ? rawUpdated
              : typeof rawUpdated === "string" && rawUpdated
                ? new Date(rawUpdated)
                : null
          return {
            questionId,
            status,
            correctCount: Math.max(0, Number(rec?.correctCount) || 0),
            wrongCount: Math.max(0, Number(rec?.wrongCount) || 0),
            totalResponseTimeMs: Math.max(0, Number(rec?.totalResponseTimeMs) || 0),
            lastResult: rec?.lastResult === "correct" || rec?.lastResult === "wrong" ? rec.lastResult : null,
            lastResponseTimeMs: rec?.lastResponseTimeMs == null ? null : Math.max(0, Number(rec.lastResponseTimeMs) || 0),
            lastUpdated,
          } as QuestionProgress
        })
        .filter((item): item is QuestionProgress => item !== null)
    }
  }

  const statsByProfile: Record<string, LocalStats> =
    candidate.statsByProfile && typeof candidate.statsByProfile === "object"
      ? (candidate.statsByProfile as Record<string, LocalStats>)
      : {}

  const settingsByProfile: Record<string, LocalSettings> =
    candidate.settingsByProfile && typeof candidate.settingsByProfile === "object"
      ? (candidate.settingsByProfile as Record<string, LocalSettings>)
      : {}

  return {
    profiles,
    activeProfileId:
      typeof candidate.activeProfileId === "string" && candidate.activeProfileId
        ? candidate.activeProfileId
        : profiles[0]?.id ?? null,
    progressByProfile,
    statsByProfile,
    settingsByProfile,
  }
}

async function pullCloudSnapshotFromHub(accessToken: string): Promise<LocalSnapshot | null> {
  const res = await fetch(`${HUB_API_URL}/api/apps-storage/trac-nghiem/snapshot`, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: "application/json",
    },
  })
  if (!res.ok) {
    const body = await res.text().catch(() => "")
    throw new Error(`Hub OneDrive pull failed: ${res.status} ${body}`)
  }
  const payload = (await res.json()) as { snapshot?: unknown }
  return normalizeSnapshotFromHub(payload.snapshot)
}

async function pushLocalSnapshotToHub(accessToken: string, snapshot: LocalSnapshot): Promise<void> {
  const serializedProgress: Record<string, Array<Record<string, unknown>>> = {}
  for (const [profileId, items] of Object.entries(snapshot.progressByProfile)) {
    serializedProgress[profileId] = items.map((item) => ({
      questionId: item.questionId,
      status: item.status,
      correctCount: item.correctCount,
      wrongCount: item.wrongCount,
      totalResponseTimeMs: item.totalResponseTimeMs,
      lastResult: item.lastResult,
      lastResponseTimeMs: item.lastResponseTimeMs,
      lastUpdated:
        item.lastUpdated instanceof Date
          ? item.lastUpdated.toISOString()
          : typeof item.lastUpdated === "string"
            ? item.lastUpdated
            : null,
    }))
  }

  const res = await fetch(`${HUB_API_URL}/api/apps-storage/trac-nghiem/snapshot`, {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      snapshot: {
        ...snapshot,
        progressByProfile: serializedProgress,
      },
    }),
  })
  if (!res.ok) {
    const body = await res.text().catch(() => "")
    throw new Error(`Hub OneDrive push failed: ${res.status} ${body}`)
  }
}

function parseJson<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback
  try {
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

function readProgressForProfile(profileId: string): QuestionProgress[] {
  const raw = parseJson<Array<Record<string, unknown>>>(localStorage.getItem(`${PROGRESS_PREFIX}:${profileId}`), [])
  return raw
    .map((item) => {
      const questionId = Number(item.questionId)
      if (!Number.isInteger(questionId) || questionId <= 0) return null
      const status = item.status
      if (status !== "unseen" && status !== "correct" && status !== "wrong") return null

      return {
        questionId,
        status,
        correctCount: Math.max(0, Number(item.correctCount) || 0),
        wrongCount: Math.max(0, Number(item.wrongCount) || 0),
        totalResponseTimeMs: Math.max(0, Number(item.totalResponseTimeMs) || 0),
        lastResult: item.lastResult === "correct" || item.lastResult === "wrong" ? item.lastResult : null,
        lastResponseTimeMs: item.lastResponseTimeMs == null ? null : Math.max(0, Number(item.lastResponseTimeMs) || 0),
        lastUpdated: typeof item.lastUpdated === "string" ? new Date(item.lastUpdated) : null,
      } as QuestionProgress
    })
    .filter((item): item is QuestionProgress => item !== null)
}

function readLocalSnapshot(): LocalSnapshot {
  const rawProfiles = parseJson<{ profiles?: LocalProfile[] }>(localStorage.getItem(PROFILES_KEY), { profiles: [] })
  const profiles = Array.isArray(rawProfiles.profiles) ? rawProfiles.profiles : []
  const activeProfileIdRaw = localStorage.getItem(ACTIVE_PROFILE_KEY)
  const activeProfileId = activeProfileIdRaw && activeProfileIdRaw.trim().length > 0 ? activeProfileIdRaw : null

  const progressByProfile: Record<string, QuestionProgress[]> = {}
  const statsByProfile: Record<string, LocalStats> = {}
  const settingsByProfile: Record<string, LocalSettings> = {}

  for (const profile of profiles) {
    if (!profile?.id) continue

    progressByProfile[profile.id] = readProgressForProfile(profile.id)

    const statsRaw = parseJson<Partial<LocalStats>>(localStorage.getItem(`${STATS_PREFIX}:${profile.id}`), {})
    statsByProfile[profile.id] = {
      total: Math.max(0, Number(statsRaw.total) || 0),
      correct: Math.max(0, Number(statsRaw.correct) || 0),
      wrong: Math.max(0, Number(statsRaw.wrong) || 0),
    }

    const settingsRaw = parseJson<Partial<LocalSettings>>(localStorage.getItem(`${SETTINGS_PREFIX}:${profile.id}`), {})
    settingsByProfile[profile.id] = {
      autoNext: settingsRaw.autoNext ?? true,
      showNextButton: settingsRaw.showNextButton ?? true,
      allowRepeat: settingsRaw.allowRepeat ?? true,
      questionScope:
        settingsRaw.questionScope === "first200" ||
        settingsRaw.questionScope === "after200" ||
        settingsRaw.questionScope === "supplement50"
          ? settingsRaw.questionScope
          : "all",
      practiceMode: settingsRaw.practiceMode === "focusWrongAndStale" ? settingsRaw.practiceMode : "normal",
      selectedCategories: Array.isArray(settingsRaw.selectedCategories)
        ? settingsRaw.selectedCategories.filter((item): item is string => typeof item === "string")
        : [],
    }
  }

  return {
    profiles,
    activeProfileId,
    progressByProfile,
    statsByProfile,
    settingsByProfile,
  }
}

function writeLocalSnapshot(snapshot: LocalSnapshot) {
  localStorage.setItem(PROFILES_KEY, JSON.stringify({ profiles: snapshot.profiles }))
  if (snapshot.activeProfileId) {
    localStorage.setItem(ACTIVE_PROFILE_KEY, snapshot.activeProfileId)
  } else {
    localStorage.removeItem(ACTIVE_PROFILE_KEY)
  }

  for (const profile of snapshot.profiles) {
    const profileId = profile.id
    const progress = snapshot.progressByProfile[profileId] ?? []
    const storedProgress = progress.map((item) => ({
      questionId: item.questionId,
      status: item.status,
      correctCount: item.correctCount,
      wrongCount: item.wrongCount,
      totalResponseTimeMs: item.totalResponseTimeMs,
      lastResult: item.lastResult,
      lastResponseTimeMs: item.lastResponseTimeMs,
      lastUpdated:
        item.lastUpdated instanceof Date
          ? item.lastUpdated.toISOString()
          : typeof item.lastUpdated === "string"
            ? item.lastUpdated
            : null,
    }))
    localStorage.setItem(`${PROGRESS_PREFIX}:${profileId}`, JSON.stringify(storedProgress))

    localStorage.setItem(`${STATS_PREFIX}:${profileId}`, JSON.stringify(snapshot.statsByProfile[profileId] ?? { total: 0, correct: 0, wrong: 0 }))
    localStorage.setItem(`${SETTINGS_PREFIX}:${profileId}`, JSON.stringify(snapshot.settingsByProfile[profileId] ?? {
      autoNext: true,
      showNextButton: true,
      allowRepeat: true,
      questionScope: "all",
      practiceMode: "normal",
      selectedCategories: [],
    }))
  }
}

export function notifyLocalDataChanged() {
  window.dispatchEvent(new CustomEvent(CLOUD_SYNC_EVENT))
}

export function isCloudSyncEnabled() {
  return isSupabaseConfigured()
}

export function getCloudSyncDebugStatus(): CloudSyncDebugStatus {
  return {
    enabled: isSupabaseConfigured(),
    hasUrl: SUPABASE_URL.length > 0,
    hasAnonKey: SUPABASE_ANON_KEY.length > 0,
    hasAuthSession: !!getSupabaseAuthSession(),
    hubUrl: HUB_API_URL,
  }
}

export async function reconcileCloudWithLocal() {
  if (!isSupabaseConfigured()) {
    logCloudConfigWarning()
    return
  }
  const accessToken = await getSupabaseValidAccessToken()
  if (!accessToken) return

  const localSnapshot = readLocalSnapshot()
  const cloudSnapshot = await pullCloudSnapshotFromHub(accessToken)
  const hasCloudData = Boolean(
    cloudSnapshot &&
      (cloudSnapshot.profiles.length > 0 ||
        Object.keys(cloudSnapshot.progressByProfile).length > 0 ||
        Object.keys(cloudSnapshot.statsByProfile).length > 0 ||
        Object.keys(cloudSnapshot.settingsByProfile).length > 0),
  )

  if (hasCloudData && cloudSnapshot) {
    const activeProfileId = localSnapshot.activeProfileId
    writeLocalSnapshot({
      ...cloudSnapshot,
      activeProfileId:
        activeProfileId && cloudSnapshot.profiles.some((profile) => profile.id === activeProfileId)
          ? activeProfileId
          : cloudSnapshot.activeProfileId,
    })
    return
  }

  await pushLocalSnapshotToHub(accessToken, localSnapshot)
}

export async function pushCurrentLocalStateToCloud() {
  if (!isSupabaseConfigured()) return
  const accessToken = await getSupabaseValidAccessToken()
  if (!accessToken) return
  await pushLocalSnapshotToHub(accessToken, readLocalSnapshot())
}

export function bindCloudAutoSync() {
  if (!isSupabaseConfigured()) {
    logCloudConfigWarning()
    return () => undefined
  }

  let pending = false
  let timer: ReturnType<typeof setTimeout> | null = null

  const schedulePush = () => {
    if (timer) clearTimeout(timer)
    timer = setTimeout(async () => {
      if (pending) return
      pending = true
      try {
        await pushCurrentLocalStateToCloud()
      } catch (error) {
        // Keep local-first behavior when cloud sync fails while exposing diagnostics.
        console.warn("[cloud-sync] push failed", error)
      } finally {
        pending = false
      }
    }, 1200)
  }

  const onChange = () => {
    schedulePush()
  }

  const onBeforeUnload = () => {
    void pushCurrentLocalStateToCloud()
  }

  window.addEventListener(CLOUD_SYNC_EVENT, onChange)
  window.addEventListener("beforeunload", onBeforeUnload)
  const intervalId = window.setInterval(() => {
    schedulePush()
  }, 15000)

  return () => {
    if (timer) clearTimeout(timer)
    window.clearInterval(intervalId)
    window.removeEventListener(CLOUD_SYNC_EVENT, onChange)
    window.removeEventListener("beforeunload", onBeforeUnload)
  }
}
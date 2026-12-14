// 远程 SSH 浏览面板（R73，P1）
//
// 边界（与用户确认过的口径）：
//   · 只能**浏览**：登记连接 → 测试 → 懒加载目录 → 只读预览文件；
//   · **不解析**：面板常驻「远程浏览 · 不解析」标识，分析入口一律禁用（判据在 core/remoteBrowse.ts）；
//   · 解析要先「拉回本地」（P2 接上，这里留按钮但明确禁用）；
//   · 不写远端：没有任何保存/上传按钮。

import { useCallback, useEffect, useState } from 'react'
import { API_BASE } from '../../core/apiBase'
import DirectoryPicker from './DirectoryPicker'
import { encodeSshSpecToQuery, type SshConfigHost, type SshSpec } from '../../core/sshConnection'
import {
  REMOTE_PAGE_SIZE, clampRemotePageSize, entryMeta, exceedsParseBudget, joinRemotePath, parentRemotePath,
  parseBudgetMessage,
  remoteBreadcrumbs, remoteParseBlockedReason, type RemoteEntry,
} from '../../core/remoteBrowse'

interface Props {
  onClose: () => void
  /** 拉取完成后用它把工程切到本地镜像目录（App 的 onPickProject） */
  onOpenLocal: (absPath: string) => void
}

type Status =
  | { kind: 'idle' }
  | { kind: 'busy'; msg: string }
  | { kind: 'ok'; msg: string; home?: string; fingerprint?: string }
  | { kind: 'err'; msg: string }

const EMPTY_FORM: SshSpec = { host: '', port: 22, user: '', keyPath: '' }

/**
 * 构建号（vite define 注入）。显示在面板标题右侧：
 * 「改完没生效」几乎都是页面还挂着旧 bundle —— 有个可见的号码就不用猜。
 */
declare const __RTLCOCKPIT_BUILD__: string | undefined
const BUILD_ID = typeof __RTLCOCKPIT_BUILD__ === 'string' ? __RTLCOCKPIT_BUILD__ : 'dev'

/** 上次成功连过的那条（只存 host/port/user/keyPath，**不存任何密码**） */
const LAST_KEY = 'rtlcockpit.ssh.last'

function loadLastSpec(): SshSpec | null {
  try {
    const raw = localStorage.getItem(LAST_KEY)
    if (!raw) return null
    const v = JSON.parse(raw) as Partial<SshSpec>
    if (!v.host || !v.user || !v.keyPath) return null
    return { host: v.host, port: Number(v.port) || 22, user: v.user, keyPath: v.keyPath }
  } catch { return null }
}

function saveLastSpec(spec: SshSpec): void {
  try { localStorage.setItem(LAST_KEY, JSON.stringify(spec)) } catch { /* 隐私模式忽略 */ }
}

export default function RemoteSshPanel({ onClose, onOpenLocal }: Props) {
  const [form, setForm] = useState<SshSpec>(EMPTY_FORM)
  const [configHosts, setConfigHosts] = useState<SshConfigHost[]>([])
  const [status, setStatus] = useState<Status>({ kind: 'idle' })
  const [path, setPath] = useState('')
  const [entries, setEntries] = useState<RemoteEntry[]>([])
  const [total, setTotal] = useState(0)
  const [offset, setOffset] = useState(0)
  const [file, setFile] = useState<{ path: string; content: string; size: number } | null>(null)
  const [listErr, setListErr] = useState('')
  const [jump, setJump] = useState('')
  // ---- 拉回本地（P2）----
  const [pullOpen, setPullOpen] = useState(false)
  const [localDir, setLocalDir] = useState('')
  const [pickerOpen, setPickerOpen] = useState(false)
  /** 这次打开目录选择器是为了「选子目录再打开」，选完直接切工程 */
  const [pickerForOpen, setPickerForOpen] = useState(false)
  const [scan, setScan] = useState<null | { total: number; bytes: number; viaGit: boolean; commit: string; skipped: number; truncated: boolean }>(null)
  const [scanning, setScanning] = useState(false)
  const [job, setJob] = useState<null | { id: string; state: string; done: number; total: number; bytesDone: number; bytesTotal: number; failed: string[] }>(null)
  const [pullErr, setPullErr] = useState('')
  /** 解析预算告警（打开镜像前拦一下） */
  const [budgetWarn, setBudgetWarn] = useState<null | { files: number; bytes: number; msg: string }>(null)

  /** 统一解析错误：404 说明宿主端还是旧 bundle（插件端改动必须完全重启 DSH） */
  const describeError = (e: unknown): string => {
    const msg = e instanceof Error ? e.message : String(e)
    if (msg.includes('404')) return '宿主端还没加载 SSH 端点：插件宿主改动需要**完全退出并重启** DSH（只关窗口不算）'
    return msg
  }

  const api = useCallback(() => `${API_BASE}/ssh`, [])

  const loadConfigHosts = useCallback(async () => {
    try {
      const r = await fetch(`${api()}/config-hosts`)
      const j = await r.json() as { ok?: boolean; hosts?: SshConfigHost[]; error?: string }
      if (!r.ok || !j.ok) throw new Error(`${j.error ?? "请求失败"}（HTTP ${r.status}）`)
      const hosts = j.hosts ?? []
      setConfigHosts(hosts)
      // 自动预填：表单还空着时别让用户对着一排灰色示例文字发呆（2026-12-10 实测踩坑）。
      // 优先级：上次连成功的那条 → 第一个像 IP 的主机 → 第一个非 github 的主机。
      setForm((cur) => {
        if (cur.host || cur.user || cur.keyPath) return cur
        const last = loadLastSpec()
        if (last) return last
        const ipLike = hosts.find((h) => /^\d{1,3}(\.\d{1,3}){3}$/.test(h.host))
        const pick = ipLike ?? hosts.find((h) => !/github/i.test(h.alias)) ?? null
        return pick ? { host: pick.host, port: pick.port, user: pick.user, keyPath: pick.keyPath } : cur
      })
    } catch (e) {
      setStatus({ kind: 'err', msg: describeError(e) })
    }
  }, [api])

  useEffect(() => { void loadConfigHosts() }, [loadConfigHosts])

  const test = async (): Promise<void> => {
    setStatus({ kind: 'busy', msg: '正在连接…' })
    try {
      const r = await fetch(`${api()}/test`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(form),
      })
      const j = await r.json() as { ok?: boolean; error?: string; home?: string; latencyMs?: number; fingerprint?: string }
      if (!r.ok || !j.ok) throw new Error(`${j.error ?? "连接失败"}（HTTP ${r.status}）`)
      saveLastSpec(form)
      setStatus({
        kind: 'ok',
        msg: `已连接（${j.latencyMs ?? '?'} ms）`,
        home: j.home, fingerprint: j.fingerprint,
      })
      // 连上就直接列出家目录，省一次点击
      await list(j.home ?? '/', 0)
    } catch (e) {
      setStatus({ kind: 'err', msg: describeError(e) })
    }
  }

  const list = async (dir: string, from: number): Promise<void> => {
    setListErr('')
    try {
      const q = new URLSearchParams({ ...encodeSshSpecToQuery(form), path: dir, offset: String(from), limit: String(REMOTE_PAGE_SIZE) })
      const r = await fetch(`${api()}/list?${q.toString()}`)
      const j = await r.json() as {
        ok?: boolean; error?: string; path?: string; entries?: RemoteEntry[]; total?: number; hasMore?: boolean
      }
      if (!r.ok || !j.ok) throw new Error(`${j.error ?? "列目录失败"}（HTTP ${r.status}）`)
      setPath(j.path ?? dir)
      setTotal(j.total ?? 0)
      setOffset(from + (j.entries?.length ?? 0))
      setEntries(from === 0 ? (j.entries ?? []) : [...entries, ...(j.entries ?? [])])
      setJump(j.path ?? dir)
    } catch (e) {
      setListErr(describeError(e))
    }
  }

  const openFile = async (entry: RemoteEntry): Promise<void> => {
    const target = joinRemotePath(path, entry.name)
    setFile({ path: target, content: '读取中…', size: 0 })
    try {
      const q = new URLSearchParams({ ...encodeSshSpecToQuery(form), path: target })
      const r = await fetch(`${api()}/file?${q.toString()}`)
      const j = await r.json() as { ok?: boolean; error?: string; content?: string; size?: number }
      if (!r.ok || !j.ok) throw new Error(`${j.error ?? "读取失败"}（HTTP ${r.status}）`)
      setFile({ path: target, content: j.content ?? '', size: j.size ?? 0 })
    } catch (e) {
      setFile({ path: target, content: `读取失败：${describeError(e)}`, size: 0 })
    }
  }

  const importHost = (alias: string): void => {
    const h = configHosts.find((x) => x.alias === alias)
    if (!h) return
    setForm({ host: h.host, port: h.port, user: h.user, keyPath: h.keyPath })
    setStatus({ kind: 'idle' })
  }

  // ---- 拉回本地（P2）：扫描 → 拉取 → 轮询 ----
  const openPull = (): void => {
    setPullOpen(true)
    setScan(null)
    setJob(null)
    setPullErr('')
    if (!localDir) {
      // 默认建议：本机 mirrors 下按远端目录名建一个（用户可以改）
      const tail = path.split('/').filter(Boolean).pop() || 'remote'
      setLocalDir(`D:\\github_clone\\mirrors\\${tail}`)
    }
  }

  const doScan = async (): Promise<void> => {
    setScanning(true)
    setPullErr('')
    try {
      const r = await fetch(`${api()}/scan`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ spec: form, remoteRoot: path }),
      })
      const j = await r.json() as {
        ok?: boolean; error?: string; total?: number; bytes?: number; viaGit?: boolean
        commit?: string; skipped?: number; truncated?: boolean
      }
      if (!r.ok || !j.ok) throw new Error(`${j.error ?? '扫描失败'}（HTTP ${r.status}）`)
      setScan({
        total: j.total ?? 0, bytes: j.bytes ?? 0, viaGit: j.viaGit ?? false,
        commit: j.commit ?? '', skipped: j.skipped ?? 0, truncated: j.truncated ?? false,
      })
    } catch (e) {
      setPullErr(describeError(e))
    } finally {
      setScanning(false)
    }
  }

  const doPull = async (): Promise<void> => {
    setPullErr('')
    try {
      const r = await fetch(`${api()}/pull`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ spec: form, remoteRoot: path, localDir }),
      })
      const j = await r.json() as {
        ok?: boolean; error?: string; id?: string; total?: number; bytesTotal?: number
      }
      if (!r.ok || !j.ok) throw new Error(`${j.error ?? '拉取失败'}（HTTP ${r.status}）`)
      setJob({ id: j.id!, state: 'running', done: 0, total: j.total ?? 0, bytesDone: 0, bytesTotal: j.bytesTotal ?? 0, failed: [] })
    } catch (e) {
      setPullErr(describeError(e))
    }
  }

  const cancelPull = async (): Promise<void> => {
    if (!job) return
    try {
      await fetch(`${api()}/pull/cancel`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: job.id }),
      })
    } catch { /* 取消失败就让任务自己跑完 */ }
  }

  // 轮询进度：只在 running 时挂一个定时器
  useEffect(() => {
    if (!job || job.state !== 'running') return
    const timer = setTimeout(async () => {
      try {
        const r = await fetch(`${api()}/pull/status?id=${encodeURIComponent(job.id)}`)
        const j = await r.json() as typeof job
        if (j && 'state' in j) setJob(j)
      } catch { /* 下一轮再试 */ }
    }, 800)
    return () => clearTimeout(timer)
  }, [job, api])

  const connected = status.kind === 'ok'

  return (
    <div className="remote-modal" data-testid="remote-panel" role="dialog" aria-label="远程 SSH 浏览">
      <div className="remote-dialog">
        <div className="remote-head">
          <strong>🖥 远程 SSH · 只读浏览</strong>
          <span className="remote-badge" data-testid="remote-no-parse">远程浏览 · 不解析</span>
          <span className="remote-build" data-testid="remote-build" title="当前页面构建号（与标题栏一致）">构建 {BUILD_ID}</span>
          <span className="spacer" />
          <button className="mini-btn" disabled={!connected} title={connected ? '把当前远程目录拉回本地并解析' : '先连上服务器'}
                  data-testid="remote-pull" onClick={openPull}>⬇ 拉回本地解析</button>
          <button className="mini-btn" onClick={onClose} data-testid="remote-close">关闭</button>
        </div>

        <div className="remote-body">
          <div className="remote-left">
            <div className="remote-form">
              <label>主机
                <input value={form.host} placeholder="例如 192.0.2.10"
                       data-testid="remote-host"
                       onChange={(e) => setForm({ ...form, host: e.target.value })} />
              </label>
              <label>端口
                <input value={String(form.port)} style={{ width: 64 }} data-testid="remote-port"
                       onChange={(e) => setForm({ ...form, port: Number(e.target.value) || 22 })} />
              </label>
              <label>用户
                <input value={form.user} placeholder="例如 devuser" data-testid="remote-user"
                       onChange={(e) => setForm({ ...form, user: e.target.value })} />
              </label>
              <label>私钥
                <input value={form.keyPath} placeholder="例如 C:\Users\你\.ssh\id_ed25519" data-testid="remote-key"
                       onChange={(e) => setForm({ ...form, keyPath: e.target.value })} />
              </label>
              <div className="remote-row">
                <select defaultValue="" data-testid="remote-import"
                        onChange={(e) => { if (e.target.value) importHost(e.target.value) }}>
                  <option value="">从 ~/.ssh/config 导入…</option>
                  {configHosts.map((h) => (
                    <option key={h.alias} value={h.alias}>{h.alias}（{h.user}@{h.host}:{h.port}）</option>
                  ))}
                </select>
                <button className="mini-btn primary" onClick={() => void test()}
                        data-testid="remote-test" disabled={status.kind === 'busy'}>
                  {status.kind === 'busy' ? '连接中…' : '测试连接'}
                </button>
              </div>
              {status.kind === 'ok' && (
                <div className="remote-ok" data-testid="remote-status">
                  ✅ {status.msg} · 家目录 {status.home}
                  <br /><span className="remote-fp">指纹 {status.fingerprint}</span>
                </div>
              )}
              {status.kind === 'err' && (
                <div className="remote-err" data-testid="remote-error">{status.msg}</div>
              )}

              {connected && (
                <>
                  <div className="remote-crumbs" data-testid="remote-crumbs">
                    {remoteBreadcrumbs(path).map((b) => (
                      <button key={b.path} className="remote-crumb"
                              onClick={() => { void list(b.path, 0) }}>{b.name}</button>
                    ))}
                  </div>
                  <div className="remote-row">
                    <button className="mini-btn" onClick={() => { void list(parentRemotePath(path), 0) }}
                            data-testid="remote-up">↑ 上级</button>
                    <input className="remote-jump" value={jump} data-testid="remote-jump"
                           onChange={(e) => setJump(e.target.value)}
                           onKeyDown={(e) => { if (e.key === 'Enter') void list(jump, 0) }} />
                    <button className="mini-btn" onClick={() => { void list(jump, 0) }}>跳转</button>
                  </div>
                </>
              )}
            </div>

            {connected && (
              <div className="remote-tree" data-testid="remote-tree">
                <div className="remote-tree-head">共 {total} 项（每次 {clampRemotePageSize(REMOTE_PAGE_SIZE)}）</div>
                {listErr && <div className="remote-err">{listErr}</div>}
                {entries.map((e) => (
                  <button key={e.name} className={`remote-entry${e.dir ? ' dir' : ''}`}
                          data-testid="remote-entry"
                          onClick={() => { if (e.dir) { void list(joinRemotePath(path, e.name), 0) } else { void openFile(e) } }}>
                    <span className="remote-ico">{e.dir ? '📁' : '📄'}</span>
                    <span className="remote-name">{e.name}</span>
                    <span className="remote-meta">{entryMeta(e)}</span>
                  </button>
                ))}
                {offset < total && (
                  <button className="mini-btn" data-testid="remote-more"
                          onClick={() => { void list(path, offset) }}>加载更多（{total - offset} 项）</button>
                )}
              </div>
            )}
          </div>

          <div className="remote-right">
            <div className="remote-banner" data-testid="remote-parse-blocked">
              {remoteParseBlockedReason()}
            </div>
            {file
              ? (
                <div className="remote-preview" data-testid="remote-preview">
                  <div className="remote-preview-head">
                    <span className="remote-preview-path">{file.path}</span>
                    <span className="remote-meta">{file.size} 字节</span>
                  </div>
                  <pre className="remote-code">{file.content}</pre>
                </div>
              )
              : <div className="remote-empty">左边连上服务器、点一个文件，这里显示内容（只读）</div>}
          </div>
        </div>
      </div>

      {pullOpen && (
        <div className="pull-mask" data-testid="pull-dialog">
          <div className="pull-dialog">
            <div className="pull-head">
              <strong>⬇ 拉回本地并解析</strong>
              <span className="spacer" />
              <button className="mini-btn" onClick={() => setPullOpen(false)}>关闭</button>
            </div>
            <div className="pull-body">
              <div className="pull-row"><span className="pull-label">远端目录</span><code>{path}</code></div>
              <div className="pull-row">
                <span className="pull-label">本地目标</span>
                <input value={localDir} data-testid="pull-localdir" onChange={(e) => setLocalDir(e.target.value)} />
                <button className="mini-btn" data-testid="pull-pick"
                        onClick={() => { setPickerForOpen(false); setPickerOpen(true) }}>选择…</button>
              </div>
              <div className="pull-hint">
                范围：RTL + 头文件 + <code>.sdc</code>；默认排除 <code>contrib/</code>、<code>third_party/</code>、
                <code>.git/</code>。目标目录里会写一份 <code>.rtlcockpit-mirror.json</code>（增量与"镜像 @时间"用）。
              </div>

              <div className="pull-row">
                <button className="mini-btn" onClick={() => void doScan()} disabled={scanning}
                        data-testid="pull-scan">{scanning ? '扫描中…' : '预检（只看数量/体积）'}</button>
                {scan && (
                  <span className="pull-summary" data-testid="pull-scan-result">
                    命中 <b>{scan.total}</b> 文件 / <b>{(scan.bytes / 1048576).toFixed(1)} MB</b>
                    {scan.viaGit ? ` · git @${scan.commit}` : ' · SFTP 遍历'}
                    {scan.skipped ? ` · 跳过 ${scan.skipped}` : ''}
                  </span>
                )}
              </div>
              {scan?.truncated && <div className="remote-err">命中数超过单次上限，请换一个更小的目录再拉。</div>}

              {job && (
                <div className="pull-progress" data-testid="pull-progress">
                  <div className="pull-bar"><div className="pull-bar-fill"
                       style={{ width: `${job.total ? Math.round((job.done / job.total) * 100) : 0}%` }} /></div>
                  <div className="pull-summary">
                    {job.state === 'running' ? '拉取中' : job.state === 'done' ? '✅ 完成' : job.state === 'cancelled' ? '已取消' : '失败'}
                    ：{job.done}/{job.total} · {(job.bytesDone / 1048576).toFixed(1)}/{(job.bytesTotal / 1048576).toFixed(1)} MB
                    {job.failed.length ? ` · 失败 ${job.failed.length}` : ''}
                  </div>
                </div>
              )}
              {pullErr && <div className="remote-err" data-testid="pull-error">{pullErr}</div>}

              <div className="pull-actions">
                {(!job || job.state !== 'running') && (
                  <button className="mini-btn primary" onClick={() => void doPull()}
                          disabled={!localDir || !scan || scan.total === 0}
                          data-testid="pull-start">开始拉取</button>
                )}
                {job?.state === 'running' && (
                  <button className="mini-btn" onClick={() => void cancelPull()} data-testid="pull-cancel">取消</button>
                )}
                {job?.state === 'done' && (
                  <button className="mini-btn primary" data-testid="pull-open"
                          onClick={() => {
                            const counts = { files: scan?.total ?? 0, bytes: scan?.bytes ?? 0 }
                            if (scan && exceedsParseBudget(counts)) {
                              setBudgetWarn({ ...counts, msg: parseBudgetMessage(counts) })
                              return
                            }
                            onOpenLocal(localDir); setPullOpen(false); onClose()
                          }}>
                    打开本地镜像并解析
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {budgetWarn && (
        <div className="pull-mask" data-testid="budget-dialog">
          <div className="pull-dialog">
            <div className="pull-head">
              <strong>⚠ 超出解析预算</strong>
              <span className="spacer" />
              <button className="mini-btn" onClick={() => setBudgetWarn(null)}>关闭</button>
            </div>
            <div className="pull-body">
              <div className="remote-err" data-testid="budget-message">{budgetWarn.msg}</div>
              <div className="pull-hint">
                目录：<code>{localDir}</code>
                <br />
                现状：<b>{budgetWarn.files}</b> 个文件 / <b>{(budgetWarn.bytes / 1048576).toFixed(1)} MB</b>
                {scan?.viaGit ? ` · 来自 git @${scan.commit}` : ''}
                <br />
                「选子目录」只解析其中一部分（推荐，比如 <code>lib</code> / <code>ipcommon</code> / 某个 <code>scenario</code> 子目录）。
              </div>
              <div className="pull-actions">
                <button className="mini-btn" data-testid="budget-cancel"
                        onClick={() => setBudgetWarn(null)}>取消</button>
                <button className="mini-btn" data-testid="budget-force"
                        onClick={() => { setBudgetWarn(null); onOpenLocal(localDir); setPullOpen(false); onClose() }}>
                  仍然全部加载（可能很卡）
                </button>
                <button className="mini-btn primary" data-testid="budget-pick-subdir"
                        onClick={() => { setBudgetWarn(null); setPickerForOpen(true); setPickerOpen(true) }}>
                  选择子目录再打开
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {pickerOpen && (
        <div className="picker-layer">
          <DirectoryPicker
            initialPath={localDir || undefined}
            onCancel={() => setPickerOpen(false)}
            onPick={(abs) => {
              setLocalDir(abs)
              setPickerOpen(false)
              if (pickerForOpen) { setPickerForOpen(false); onOpenLocal(abs); setPullOpen(false); onClose() }
            }}
          />
        </div>
      )}
    </div>
  )
}

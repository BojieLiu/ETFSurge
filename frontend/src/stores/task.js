import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
import { useToastStore } from './toast'
import { logger } from '../utils/logger'

const terminal = status => ['completed', 'completed_with_errors', 'failed'].includes(status)

// designState 仍用 localStorage 持久化（导航恢复用），但任务状态走后端 API
const LS_DESIGN_KEY = 'etf_surge_design'

/**
 * Global task store — 后端为唯一数据源，tasks.json 持久化。
 * 前端仅维护内存响应式状态，由 WS /fetchAndMergeTasks 驱动。
 * 无 localStorage 读写，避免双源不同步问题。
 */
export const useTaskStore = defineStore('task', () => {
  /** 任务列表（内存响应式，不写 localStorage） */
  const tasks = ref([])



  // ── 后端 API 装载（分页）────────────────────────────────
  const PAGE_SIZE = 10
  let _fetchPromise = null
  const taskHasMore = ref(false)

  function _normalizeTask(rt) {
    // 后端字段 → 前端 task 格式
    return {
      taskId: String(rt.task_id || rt.id),
      type: rt.task_type || rt.type || 'design',
      status: rt.status || 'pending',
      progress: rt.progress || 0,
      label: rt.label || _defaultLabel(rt.task_type || rt.type),
      designId: rt.result?.design_id || rt.design_id || ((rt.type || rt.task_type) === 'design' ? rt.record_id : null),
      // Z27: recordId — design 任务与 design_id 同值；check 任务取 record_id（可关联 strategy-checks/{id}）
      recordId: rt.record_id || (rt.type === 'design' ? (rt.result?.design_id || rt.design_id || null) : null) || null,
      errorMessage: rt.error_message || rt.error || null,
      createdAt: rt.created_at ? new Date(rt.created_at).getTime() : Date.now(),
      completedAt: rt.completed_at || null,
      stage: rt.stage || '',
    }
  }

  function _defaultLabel(type) {
    if (type === 'check') return '策略检查与分析'
    if (type === 'report') return '市场研判报告'
    return '智能组合设计'
  }

  async function fetchAndMergeTasks() {
    if (_fetchPromise) return _fetchPromise
    _fetchPromise = (async () => {
      try {
        const { portfolioApi } = await import('../api')
        const res = await portfolioApi.listTasks(PAGE_SIZE, 0)
        const remoteTasks = res.data || []
        // A reconnect snapshot may predate an in-flight WS completion.
        const refreshed = remoteTasks.map(_normalizeTask)
        const pending = tasks.value.filter(t => _completionCallbacks[t.taskId] &&
          !refreshed.some(r => r.taskId === _tid(t.taskId)))
        tasks.value = [...pending, ...refreshed.map(t => {
          const local = getTask(t.taskId)
          if (!local) return t
          if (terminal(local.status)) {
            return { ...local, designId: local.designId || t.designId, recordId: local.recordId || t.recordId }
          }
          if (terminal(t.status) && _completionCallbacks[t.taskId]) {
            updateTask(t.taskId, t)
            return local
          }
          return t
        })]
        taskHasMore.value = remoteTasks.length >= PAGE_SIZE
      } catch (e) {
        logger.warn('[taskStore] fetch tasks failed:', e)
      }
    })()
    _fetchPromise.finally(() => { _fetchPromise = null })
    return _fetchPromise
  }

  async function loadMoreTasks() {
    const offset = tasks.value.length
    const res = await (await import('../api')).portfolioApi.listTasks(PAGE_SIZE, offset)
    const more = (res.data || []).map(_normalizeTask)
    tasks.value.push(...more)
    taskHasMore.value = more.length >= PAGE_SIZE
  }

  /**
   * taskId 归一化：后端 task_id 是**整数**，而 _normalizeTask 存成字符串
   * （历史设计），POST 响应与 WS 推送又都送数字。getTask 过去用 `===` 比较，
   * 于是 fetchAndMergeTasks（WS 重连时整表替换为字符串键）之后，WS 的数字键
   * 消息永远匹配不上 → updateTask 静默 no-op + WS 分支 addTask 造出孪生条目
   * → 残留 running 条目被 AiDesign 合成为幻影行，同一次运行在任务列表出现两条。
   * 统一在读写两端归一化，让 string/number 指向同一条。
   */
  const _tid = (v) => (v === null || v === undefined ? v : String(v))

  function getTask(taskId) {
    const key = _tid(taskId)
    return tasks.value.find((t) => _tid(t.taskId) === key) || null
  }

  // Internal callback registry for WS-driven completion notifications
  const _completionCallbacks = {}

  function registerTaskCompletion(taskId, callback) {
    if (typeof callback === 'function') {
      const key = _tid(taskId)
      _completionCallbacks[key] = callback
      return () => {
        if (_completionCallbacks[key] === callback) delete _completionCallbacks[key]
      }
    }
  }

  function addTask(taskId, label = '智能组合设计', taskType = 'design') {
    const existing = getTask(taskId)
    if (existing) {
      existing.progress = existing.progress || 0
      existing.label = label
      return existing
    }
    tasks.value.push({
      taskId: _tid(taskId),
      type: taskType,
      status: 'running',
      progress: 0,
      label,
      designId: null,
      createdAt: Date.now(),
    })
    return getTask(taskId)
  }

  // Return true if completion is handled locally or this is a duplicated terminal frame.
  function updateTask(taskId, changes = {}) {
    const task = getTask(taskId)
    if (!task) return
    if (terminal(task.status)) {
      // A second terminal frame may carry the first durable ID.
      if (changes.recordId) task.recordId = changes.recordId
      if (changes.designId) task.designId = changes.designId
      return true
    }
    Object.assign(task, changes)
    if (!terminal(changes.status)) return

    // Side effects on terminal transitions
    const toast = useToastStore()
    const key = _tid(taskId)

    // Invoke completion callback for any terminal state
    const cb = _completionCallbacks[key]
    if (cb) {
      delete _completionCallbacks[key]
      try { cb(task) } catch (e) { logger.warn('[taskStore] completion callback error:', e) }
      return true
    }

    // factor-and-strategy-check-review 问题2 R2: 组件已注册完成回调（自管 toast 与
    // 结果页状态）时，全局「已完成」toast 不再立即弹——旧行为 WS completed 先到只
    // 触发全局 toast、组件仍停留 loading（「先提示完成再停留加载」）。
    if (changes.status === 'completed') {
      const msg = task.type === 'check'
        ? '策略检查已完成'
        : '组合方案已生成，点击查看'
      toast.show(msg, 'success')
    } else if (changes.status === 'completed_with_errors') {
      toast.show('方案已完成但报告生成异常', 'warning')
    } else if (changes.status === 'failed') {
      const msg = task.type === 'check'
        ? '策略检查失败'
        : '组合方案生成失败'
      toast.show(msg, 'error')
    }
  }

  function removeTask(taskId) {
    const key = _tid(taskId)
    delete _completionCallbacks[key]
    tasks.value = tasks.value.filter((t) => _tid(t.taskId) !== key)
  }

  function clearCompleted(delay = 5000) {
    setTimeout(() => {
      tasks.value = tasks.value.filter(
        (t) => !terminal(t.status)
      )
    }, delay)
  }

  function clearAllCompleted() {
    // 立即清除所有已完成/失败任务，用于手动「清除历史」
    tasks.value = tasks.value.filter(t => !terminal(t.status))
  }

  // ── Computed: active task detection ────────────────────────────
  const hasRunningTask = computed(() => tasks.value.some(t => t.status === 'running'))
  const activeTaskId = computed(() => {
    const running = tasks.value.find(t => t.status === 'running')
    return running ? running.taskId : null
  })

  // ── UX2: 设计面板状态持久化（仍用 localStorage，导航恢复用）───
  const _lsLoad = () => {
    try { const r = localStorage.getItem(LS_DESIGN_KEY); return r ? JSON.parse(r) : null }
    catch { return null }
  }
  const designState = ref(_lsLoad())

  function persistDesignState(state) {
    designState.value = state ? { ...state, _savedAt: Date.now() } : null
    try { localStorage.setItem(LS_DESIGN_KEY, JSON.stringify(designState.value)) }
    catch { /* quota */ }
  }

  function getDesignState() {
    return designState.value
  }

  function clearDesignState() {
    designState.value = null
    try { localStorage.removeItem(LS_DESIGN_KEY) } catch { /* ignore */ }
  }

  return {
    tasks, getTask, addTask, updateTask, removeTask,
    fetchAndMergeTasks, loadMoreTasks, taskHasMore,
    clearCompleted, clearAllCompleted,
    registerTaskCompletion,
    hasRunningTask, activeTaskId,
    designState, persistDesignState, getDesignState, clearDesignState,
  }
})

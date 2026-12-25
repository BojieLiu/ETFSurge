<template>
  <div class="ai-tools-page">
  <section class="card core-actions">
    <div class="card-header">
      <h2 class="card-title">
        <span class="card-title-icon" aria-hidden="true">⚡</span>
        AI 智能工具
      </h2>
    </div>

    <div class="core-actions-body">
      <!-- Feature Entrances -->
      <div v-if="!activeCoreFeature" class="core-actions-grid">
        <button class="core-action-btn" @click="enterDesignMode" aria-label="智能设计 ETF 组合方案">
          <span class="action-icon" aria-hidden="true">✨</span>
          <div class="action-content">
            <span class="action-title">智能设计ETF组合方案</span>
            <span class="action-desc">输入资金，一键生成进攻/平衡/防御三种风格组合</span>
          </div>
        </button>

        <button class="core-action-btn" @click="enterStrategyMode" :disabled="checkingStrategy">
          <span class="action-icon" aria-hidden="true">🎯</span>
          <div class="action-content">
            <span class="action-title">策略检查分析</span>
            <span class="action-desc">分析当前组合，优化权重与持仓</span>
          </div>
        </button>

        <button class="core-action-btn" @click="enterHistoryMode">
          <span class="action-icon" aria-hidden="true">📖</span>
          <div class="action-content">
            <span class="action-title">任务列表</span>
            <span class="action-desc">查看历史组合设计与策略检查记录</span>
          </div>
        </button>

        <!-- B7 批复③A：因子模型独立路由 /system/factors（原内嵌概览移至系统分组） -->
        <router-link class="core-action-btn" to="/system/factors" aria-label="打开因子模型页面">
          <span class="action-icon" aria-hidden="true">🧮</span>
          <div class="action-content">
            <span class="action-title">因子模型</span>
            <span class="action-desc">38 维实盘因子与 IC 显著性追踪（已移至系统分组）</span>
          </div>
        </router-link>
      </div>

      <!-- Strategy Type Selection Modal -->
      <StrategyCheckModal
        :visible="showStrategyModal"
        @select-type="selectStrategyType"
        @close="showStrategyModal = false"
      />

      <!-- History Panel -->
      <DesignHistory
        v-if="activeCoreFeature === 'history'"
        :items="designHistoryList"
        :loading="historyLoading"
        :loaded="historyLoaded"
        @select="onHistorySelect"
        @close="exitCoreFeature"
      />

      <!-- Design Wizard -->
      <DesignWizard
        v-else-if="activeCoreFeature === 'design' && designStep === 'wizard'"
        :capital="designCapital"
        @start-design="startDesign"
        @cancel="exitCoreFeature"
      />

      <!-- Design Loading -->
      <DesignLoading
        v-else-if="activeCoreFeature === 'design' && designStep === 'loading'"
        :progress="loadingProgress"
        :step-label="loadingText"
        :failed="designFailed"
        :read-error="!!retryDesignRead"
        :task-stage="designTaskStage"
        :selected-label="designSelectedLabel"
        :elapsed-sec="designElapsedSec"
        @cancel="exitCoreFeature"
        @retry="retryDesign"
      />

      <!-- Design Result -->
      <DesignResult
        v-else-if="activeCoreFeature === 'design' && designStep === 'result' && designResult?.plans?.length"
        :plans="designResult.plans"
        :design-text="designResult.design_text"
        :is-history="designResult.is_history"
        :created-at="designResult.created_at"
        :report-quality="designResult.report_quality || 'none'"
        :data-fetched-at="designResult.market_context?.data_fetched_at || designResult.data_fetched_at || ''"
        :degradation="designResult.degradation || designResult.market_context?.degradation || null"
        :data-precision="designResult.data_precision || designResult.market_context?.data_precision || null"
        :report-error="reportError"
        @apply="applyPlan"
        @regenerate="regenerateDesign"
        @close="exitCoreFeature"
        @retry-report="retryReport"
      />

      <!-- Strategy Check Result -->
      <StrategyCheckResult
        v-if="activeCoreFeature === 'strategy'"
        :result="strategyResult"
        :loading="checkingStrategy"
        :error="strategyError"
        :task-status="strategyTaskStatus"
        :task-progress="strategyProgress"
        :task-stage="strategyStage"
        @close="exitCoreFeature"
      />

      <button v-if="activeCoreFeature === 'strategy' && retryCheckRead && !checkingStrategy"
        class="app-btn app-btn--primary" data-testid="retry-check-result" @click="retryCheckRead()">
        重新读取检查结果
      </button>
      <p v-if="activeCoreFeature === 'design' && designStep === 'result' && designResult?.unsaved"
        role="alert" class="text-down">方案未保存，请勿刷新页面。可在本页查看配置。</p>

      <!-- Error Detail Modal (standalone, not in the v-if chain) -->
      <AppModal v-model="showErrorModal" title="❌ 设计任务失败" :closable="true" size="sm">
        <div class="error-detail-content">{{ errorDetail }}</div>
        <template #footer>
          <button class="app-btn app-btn--primary" @click="showErrorModal = false">关闭</button>
        </template>
      </AppModal>
    </div>
  </section>
  </div>
</template>

<script setup>
import { ref, onMounted, onBeforeUnmount } from 'vue'
import { portfolioApi } from '../api'
import { usePortfolioStore } from '../stores/portfolio'
import { useTaskStore } from '../stores/task'
import { useToastStore } from '../stores/toast'
import DesignWizard from '../components/design/DesignWizard.vue'
import DesignLoading from '../components/design/DesignLoading.vue'
import DesignResult from '../components/design/DesignResult.vue'
import DesignHistory from '../components/design/DesignHistory.vue'
import StrategyCheckModal from '../components/design/StrategyCheckModal.vue'
import StrategyCheckResult from '../components/design/StrategyCheckResult.vue'
import AppModal from '../components/ui/AppModal.vue'

// round34-B7 C3：本组件由 PortfolioAnalysis tools-tab 升级为独立路由页 /ai。
// - active prop 与 O15 复位逻辑删除（路由重挂载天然复位状态）
// - applied emit 删除——应用方案后直调 portfolioStore 刷新三仓
const store = usePortfolioStore()
const toast = useToastStore().show
const taskStore = useTaskStore()

// State
const activeCoreFeature = ref(null)
const designStep = ref('wizard')
const designFailed = ref('')
const designCapital = ref(500000)
const designResult = ref(null)
const designTab = ref('cards')
const expandedPlan = ref(null)
const applyingPlan = ref(null)
const loadingProgress = ref(0)
const loadingText = ref('正在采集数据...')
// F20 (round6 §16.8): design 任务 stage / 已选标的 / 等待秒数（DesignLoading 展示）
const designTaskStage = ref('')
const designSelectedLabel = ref('')
const designElapsedSec = ref(0)
const checkingStrategy = ref(false)
const strategyResult = ref(null)
const strategyProgress = ref(0)
const strategyStage = ref('')
const strategyError = ref('')
const strategyTaskStatus = ref('')
const strategyPortfolioType = ref('')
const reportError = ref('')
const showErrorModal = ref(false)
const errorDetail = ref('')
const showStrategyModal = ref(false)

// 页面同一时间只有一个任务面板。退出或重开后，之前的请求不再改动界面。
let pageVersion = 0
let stopWaiting = null
const retryDesignRead = ref(null)
const retryCheckRead = ref(null)
const isActive = task => ['pending', 'running', 'quick_ready'].includes(task.status)

function detachTask() {
  pageVersion++
  stopWaiting?.()
  retryDesignRead.value = null
  retryCheckRead.value = null
  checkingStrategy.value = false
}

// History
const designHistoryList = ref([])
const historyLoaded = ref(false)
const historyLoading = ref(false)

onBeforeUnmount(detachTask)

// Restore persisted state
onMounted(() => {
  const saved = taskStore.getDesignState()
  if (saved) {
    const task = taskStore.tasks.find((t) => t.type === 'design' && isActive(t))
    if (task) {
      designStep.value = 'loading'
      designCapital.value = saved.designCapital || 500000
      loadingProgress.value = task.progress || saved.loadingProgress || 0
      activeCoreFeature.value = 'design'
      observeTask(task.taskId, 'design', true)
    } else if (saved.designStep === 'result' && saved.designResult) {
      designStep.value = 'result'
      designCapital.value = saved.designCapital || 500000
      designResult.value = saved.designResult
      designTab.value = saved.designTab || 'cards'
      expandedPlan.value = saved.expandedPlan || null
      activeCoreFeature.value = 'design'
    }
    taskStore.clearDesignState()
  }
})

// Actions
function enterDesignMode() {
  detachTask()
  designFailed.value = ''
  activeCoreFeature.value = 'design'
  const task = taskStore.tasks.find(t => t.type === 'design' && isActive(t))
  if (task) {
    designStep.value = 'loading'
    designResult.value = null
    return observeTask(task.taskId, 'design', true)
  }
  designStep.value = 'wizard'
  designCapital.value = 500000
}

function enterStrategyMode() {
  const task = taskStore.tasks.find(t => t.type === 'check' && isActive(t))
  if (task) {
    activeCoreFeature.value = 'strategy'
    strategyResult.value = null
    return observeTask(task.taskId, 'check', true)
  }
  strategyResult.value = null
  // R192 (round56 §4.2 方案D): 运行中重复进入不得复位 checkingStrategy——
  // 否则防重入守卫被绕过（modal 重开再点 → 第二个任务）。终态回调统一复位。
  strategyTaskStatus.value = ''
  strategyError.value = ''
  strategyPortfolioType.value = ''
  showStrategyModal.value = true
}

function selectStrategyType(type) {
  strategyPortfolioType.value = type
  showStrategyModal.value = false
  activeCoreFeature.value = 'strategy'
  checkStrategy()
}

function enterHistoryMode() {
  activeCoreFeature.value = 'history'
  if (!historyLoaded.value) loadHistoryList()
}

function exitCoreFeature() {
  // O11 (round8 §7 + interaction-redesign D3/P4): 只持久化可恢复的终态——
  // running（续 loading）与 result；failed 是终态、不持久化（刷新后回到 idle，
  // 不再出现「失败卡刷新后变加载中」的假象）。
  const isFailed = !!designFailed.value
  if (activeCoreFeature.value === 'design' && !designResult.value?.unsaved && !isFailed && (designStep.value === 'loading' || designStep.value === 'result')) {
    taskStore.persistDesignState({
      designStep: designStep.value,
      designResult: designResult.value,
      designCapital: designCapital.value,
      loadingProgress: loadingProgress.value,
      designTab: designTab.value,
      expandedPlan: expandedPlan.value,
    })
  }
  detachTask()
  activeCoreFeature.value = null
}

function retryDesign() {
  if (retryDesignRead.value) return retryDesignRead.value()
  return startDesign(designCapital.value || 500000)
}

async function startDesign(capital) {
  detachTask()
  const version = pageVersion
  designCapital.value = capital
  designStep.value = 'loading'
  designFailed.value = ''
  designResult.value = null
  reportError.value = ''
  loadingProgress.value = 10
  loadingText.value = '正在提交任务...'
  designSelectedLabel.value = String(capital / 10000) + ' 万元'
  designTaskStage.value = ''
  designElapsedSec.value = 0
  try {
    const { data } = await portfolioApi.designAsync({ capital })
    if (version !== pageVersion) return
    const task = taskStore.addTask(data.task_id, '智能组合设计', 'design')
    if (data.design_id) task.designId = data.design_id
    loadingProgress.value = 30
    loadingText.value = 'AI 正在分析全市场数据...'
    observeTask(data.task_id, 'design')
  } catch (e) {
    if (version === pageVersion) designFailed.value = '提交失败：' + (e?.message || '网络错误')
  }
}

async function checkStrategy() {
  if (checkingStrategy.value) return
  detachTask()
  const version = pageVersion
  checkingStrategy.value = true
  strategyTaskStatus.value = 'running'
  strategyError.value = ''
  strategyResult.value = null
  try {
    const { data } = await portfolioApi.strategyCheck({ portfolio_type: strategyPortfolioType.value || undefined })
    if (version !== pageVersion) return
    taskStore.addTask(data.task_id, '策略检查与分析', 'check')
    observeTask(data.task_id, 'check')
  } catch (e) {
    if (version !== pageVersion) return
    strategyError.value = '提交失败：' + (e?.message || '网络错误')
    strategyTaskStatus.value = 'failed'
    checkingStrategy.value = false
  }
}

async function fetchDesignDetail(taskId, task) {
  let result = task.result
  let id = task.designId || task.recordId || result?.design_id
  if (!id && !(task.status === 'completed_with_errors' && result?.strategies?.length)) {
    const { data } = await portfolioApi.getTask(taskId)
    result = data.result
    id = result?.design_id || data.record_id || taskStore.getTask(taskId)?.designId
    if (id) taskStore.updateTask(taskId, { designId: id, recordId: id })
  }
  if (id) {
    const { data } = await portfolioApi.getDesign(id)
    if (!data?.plans?.length) throw new Error('方案为空')
    return data
  }
  if (task.status !== 'completed_with_errors' || !result?.strategies?.length) throw new Error('方案记录缺失')
  return {
    unsaved: true, report_quality: 'partial', market_context: result.market_context,
    design_text: '方案未保存，完整报告不可用。',
    plans: result.strategies.map(s => ({
      ...s, style: s.label || s.profile_name,
      allocations: (s.etfs || []).map(e => ({ ...e, target_weight: e.weight })),
    })),
  }
}

// WS 与轮询共享一次订阅。执行终态只消费一次，详情失败只重读，不重提。
function observeTask(taskId, type, resume = false) {
  stopWaiting?.()
  const version = ++pageVersion
  const design = type === 'design'
  const existing = taskStore.getTask(taskId)
  // WS may have completed before the submit request returned and already notified the user.
  const alreadyNotified = existing && !isActive(existing)
  const retry = design ? retryDesignRead : retryCheckRead
  const error = design ? designFailed : strategyError
  const interval = design ? 5000 : 3000
  const started = Date.now()
  let timer, deadline, unsubscribe, errors = 0
  const waiting = () => stopWaiting === stop
  function stop() {
    clearTimeout(timer)
    clearTimeout(deadline)
    if (typeof unsubscribe === 'function') unsubscribe()
    stopWaiting = null
  }
  function pause(reason) {
    stop()
    checkingStrategy.value = false
    error.value = reason
    retry.value = () => observeTask(taskId, type, true)
  }
  async function readResult(task) {
    if (version !== pageVersion) return
    error.value = ''
    retry.value = null
    if (design) {
      loadingText.value = '方案已生成，正在加载...'
      loadingProgress.value = 95
    } else checkingStrategy.value = true
    try {
      if (design) {
        const data = await fetchDesignDetail(taskId, task)
        if (version !== pageVersion) return
        designResult.value = data
        designStep.value = 'result'
        loadingProgress.value = 100
        if (!alreadyNotified && task.status === 'completed') toast('组合方案生成完成！', 'success')
      } else {
        const { data } = await portfolioApi.getStrategyCheckResult(taskId)
        if (version !== pageVersion) return
        if (data?.status !== 'completed') throw new Error(data?.error_message || '尚未完成')
        strategyResult.value = data
        strategyProgress.value = 100
        strategyStage.value = '分析完成'
        if (!alreadyNotified) toast('策略检查完成', 'success')
      }
    } catch {
      if (version !== pageVersion) return
      error.value = design ? '加载方案详情失败，请重试读取' : '加载策略检查结果失败'
      retry.value = () => readResult(task)
    } finally {
      if (version === pageVersion) checkingStrategy.value = false
    }
  }
  function finish(task) {
    if (!waiting()) return
    stop()
    const local = taskStore.getTask(taskId)
    if (local && isActive(local)) taskStore.updateTask(taskId, { status: task.status })
    if (!design) strategyTaskStatus.value = task.status
    if (task.status === 'failed' || (!design && task.status !== 'completed')) {
      error.value = task.errorMessage || task.stage || (design ? '方案生成失败，请稍后重试' : '策略检查失败')
      checkingStrategy.value = false
      return
    }
    return readResult(task)
  }
  async function poll() {
    try {
      const { data } = await portfolioApi.getTask(taskId)
      if (!waiting()) return
      errors = 0
      const patch = { status: data.status, progress: data.progress, stage: data.stage }
      if (data.error_message || data.error) patch.errorMessage = data.error_message || data.error
      if (data.record_id) patch.recordId = data.record_id
      if (design && (data.result?.design_id || data.record_id)) patch.designId = data.result?.design_id || data.record_id
      if (data.result && !isActive(data)) patch.result = data.result
      taskStore.updateTask(taskId, patch)
      if (!waiting()) return
      if (!isActive(data)) return finish(taskStore.getTask(taskId) || patch)
      if (design) {
        designTaskStage.value = data.stage || ''
        designElapsedSec.value = Math.floor((Date.now() - started) / 1000)
        loadingProgress.value = data.progress ?? loadingProgress.value
      } else {
        strategyProgress.value = data.progress ?? strategyProgress.value
        strategyStage.value = data.stage || ''
      }
    } catch (e) {
      if (!waiting()) return
      if (e.response?.status === 404) return pause('找不到任务记录，请检查任务列表')
      if ((resume && !timer) || ++errors >= 5) return pause('后端服务异常，暂时无法查询任务进度')
    }
    timer = setTimeout(poll, interval)
  }
  error.value = ''
  retry.value = null
  if (!design) {
    checkingStrategy.value = true
    strategyTaskStatus.value = 'running'
    strategyProgress.value = 0
    strategyStage.value = ''
  }
  stopWaiting = stop
  if (alreadyNotified) return finish(existing)
  unsubscribe = taskStore.registerTaskCompletion(taskId, finish)
  deadline = setTimeout(() => pause('等待时间较长，任务仍可能在运行，可重新查询'), 180000)
  if (resume) return poll()
  timer = setTimeout(poll, interval)
}

async function loadHistoryList() {
  historyLoading.value = true
  try {
    const res = await portfolioApi.getTimeline(20, 0)
    const data = res.data || {}
    // Z27: /portfolio/timeline 已合并 design+check，直接使用 items（移除未定义的 checks 引用）
    // P2-11 (round9 §4.5-3): 过滤无 task 关联的孤立 check 记录（#343 类「组合为空」误报）——
    // 避免历史异常记录被误读为当前检查结果；详情页仍可通过详情接口查看（含生成时间）
    const items = (data.items || []).filter(it => !(it._type === 'check' && it.orphan))

    // P0-9 (round16 3.10 R2/R3): 合并运行中的 design/check 任务
    // ① 放宽过滤为 design+check（旧只 design——策略检查运行中不可见）
    // ② 合成条目 _type 用 task 真实类型
    // ③ 去重：timeline items 已含同一 task 的（task_id 相同）→ 不重复合成，
    //    消除「一个运行中任务双显示」
    const timelineTaskIds = new Set(items.filter(it => it.task_id).map(it => String(it.task_id)))
    const runningTasks = taskStore.tasks
        .filter(t => (t.type === 'design' || t.type === 'check') && isActive(t)
                     && !(t.taskId && timelineTaskIds.has(String(t.taskId))))
        .map(t => ({
            id: t.taskId || null, _type: t.type === 'check' ? 'check' : 'design', status: 'running',
            created_at: t.createdAt || new Date().toISOString(),
            capital: '-',
            task_id: t.taskId || undefined,
        }))

    designHistoryList.value = [...runningTasks, ...items].sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
    historyLoaded.value = true
  } catch {
    toast('加载历史记录失败，请检查后端连接', 'error')
  } finally {
    historyLoading.value = false
  }
}

async function onHistorySelect(id, item) {
  // 运行中：不请求后端
  if (item?.status === 'running') {
    toast('该方案仍在生成中，请稍后再试', 'info')
    return
  }
  // 失败：展示错误详情弹窗
  if (item?.status === 'failed') {
    showErrorModal.value = true
    if (item.error_message) {
      errorDetail.value = item.error_message
    } else {
      // 列表无 error_message 时尝试从详情接口获取
      try {
        const res = await portfolioApi.getDesign(id)
        errorDetail.value = res.data?.error_message || '未知错误'
      } catch {
        errorDetail.value = '未知错误'
      }
    }
    return
  }
  // check 类型：加载策略检查详情并显示
  if (item?._type === 'check') {
    try {
      const res = await portfolioApi.getStrategyCheckDetail(id)
      const data = res.data
      if (!data) {
        toast('策略检查记录不存在', 'warning')
        return
      }
      strategyResult.value = data
      strategyTaskStatus.value = 'completed'
      strategyProgress.value = 100
      strategyStage.value = '分析完成'
      activeCoreFeature.value = 'strategy'
      return
    } catch (e) {
      toast('加载策略检查详情失败: ' + (e?.message || '网络错误'), 'error')
      return
    }
  }
  try {
    const res = await portfolioApi.getDesign(id)
    const data = res.data
    if (!data || !data.strategies || data.strategies.length === 0) {
      toast('该历史方案数据不完整', 'warning')
      return
    }
    const plans = data.plans || []
    designResult.value = { plans, design_text: data.design_text || '', market_context: data.market_context || {}, created_at: data.created_at, is_history: true, report_quality: data.report_quality || 'none' }
    designStep.value = 'result'
    designTab.value = 'cards'
    activeCoreFeature.value = 'design'
  } catch {
    toast('加载方案详情失败', 'error')
  }
}

function regenerateDesign() {
  designResult.value = null
  startDesign(designCapital.value)
}

function retryReport() {
  reportError.value = ''
  if (designResult.value) {
    designResult.value = { ...designResult.value, design_text: '' }
  }
}

async function applyPlan(plan) {
  if (applyingPlan.value) return
  applyingPlan.value = plan.style
  try {
    // round14 P0-A: 前端把 plan.allocations 构造为后端契约形态
    // {portfolio_type, symbols, weights}——旧实现把整个 plan 对象原样 POST，
    // 后端拿不到 symbols/weights → 200 空操作 + 前端假成功（docs/archived/round14 §2.2）。
    const allocations = (plan && plan.allocations) || []
    const symbols = []
    const weights = {}
    for (const a of allocations) {
      if (a.symbol && a.symbol !== 'CASH') {
        symbols.push(a.symbol)
        if (typeof a.target_weight === 'number') {
          weights[a.symbol] = a.target_weight
        }
      }
    }
    const resp = await portfolioApi.applyPortfolioDesign({
      portfolio_type: 'on_exchange',
      symbols,
      weights,
    })
    const applied = (resp.data && resp.data.applied) || []
    if (applied.length > 0) {
      toast(`已应用 ${plan.style} 方案`, 'success')
      // B7 C3：路由态下无父组件回调——直调 store 刷新三仓列表
      store.fetchEtfs()
      store.fetchEtfs('on_exchange')
      store.fetchEtfs('off_exchange')
    } else {
      // 后端 400 时走 catch；这里兜底 200 但 applied 为空（不应发生）→ 失败提示
      toast((resp.data && resp.data.message) || '组合设计中没有指定持仓', 'error')
    }
  } catch (e) {
    const detail = e.response && e.response.data && e.response.data.detail
    toast(detail || '应用方案失败', 'error')
  } finally {
    applyingPlan.value = null
  }
}
</script>

<style scoped>
.core-actions { overflow: visible; }
.core-actions-body { padding: var(--space-5); }
.core-actions-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: var(--space-4); }
.core-action-btn { display: flex; align-items: flex-start; gap: var(--space-4); padding: var(--space-5); border: 2px solid var(--color-border-light); border-radius: var(--radius-xl); background: var(--color-surface-primary); cursor: pointer; transition: var(--transition-fast); text-align: left; }
.core-action-btn:hover { border-color: var(--color-brand-300); box-shadow: var(--shadow-md); transform: translateY(-2px); }
.core-action-btn:disabled { opacity: 0.5; cursor: not-allowed; }
.action-icon { font-size: var(--font-size-3xl); line-height: 1; flex-shrink: 0; }
.action-content { display: flex; flex-direction: column; gap: var(--space-1); }
.action-title { font-size: var(--font-size-base); font-weight: var(--font-weight-semibold); color: var(--color-text-primary); }
.action-desc { font-size: var(--font-size-sm); color: var(--color-text-secondary); line-height: var(--line-height-normal); }

/* Page layout */
.ai-tools-page {
  display: flex;
  flex-direction: column;
  gap: var(--space-6);
}
</style>

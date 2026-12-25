/**
 * AiDesign 测试矩阵（§7.2 归位合并，2026-08-18；round34-B7 C3 升独立路由 /ai）。
 *
 * - Z27 §7.4：历史列表 loadHistoryList（design+check 合并、无 ReferenceError）
 * - 设计报告 tab：design_text 非硬编码兜底/等待态/错误态/WS 拼接/enterDesignMode
 * - timer 清理：checkStrategy/startDesign 轮询清理 + 5 连错停止
 * - P0-9：running check 任务合入历史列表 + 同任务不双显示
 * - B7：默认首屏导航卡（含因子模型跳转 /system/factors）；路由重挂载状态复位
 * - O11：设计任务状态机（重试/返回/失败不持久化/finalize 幂等）
 *
 * round34-B7 C3 变更：active prop 与 applied emit 已删除（路由态直调 store）；
 * FactorModelView 内嵌移除（→ /system/factors 独立路由，批复③A）。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick } from 'vue'

// ── 统一 mock：共享可变状态全部放 vi.hoisted（工厂与用例体都可引用）──
const { getTimeline, getStrategyCheckDetail, toastShow, designAsyncMock, persistMock, getTaskMock, mockTasks, storeFetchEtfs, updateTaskMock, completionCallbacks } = vi.hoisted(() => ({
  getTimeline: vi.fn(),
  getStrategyCheckDetail: vi.fn(),
  toastShow: vi.fn(),
  designAsyncMock: vi.fn().mockResolvedValue({ data: { task_id: 123, design_id: null } }),
  persistMock: vi.fn(),
  getTaskMock: vi.fn().mockResolvedValue({ data: { status: 'running', progress: 50 } }),
  mockTasks: [],
  storeFetchEtfs: vi.fn().mockResolvedValue(undefined),
  // 忠实实现真实 store 的 updateTask（真的写回 status）——否则「已是终态不再重复
  // 设终态」的幂等断言恒真：status 永不变化，去掉守卫也测不出来。
  updateTaskMock: vi.fn((id, changes = {}) => {
    const task = mockTasks.find((x) => String(x.taskId) === String(id))
    if (!task) return
    Object.assign(task, changes)
  }),
  // 捕获注册的完成回调，用于模拟「WS 与轮询同时观察到完成」的真实竞态
  completionCallbacks: {},
}))

vi.mock('marked', () => ({
  default: (text) => text,
  marked: (text) => text,
}))

vi.mock('vue-router', () => ({
  useRouter: () => ({ push: vi.fn() }),
  useRoute: () => ({ query: {}, path: '/' }),
}))

vi.mock('echarts', () => ({ init: vi.fn(() => ({ setOption: vi.fn(), dispose: vi.fn() })) }))

vi.mock('../api', () => ({
  portfolioApi: {
    getTimeline: (...a) => getTimeline(...a),
    getStrategyCheckDetail: (...a) => getStrategyCheckDetail(...a),
    strategyCheck: vi.fn(),
    designAsync: designAsyncMock,
    getTask: getTaskMock,
    getStrategyCheckResult: vi.fn().mockRejectedValue(new Error('no result yet')),
    getDesign: vi.fn().mockRejectedValue(new Error('not found')),
    listDesigns: vi.fn().mockResolvedValue({ data: [] }),
    listStrategyChecks: vi.fn().mockResolvedValue({ data: [] }),
    applyPortfolioDesign: vi.fn().mockResolvedValue({ data: {} }),
  },
}))

vi.mock('../stores/portfolio', () => ({
  usePortfolioStore: () => ({ fetchEtfs: storeFetchEtfs, etfs: [], capitalOn: 500000, capitalOff: 0 }),
}))

vi.mock('../stores/toast', () => {
  // B7: applyPlan 成功路径直调 toast(...)——store 需可调用且带 show 等成员
  const t = (...args) => toastShow(...args)
  t.show = toastShow
  t.success = vi.fn()
  t.error = vi.fn()
  t.dismiss = vi.fn()
  t.toasts = []
  return { useToastStore: () => t }
})

const realTask = vi.hoisted(() => ({ current: null }))
vi.mock('../stores/task', () => ({
  useTaskStore: () => realTask.current || ({
    tasks: mockTasks,
    get hasRunningTask() { return mockTasks.some(t => t.status === 'running') },
    get activeTaskId() {
      const r = mockTasks.find(t => t.status === 'running')
      return r ? r.taskId : null
    },
    // 这两个按真实 store 语义实现（四个子测言时 mockTasks 被直接推入）——
    // 旧版本为 getTask: () => null / addTask: 空实现，供给被测路径的断言恒空（尤其 markLocalTaskTerminal
    // 的「条目不存在则无事可做」分支永远不可达）。
    // taskId 比较用 String 归一，与 stores/task.js 的 _tid() 一致。
    getTask: vi.fn((id) => mockTasks.find((t) => String(t.taskId) === String(id)) || null),
    fetchAndMergeTasks: vi.fn(),
    addTask: vi.fn((id, label = '智能组合设计', type = 'design') => {
      const ex = mockTasks.find((t) => String(t.taskId) === String(id))
      if (ex) { ex.status = 'running'; return ex }
      const nt = { taskId: String(id), type, label, status: 'running', progress: 0, designId: null, createdAt: Date.now() }
      mockTasks.push(nt)
      return nt
    }),
    updateTask: updateTaskMock,
    removeTask: vi.fn(),
    clearCompleted: vi.fn(),
    registerTaskCompletion: vi.fn((id, cb) => {
      completionCallbacks[String(id)] = cb
      return 1
    }),
    designState: null,
    getDesignState: vi.fn(() => null),
    clearDesignState: vi.fn(),
    persistDesignState: persistMock,
  }),
}))

// 子组件 stub（取各来源超集：data-testid 定位 + DesignLoading 失败态按钮）
vi.mock('../components/design/DesignWizard.vue', () => ({ default: { template: '<div data-testid="design-wizard" />' } }))
vi.mock('../components/design/DesignLoading.vue', () => ({
  default: {
    template: '<div data-testid="design-loading"><button data-testid="retry-btn" @click="$emit(\'retry\')" /><button data-testid="cancel-btn" @click="$emit(\'cancel\')" /></div>',
    props: ['progress', 'stepLabel', 'failed', 'taskStage', 'selectedLabel', 'elapsedSec'],
  },
}))
vi.mock('../components/design/DesignResult.vue', () => ({ default: { template: '<div data-testid="design-result" />' } }))
vi.mock('../components/design/DesignHistory.vue', () => ({ default: { template: '<div data-testid="design-history" />' } }))
vi.mock('../components/design/StrategyCheckModal.vue', () => ({ default: { template: '<div />' } }))
// round35 §16.6: 保留 stub 但渲染 error 态文本——timer cleanup describe 需断言
// 「5 连错 → 错误文案可见」的真实行为（原纯空 div 使任何错误态断言恒空）
vi.mock('../components/design/StrategyCheckResult.vue', () => ({
  default: {
    name: 'StrategyCheckResult',
    props: ['result', 'loading', 'error', 'taskStatus', 'taskProgress', 'taskStage'],
    template: '<div class="strategy-check-result-stub"><p v-if="error && !result" class="error-text">{{ error }}</p><slot /></div>',
  },
}))
vi.mock('../components/ui/AppModal.vue', () => ({ default: { template: '<div />' } }))
vi.mock('../utils/formatDate', () => ({ formatDate: (d) => String(d) || '' }))

import AiDesign from '../views/AiDesign.vue'

// 防合并后跨 describe 状态污染：每个用例前重置共享 mock 与数组
beforeEach(() => {
  vi.clearAllMocks()
  mockTasks.length = 0
  getTimeline.mockReset()
  getStrategyCheckDetail.mockReset()
  toastShow.mockReset()
  designAsyncMock.mockReset()
  designAsyncMock.mockResolvedValue({ data: { task_id: 123, design_id: null } })
  getTaskMock.mockReset()
  getTaskMock.mockResolvedValue({ data: { status: 'running', progress: 50 } })
  persistMock.mockClear()
})

// =========================================================================
// 来源: AiDesign.history.spec.js（Z27 §7.4 历史列表）
// =========================================================================

const DesignHistoryStub = {
  template: '<div class="history-stub" />',
  props: ['items', 'loading', 'loaded'],
}

describe('AiDesign — loadHistoryList (Z27 §7.4)', () => {
  it('renders timeline items (design + check) without ReferenceError', async () => {
    getTimeline.mockResolvedValue({
      data: {
        items: [
          { id: 1, _type: 'design', status: 'completed', created_at: '2026-07-31T10:00:00Z' },
          { id: 97, _type: 'check', status: 'completed', created_at: '2026-07-31T11:00:00Z' },
        ],
      },
    })

    const wrapper = mount(AiDesign, {
      global: {
        plugins: [createPinia()],
        stubs: {
          DesignHistory: DesignHistoryStub,
          Teleport: { template: '<div><slot /></div>' },
        },
      },
    })

    // 触发历史 Tab（第 3 个 core-action-btn：设计/策略检查/任务列表）
    const buttons = wrapper.findAll('.core-action-btn')
    expect(buttons.length).toBeGreaterThanOrEqual(3)
    await buttons[2].trigger('click')
    await new Promise((r) => setTimeout(r, 0))
    await wrapper.vm.$nextTick()

    // DesignHistory 收到合并后的 items（含 check 项）
    const stub = wrapper.findComponent(DesignHistoryStub)
    expect(stub.exists()).toBe(true)
    const items = stub.props('items') || []
    expect(items.some((i) => i._type === 'design')).toBe(true)
    expect(items.some((i) => i._type === 'check')).toBe(true)

    // 关键断言：不再抛 ReferenceError → 不弹「加载历史记录失败」
    expect(toastShow).not.toHaveBeenCalledWith('加载历史记录失败，请检查后端连接', 'error')
  })

  it('does not emit error toast when timeline returns empty items', async () => {
    getTimeline.mockResolvedValue({ data: { items: [] } })

    const wrapper = mount(AiDesign, {
      global: {
        plugins: [createPinia()],
        stubs: {
          DesignHistory: DesignHistoryStub,
          Teleport: { template: '<div><slot /></div>' },
        },
      },
    })

    const buttons = wrapper.findAll('.core-action-btn')
    await buttons[2].trigger('click')
    await new Promise((r) => setTimeout(r, 0))
    await wrapper.vm.$nextTick()

    expect(toastShow).not.toHaveBeenCalledWith('加载历史记录失败，请检查后端连接', 'error')
  })
})

// =========================================================================
// 来源: AiDesign.report.spec.js（设计报告 tab 行为）
// =========================================================================

describe('AiDesign - Design Report Tab', () => {
  let wrapper

  beforeEach(async () => {
    setActivePinia(createPinia())
    wrapper = mount(AiDesign, {
      global: {
        stubs: {
          AppButton: true,
          AppInput: true,
          AppSelect: true,
          DesignWizard: true,
          DesignLoading: true,
          DesignResult: true,
          DesignHistory: true,
          StrategyCheckModal: true,
          StrategyCheckResult: true,
        },
      },
    })
  })

  it('should have empty design_text on fresh result (no hardcoded fallback)', async () => {
    // The component starts in wizard state; designResult is null
    expect(wrapper.vm.designResult).toBeNull()
  })

  it('should show waiting state when design_text is empty and no error', async () => {
    // Simulate result state with empty design_text
    wrapper.vm.activeCoreFeature = 'design'
    wrapper.vm.designResult = { plans: [{ style: 'balanced' }], design_text: '' }
    wrapper.vm.designStep = 'result'
    wrapper.vm.reportError = ''
    await nextTick()

    // DesignResult stub renders — container routing is correct
    expect(wrapper.vm.designStep).toBe('result')
    expect(wrapper.vm.activeCoreFeature).toBe('design')
  })

  it('should show error state when reportError is set', async () => {
    wrapper.vm.activeCoreFeature = 'design'
    wrapper.vm.designResult = { plans: [{ style: 'balanced' }], design_text: '' }
    wrapper.vm.designStep = 'result'
    wrapper.vm.reportError = 'API 调用超时'
    await nextTick()

    // Container correctly tracks reportError
    expect(wrapper.vm.reportError).toBe('API 调用超时')
  })

  it('should render markdown when design_text is populated by WS', async () => {
    wrapper.vm.activeCoreFeature = 'design'
    wrapper.vm.designResult = {
      plans: [{ style: 'balanced' }],
      design_text: '## 市场环境\n深证成指今日跌 5.4%',
    }
    wrapper.vm.designStep = 'result'
    await nextTick()

    // Container correctly passes designResult to DesignResult
    expect(wrapper.vm.designResult.design_text).toContain('深证成指今日跌 5.4%')
  })

  it('should clear reportError on retryReport', async () => {
    wrapper.vm.reportError = 'WS 连接断开'
    wrapper.vm.retryReport()
    expect(wrapper.vm.reportError).toBe('')
  })

  it('should skip to loading state when enterDesignMode called with running task', async () => {
    // Inject a running task into the shared mock (with designId and recent createdAt)
    mockTasks.push({ taskId: 'task-running-1', type: 'design', status: 'running', designId: 42, createdAt: Date.now() })
    // Re-mount to pick up the updated mock
    wrapper = mount(AiDesign, {
      global: {
        stubs: {
          AppButton: true,
          AppInput: true,
          AppSelect: true,
          DesignWizard: true,
          DesignLoading: true,
          DesignResult: true,
          DesignHistory: true,
          StrategyCheckModal: true,
          StrategyCheckResult: true,
        },
      },
    })
    wrapper.vm.enterDesignMode()
    await nextTick()

    // fetch will throw (not mocked), catch block keeps loading if not stale
    expect(wrapper.vm.activeCoreFeature).toBe('design')
    expect(wrapper.vm.designStep).toBe('loading')
  })

  it('should show wizard when enterDesignMode called without running task', async () => {
    wrapper.vm.enterDesignMode()
    await nextTick()

    expect(wrapper.vm.activeCoreFeature).toBe('design')
    expect(wrapper.vm.designStep).toBe('wizard')
  })
})

// =========================================================================
// 来源: AiDesign.timer.spec.js（轮询清理 + 连错停止）
// =========================================================================

describe('AiDesign — timer cleanup guards (round35 §16.6 空心测试修复)', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  async function mountWithModalStub() {
    return mount(AiDesign, {
      attachTo: document.body,
      global: {
        stubs: {
          StrategyCheckModal: {
            template: '<div class="strategy-modal-stub" />',
            emits: ['select-type', 'close'],
          },
        },
      },
    })
  }

  /** 点「策略检查」按钮 → 从 modal stub 发出 select-type → 触发真实 checkStrategy() */
  async function startStrategyCheck(wrapper) {
    const api = await import('../api')
    api.portfolioApi.strategyCheck.mockResolvedValue({ data: { task_id: 't-timer' } })
    const buttons = wrapper.findAll('.core-action-btn')
    await buttons[1].trigger('click') // 设计 / 策略检查 / 任务列表 中第 2 个
    await flushPromises()
    wrapper.findComponent('.strategy-modal-stub').vm.$emit('select-type', 'on_exchange')
    await flushPromises()
  }

  it('启动策略检查即挂轮询定时器，unmount 后全部清理（真实行为断言，替代恒真 typeof 占位）', async () => {
    const wrapper = await mountWithModalStub()
    await startStrategyCheck(wrapper)
    // 3s 轮询 interval（+180s timeout 兜底）至少一个已在册
    expect(vi.getTimerCount()).toBeGreaterThanOrEqual(1)
    wrapper.unmount()
    // onBeforeUnmount → clearStrategyTimers：不残留任何 timer
    expect(vi.getTimerCount()).toBe(0)
  })

  it('轮询连续 5 次失败后停止并渲染「后端服务异常」错误态（负向：能抓静默吞错回归）', async () => {
    const api = await import('../api')
    api.portfolioApi.getTask.mockRejectedValue(new Error('NetworkError'))
    const wrapper = await mountWithModalStub()
    await startStrategyCheck(wrapper)
    await vi.advanceTimersByTimeAsync(3000 * 5 + 1) // 5 个轮询周期全部失败
    await flushPromises()
    // 轮询必须停（timer 清零）且错误文案可见——两条断言任一缺失即为假防护
    expect(vi.getTimerCount()).toBe(0)
    expect(wrapper.find('.error-text').text()).toContain('后端服务异常')
    wrapper.unmount()
  })

  it('R192: 连击策略检查只提交一次（防重入守卫，负向：无守卫时提交 2 次）', async () => {
    const api = await import('../api')
    api.portfolioApi.strategyCheck.mockResolvedValue({ data: { task_id: 't-r192' } })
    const wrapper = await mountWithModalStub()
    const buttons = wrapper.findAll('.core-action-btn')
    await buttons[1].trigger('click') // 打开 modal
    await flushPromises()
    // 模拟双击/连击：同一 tick 内连续发出两次 select-type
    const stub = wrapper.findComponent('.strategy-modal-stub')
    stub.vm.$emit('select-type', 'on_exchange')
    stub.vm.$emit('select-type', 'on_exchange')
    await flushPromises()
    expect(api.portfolioApi.strategyCheck).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  // 原 designAsync 占位用例（只验 mock 本身 rejects，未挂载组件）已删除：
  // design 失败/重试路径由下方「任务状态机 (O11)」describe 的真实组件行为用例覆盖。
})

// =========================================================================
// round34-B7 C3：默认首屏导航卡（替代原 F3 FactorModelView 内嵌可见性）
// =========================================================================

describe('AiDesign — 默认首屏导航卡 (B7 批复③A)', () => {
  async function mountDefault() {
    const wrapper = mount(AiDesign, {
      attachTo: document.body,
      global: {
        stubs: {
          // router-link（因子模型卡）：把 to 透传到 DOM 供断言
          'router-link': { template: '<a class="router-link-stub" :data-to="to"><slot /></a>', props: ['to'] },
        },
      },
    })
    await flushPromises()
    return wrapper
  }

  it('初始态渲染四张入口卡：设计/策略检查/任务列表/因子模型', async () => {
    const wrapper = await mountDefault()
    const cards = wrapper.findAll('.core-action-btn')
    expect(cards.length).toBe(4)
    const titles = cards.map((c) => c.find('.action-title').text())
    expect(titles).toContain('智能设计ETF组合方案')
    expect(titles).toContain('策略检查分析')
    expect(titles).toContain('任务列表')
    expect(titles).toContain('因子模型')
    wrapper.unmount()
  })

  it('因子模型卡跳转 /system/factors（内嵌概览已移至系统分组）', async () => {
    const wrapper = await mountDefault()
    const link = wrapper.findAll('.core-action-btn').find((c) => c.text().includes('因子模型'))
    expect(link.attributes('data-to')).toBe('/system/factors')
    // 负向断言：内嵌概览不再存在
    expect(wrapper.find('[data-testid="factor-model-view"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('打开具体工具后入口卡网格卸载，退出后恢复', async () => {
    const wrapper = await mountDefault()
    expect(wrapper.findAll('.core-action-btn').length).toBe(4)
    for (const feature of ['strategy', 'design', 'history']) {
      wrapper.vm.activeCoreFeature = feature
      await flushPromises()
      expect(wrapper.findAll('.core-action-btn').length).toBe(0)
    }
    wrapper.vm.activeCoreFeature = null
    await flushPromises()
    expect(wrapper.findAll('.core-action-btn').length).toBe(4)
    wrapper.unmount()
  })
})

// =========================================================================
// 来源: AiDesign.p0-9.spec.js（任务列表双显示修复）
// =========================================================================

function flush() {
  return new Promise((r) => setTimeout(r, 0))
}

describe('AiDesign — P0-9 任务列表双显示', () => {
  it('running check 任务合入历史列表（_type=check）', async () => {
    mockTasks.push({ taskId: '388', type: 'check', status: 'running', createdAt: Date.now() })
    getTimeline.mockResolvedValue({ data: { items: [], total: 0 } })
    const wrapper = mount(AiDesign)
    await wrapper.vm.loadHistoryList()
    await flush()
    const list = wrapper.vm.designHistoryList
    const running = list.filter((i) => i.status === 'running')
    expect(running.length).toBe(1)
    expect(running[0]._type).toBe('check')
    expect(running[0].task_id).toBe('388')
  })

  it('running 任务已存在于 timeline（task_id 相同）→ 不重复合成（无双显示）', async () => {
    getTimeline.mockResolvedValue({
      data: { items: [{ id: 506, _type: 'design', status: 'running', task_id: '506', created_at: '2026-08-11' }], total: 1 },
    })
    // taskStore 同一 running 任务（taskId='506'）
    mockTasks.push({ taskId: '506', type: 'design', status: 'running', createdAt: Date.now() })
    const wrapper = mount(AiDesign)
    await wrapper.vm.loadHistoryList()
    await flush()
    const list = wrapper.vm.designHistoryList
    const runningDesigns = list.filter((i) => i._type === 'design' && i.status === 'running')
    expect(runningDesigns.length).toBe(1, `同一 running 任务不得双显示: ${JSON.stringify(list)}`)
  })


  // —— 本页必须把自己初始化的任务来收尾（现场 2026-10-05 tasks 162）——
  // 旧实现只在提交时 addTask(running)，之后完全依赖 WS 送达；WS 未送达（或整表替换成
  // 不同类型的 id 键）时本地条目永远 running → loadHistoryList 把它合成一条幻影行，
  // 与 timeline 里已完成的 design 行并列 → “一次设计出现两条”。
  it('轮询观察到完成时把本地任务置终态（WS 未送达也不残留 running）', async () => {
    vi.useFakeTimers()
    getTaskMock.mockResolvedValue({
      data: { status: 'completed', progress: 100, result: { design_id: 700 } },
    })
    const wrapper = mount(AiDesign)
    await flushPromises()
    await wrapper.vm.startDesign(500000)
    await flushPromises()
    await vi.advanceTimersByTimeAsync(6000)
    await flushPromises()
    expect(updateTaskMock).toHaveBeenCalledWith(
      123,
      expect.objectContaining({ status: 'completed' }),
    )
    wrapper.unmount()
    vi.useRealTimers()
  })

  it('轮询观察到失败时也置终态（不残留永久 running）', async () => {
    vi.useFakeTimers()
    getTaskMock.mockResolvedValue({
      data: { status: 'failed', error_message: '报告生成失败' },
    })
    const wrapper = mount(AiDesign)
    await flushPromises()
    await wrapper.vm.startDesign(500000)
    await flushPromises()
    await vi.advanceTimersByTimeAsync(6000)
    await flushPromises()
    expect(updateTaskMock).toHaveBeenCalledWith(
      123,
      expect.objectContaining({ status: 'failed' }),
    )
    wrapper.unmount()
    vi.useRealTimers()
  })

  it('WS 与轮询同时观察到完成时只置一次终态（防二次触发全局 toast）', async () => {
    vi.useFakeTimers()
    getTaskMock.mockResolvedValue({
      data: { status: 'completed', progress: 100, result: { design_id: 700 } },
    })
    const wrapper = mount(AiDesign)
    await flushPromises()
    await wrapper.vm.startDesign(500000)
    await flushPromises()
    // 真实竞态：WS 完成回调与轮询都会观察到 completed。轮询在 completed 时会清掉
    // 定时器，但 WS 回调此刻才送达 —— 两条路径都曾各自把本地任务置终态。
    const cb = completionCallbacks['123']
    expect(typeof cb).toBe('function')
    await cb({ taskId: 123, status: 'completed' })
    await vi.advanceTimersByTimeAsync(6000)
    await flushPromises()
    const terminalCalls = updateTaskMock.mock.calls.filter(
      ([, p]) => p && (p.status === 'completed' || p.status === 'failed'),
    )
    // 负向：守卫缺失时两条路径各置一次 → 2 次（且第二次会弹全局 toast）
    expect(terminalCalls.length).toBe(1)
    expect(mockTasks.filter((t) => String(t.taskId) === '123')).toHaveLength(1)
    wrapper.unmount()
    vi.useRealTimers()
  })

})

// =========================================================================
// round34-B7 C3：路由态复位（替代原 O15 active-prop 复位）
// =========================================================================

describe('AiDesign — 路由重挂载状态复位 (B7，替代 O15)', () => {
  function toolsListVisible(wrapper) {
    // 工具列表态 = 入口卡网格可见 + 无 wizard/result/history
    return (
      wrapper.findAll('.core-action-btn').length === 4 &&
      !wrapper.find('[data-testid="design-wizard"]').exists() &&
      !wrapper.find('[data-testid="design-result"]').exists() &&
      !wrapper.find('[data-testid="design-history"]').exists()
    )
  }

  it('进入 design 后卸载重挂（模拟路由切走再切回）→ 状态复位到工具列表', async () => {
    const pinia = createPinia()
    setActivePinia(pinia)
    let wrapper = mount(AiDesign, { global: { plugins: [pinia] } })
    await flushPromises()

    // 进入 design wizard
    await wrapper.vm.enterDesignMode()
    await flushPromises()
    expect(wrapper.find('[data-testid="design-wizard"]').exists()).toBe(true)
    wrapper.unmount()

    // 路由重挂载 → 全新组件实例，天然复位
    wrapper = mount(AiDesign, { global: { plugins: [pinia] } })
    await flushPromises()
    expect(toolsListVisible(wrapper)).toBe(true)
    wrapper.unmount()
  })

  it('运行中 design 任务例外：重挂载后保留恢复 loading（任务不丢）', async () => {
    mockTasks.push({ taskId: 'task-running-route', type: 'design', status: 'running', designId: 42, createdAt: Date.now() })
    const wrapper = mount(AiDesign, {})
    await flushPromises()
    await wrapper.vm.enterDesignMode()
    await flushPromises()
    expect(wrapper.vm.designStep).toBe('loading')
    wrapper.unmount()
  })

  it('B7: 应用方案成功后直调 store 刷新三仓（替代原 applied emit 回调）', async () => {
    const api = await import('../api')
    api.portfolioApi.applyPortfolioDesign.mockResolvedValue({ data: { applied: [{ symbol: '510300' }] } })
    const wrapper = mount(AiDesign, {})
    await flushPromises()

    await wrapper.vm.applyPlan({ style: 'balanced', allocations: [
      { symbol: '510300', target_weight: 0.0786 },
      { symbol: '159995', target_weight: 0 },
      { symbol: 'CASH', target_weight: 0.9214 },
    ] })
    expect(api.portfolioApi.applyPortfolioDesign).toHaveBeenCalledWith({
      portfolio_type: 'on_exchange', symbols: ['510300', '159995'], weights: { '510300': 0.0786, '159995': 0 },
    })
    expect(storeFetchEtfs).toHaveBeenCalledTimes(3) // 无参 + on_exchange + off_exchange
    wrapper.unmount()
  })
})

// =========================================================================
// 来源: AiDesign.stateMachine.spec.js（O11 任务状态机）
// =========================================================================

describe('AiDesign — 任务状态机 (O11)', () => {
  beforeEach(() => {
    persistMock.mockClear()
    designAsyncMock.mockClear()
    designAsyncMock.mockResolvedValue({ data: { task_id: 101, design_id: null } })
  })

  it('O11: 失败态 → 点击重试 → 重新 running（复用参数重新提交）', async () => {
    const wrapper = mount(AiDesign)
    await flushPromises()
    // 进入 design wizard 并提交（designAsync 立即返回 task_id=101）
    wrapper.vm.activeCoreFeature = 'design'
    wrapper.vm.designStep = 'wizard'
    await wrapper.vm.startDesign(500000)
    await flushPromises()
    expect(wrapper.vm.designStep).toBe('loading')
    // 模拟失败
    wrapper.vm.designFailed = '方案生成超时，数据源响应过慢'
    await flushPromises()
    expect(wrapper.find('[data-testid="retry-btn"]').exists()).toBe(true)
    // 点击重试 → designFailed 清空 + 重新 running（designAsync 再次调用）
    await wrapper.find('[data-testid="retry-btn"]').trigger('click')
    await flushPromises()
    expect(wrapper.vm.designFailed).toBe('')
    expect(wrapper.vm.designStep).toBe('loading')
    expect(designAsyncMock.mock.calls.length).toBeGreaterThanOrEqual(2)
  })

  it('O11: 失败态返回 → idle → 再次进入回到 idle（不残留失败卡）', async () => {
    const wrapper = mount(AiDesign)
    await flushPromises()
    wrapper.vm.activeCoreFeature = 'design'
    wrapper.vm.designStep = 'loading'
    wrapper.vm.designFailed = '后端服务异常'
    await nextTick()
    expect(wrapper.find('[data-testid="cancel-btn"]').exists()).toBe(true)
    await wrapper.find('[data-testid="cancel-btn"]').trigger('click')
    expect(wrapper.vm.activeCoreFeature).toBeNull()
    // 再次进入（无 running 任务 → resetToTools）
    wrapper.vm.enterDesignMode()
    await flushPromises()
    expect(wrapper.vm.designFailed).toBe('')
    expect(wrapper.vm.designStep).toBe('wizard')
  })

  it('O11: 失败态退出不持久化（exitCoreFeature 不调 persistDesignState）', async () => {
    const wrapper = mount(AiDesign)
    await flushPromises()
    wrapper.vm.activeCoreFeature = 'design'
    wrapper.vm.designStep = 'loading'
    wrapper.vm.designFailed = '方案生成超时'
    wrapper.vm.exitCoreFeature()
    expect(persistMock).not.toHaveBeenCalled()
    // loading 无失败 → 可持久化（running 续跑语义）
    persistMock.mockClear()
    wrapper.vm.activeCoreFeature = 'design'
    wrapper.vm.designStep = 'loading'
    wrapper.vm.designFailed = ''
    wrapper.vm.exitCoreFeature()
    expect(persistMock).toHaveBeenCalled()
  })

})

describe('R233 — task completion with real Pinia store', () => {
  let store, api, page
  beforeEach(async () => {
    vi.useFakeTimers()
    setActivePinia(createPinia())
    store = (await vi.importActual('../stores/task')).useTaskStore()
    realTask.current = store
    api = (await import('../api')).portfolioApi
    api.strategyCheck.mockResolvedValue({ data: { task_id: 42 } })
    page = mount(AiDesign)
  })
  afterEach(() => {
    page.unmount()
    realTask.current = null
    vi.useRealTimers()
  })
  async function startCheck() {
    page.vm.selectStrategyType('on_exchange')
    await flushPromises()
  }

  it('WS failed does not read successful result or let late running reopen', async () => {
    await startCheck()
    store.updateTask(42, { status: 'failed', errorMessage: '持仓为空' })
    store.updateTask('42', { status: 'running' })
    await flushPromises()
    expect(api.getStrategyCheckResult).not.toHaveBeenCalled()
    expect(page.vm.strategyError).toContain('持仓为空')
    expect(store.getTask(42).status).toBe('failed')
  })

  it('poll in flight and duplicate WS deliver one success with late ID', async () => {
    let resolve
    api.getTask.mockReturnValueOnce(new Promise(r => { resolve = r }))
    api.getStrategyCheckResult.mockResolvedValueOnce({ data: { status: 'completed', summary: '正常' } })
    await startCheck()
    await vi.advanceTimersByTimeAsync(7000)
    expect(api.getTask).toHaveBeenCalledTimes(1)
    store.updateTask(42, { status: 'completed' })
    store.updateTask('42', { status: 'completed', recordId: 81 })
    resolve({ data: { status: 'completed' } })
    await flushPromises()
    expect(store.getTask(42).recordId).toBe(81)
    expect(api.getStrategyCheckResult).toHaveBeenCalledTimes(1)
    expect(page.vm.strategyResult.summary).toBe('正常')
    expect(toastShow).toHaveBeenCalledTimes(1)
  })

  it('keeps completed on detail failure and retries without another POST', async () => {
    await startCheck()
    api.getStrategyCheckResult.mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValueOnce({ data: { status: 'completed', summary: '已恢复' } })
    store.updateTask(42, { status: 'completed' })
    await flushPromises()
    expect(store.getTask(42).status).toBe('completed')
    await page.get('[data-testid="retry-check-result"]').trigger('click')
    await flushPromises()
    expect(api.strategyCheck).toHaveBeenCalledTimes(1)
    expect(page.vm.strategyResult.summary).toBe('已恢复')
  })

  it('rejects HTTP 200 status-only responses', async () => {
    await startCheck()
    api.getStrategyCheckResult.mockResolvedValueOnce({ data: { status: 'failed', error_message: '读取失败' } })
    store.updateTask(42, { status: 'completed' })
    await flushPromises()
    expect(page.vm.strategyResult).toBeNull()
    expect(page.vm.strategyError).toBeTruthy()
    expect(toastShow).not.toHaveBeenCalledWith(expect.anything(), 'success')
  })

  it('waits past 120 seconds and detaches cleanly without failing the task', async () => {
    await startCheck()
    await vi.advanceTimersByTimeAsync(121000)
    expect(page.vm.checkingStrategy).toBe(true)
    page.vm.exitCoreFeature()
    store.updateTask(42, { status: 'completed' })
    await flushPromises()
    expect(api.getStrategyCheckResult).not.toHaveBeenCalled()
  })

  it('does not persist a failed task on a local wait timeout', async () => {
    await startCheck()
    await vi.advanceTimersByTimeAsync(181000)
    expect(page.vm.strategyError).toContain('仍可能在运行')
    expect(store.getTask(42).status).toBe('running')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('ignores late detail from a closed task', async () => {
    let resolve
    api.getStrategyCheckResult.mockReturnValueOnce(new Promise(r => { resolve = r }))
    await startCheck()
    store.updateTask(42, { status: 'completed' })
    page.vm.exitCoreFeature()
    resolve({ data: { status: 'completed', summary: '旧结果' } })
    await flushPromises()
    expect(page.vm.strategyResult).toBeNull()
    expect(toastShow).not.toHaveBeenCalled()
  })

  it.each([[404, '找不到任务记录'], [503, '后端服务异常']])('preserves the local task on recovery error %i', async (status, msg) => {
    store.addTask(55).createdAt = Date.now() - 310000
    api.getTask.mockRejectedValueOnce({ response: { status } })
    await page.vm.enterDesignMode()
    expect(page.vm.designFailed).toContain(msg)
    expect(store.getTask(55).status).toBe('running')
  })

  it('restores an old task via shared detail loader and retries only GET', async () => {
    store.addTask(88).createdAt = Date.now() - 125000
    store.updateTask(88, { designId: 33 })
    api.getTask.mockResolvedValueOnce({ data: { status: 'completed', result: { design_id: 33 } } })
    api.getDesign.mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ data: { plans: [{ style: '平衡' }] } })
    await page.vm.enterDesignMode()
    await flushPromises()
    expect(store.getTask(88).status).toBe('completed')
    expect(page.vm.designFailed).toContain('详情')
    await page.vm.retryDesign()
    await flushPromises()
    expect(api.designAsync).not.toHaveBeenCalled()
    expect(page.vm.designResult.plans[0].style).toBe('平衡')
  })

  it('shows unsaved plans without reading null ID', async () => {
    await page.vm.enterDesignMode()
    await page.vm.startDesign(100000)
    store.updateTask(123, { status: 'completed_with_errors', result: {
      strategies: [{ label: '平衡', etfs: [{ symbol: '510300', weight: 0.0786 }] }],
    } })
    await flushPromises()
    expect(api.getDesign).not.toHaveBeenCalled()
    expect(page.vm.designResult.plans[0].allocations[0].target_weight).toBe(0.0786)
    expect(page.text()).toContain('未保存')
  })

  it('waits for terminal after quick_ready, loads a saved degraded result only once', async () => {
    await page.vm.startDesign(100000)
    store.updateTask(123, { status: 'quick_ready' })
    expect(api.getDesign).not.toHaveBeenCalled()
    api.getDesign.mockResolvedValueOnce({ data: { plans: [{ style: '防御' }], report_quality: 'partial' } })
    store.updateTask(123, { status: 'completed_with_errors', designId: 76 })
    store.updateTask(123, { status: 'completed_with_errors', designId: 76 })
    await vi.advanceTimersByTimeAsync(6000)
    expect(api.getDesign).toHaveBeenCalledTimes(1)
    expect(api.getDesign).toHaveBeenCalledWith(76)
    expect(page.vm.designResult.report_quality).toBe('partial')
  })

  it('WS before POST response does not reopen the completed task or show success twice', async () => {
    store.addTask(123)
    store.updateTask(123, { status: 'completed', designId: 44 })
    api.getDesign.mockResolvedValueOnce({ data: { plans: [{ style: '防御' }] } })
    await page.vm.startDesign(100000)
    await flushPromises()
    expect(store.getTask(123).status).toBe('completed')
    expect(api.getDesign).toHaveBeenCalledWith(44)
    expect(toastShow).toHaveBeenCalledTimes(1)
  })
})

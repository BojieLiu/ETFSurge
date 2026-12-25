# Round64 代码精简审查与优化方案

2026-12-25 · 基线 `d4fadce` · 三轮复核完成，2026-12-26 按 §8 实施。§2–8 保留审查时证据，交付状态以 §1、§9 为准。本文路径相对仓库根，B 表示 `backend/app/`，T 表示 `backend/tests/`，F 表示 `frontend/src/`。行号取审查时版本。

## 1. 决策摘要

先读 §8 三轮复核结论和范围，再按 §7.4 排期。§1 批次用于分类，§3–5 为证据与备选改法。P0 表示优先核实风险，不代表已复现生产事故。

**先恢复被覆盖的测试，再消除重复状态和写入路径，最后按证据决定是否清理兼容层。** 不设删行指标。业务代码 68,234 行中，按连续十行相同计算，命中 1,615 个有效行位置，包含原件与副本。现有证据不支持此前预估的全仓可删 1.3 万至 2.6 万行。

|批次|项目|建议决策|停止或回退条件|交付状态|
|---|---|---|---|---|
|A 测试可信度|R223–225|先恢复 3 项 L1 检查，再去掉 9 个同名类副本，检查测试自带实现|收集清单丢失独有行为，或 L1 新暴露失败时先查原因|已实施 R223 `d6e91e8`、R224 `153626e`、R225 `5959fea`，报告测试随 `24d28a3`|
|B 低风险清理|R226–228|只清理已证实的局部残留，海报和自选暂列候选|遇动态使用、外部导入或互斥行为，保留该项|已实施 R226 `83260e9`、R227 `c627ed9`、R228 `116d8b3`|
|C 先保护线上能力|R229–230|明确报告校验与资讯推送的唯一生产入口|生产链未证真，不删除旧路径及其行为测试|已实施 R229 `24d28a3`、R230 `9b6e121`，资讯新增待盘中复测|
|D 业务规则收敛|R231–233|按搜索、权重、任务三条独立链处理，先对照 round63|涉及契约变化先评审，涉及数据写入用隔离库验证|已实施 R231 `f036c68`、`70a53ac`、R232 `0970d7d`、R233 `6668d95`，外部源待盘中复测|
|E 有条件合并|R234–238|五项默认暂缓，触发条件见 §8.3|需要大量模式开关、导入环或影响降级语义时停下|全部暂缓|

C、D 的正确性问题优先于 B 的美化工作。每项独立提交、独立回退，禁止批量删除未引用清单。优先安排 A、R229、R231、R233 的失败用例和数据保护，R232 先判定字段语义。本次授权仅覆盖三轮复核后的非暂缓项。

## 2. 边界、规模与复现

扫描 Git 已跟踪源码。Python 用 AST，前端用文本窗口和从 main.js 出发的导入图，另抽查路由、测试、脚本、契约、DB 与兼容导出。未把历史文档、生成物、依赖、根目录启动脚本或所有配置文件计入重复率。审查阶段未启动服务、调用行情或 LLM、改数据库、更新审计基线。没有对每一条动态导入或仓库外调用作保证。

|范围|文件|物理行|有效行估算|重复覆盖行 / 有效行|
|---|---:|---:|---:|---:|
|backend/app|154|46,815|31,766|920 / 31,766 = 2.90%|
|frontend/src 非测试（含两个 mocks 文件）|83|21,419|18,094|695 / 18,094 = 3.84%|
|backend/tests|324|66,390|44,083|1,833 / 44,083 = 4.16%|
|frontend/src/test 和散落的 spec|50|9,090|7,430|260 / 7,430 = 3.50%|
|backend/scripts（含 archive）|57|11,387|8,278|118 / 8,278 = 1.43%|
|frontend/e2e|22|1,444|1,081|0|
|frontend/scripts|2|209|165|0|

业务覆盖率为 (920 + 695) / (31,766 + 18,094) = 3.24%。零命中只说明没有达到该阈值的完全相同片段。窗口按范围分别比较，去行首尾空白，剔除空行、Python 独立字符串和整行注释，前端注释按前缀近似。行内注释、改名、跨范围和语义相同的分支可能漏检，重复模板和重叠窗口可能抬高覆盖数。每个物理位置只计一次，不能把覆盖行直接算成净删行。

### 只读探针与结果

仓库根执行，Windows 可用 `$env:PYTHONUTF8=1`，Python 片段用 PowerShell here-string 管道送入 `python -B -`。所有探针仅供复查，不新增门禁。

```powershell
python -B backend/scripts/audit_unused_symbols.py --check
python -B backend/scripts/check_api_usage.py
node frontend/scripts/check_unused_styles.mjs --check
ruff check backend/app --no-cache --select F401,F811,F841,F601,B012,B018 --statistics
```

结果依次为未引用存量 0、57/57 前端 API 方法有调用、**样式 FAIL，新增 response 一项**、所选 Ruff 规则无诊断。API 方法计数不能证明每个后端端点被使用。样式检查只覆盖 theme.css/global.css，见 frontend/scripts/check_unused_styles.mjs:22–27。后端审计将测试等纳入引用范围，跳过私有、注册及导出符号，且字符串按模块前缀匹配，见 backend/scripts/audit_unused_symbols.py:44–49、194–219。一次模块字符串引用可能让同模块多个名字计为有引用。

独立 AST 筛查对生产代码收集 Load 名、属性名、导入名，排除带装饰器和双下划线的函数或类。74 个定义未匹配，其中 44 个名字在测试文本出现，5 个在脚本出现，两组可能重叠。此算法同名会互相掩盖，动态注册会漏识别，故只用于提名。例如 Pydantic Config、可选 Agent 执行器、MCP 入口不能据此清除。前端从 F/main.js 递归解析相对路径和 @/ 的静态及字面量动态导入，命中 80/83，余下两个 mocks 由 F/test/msw.sanity.spec.js:8 使用，另一个见 R227。

重复窗口复查片段如下。修改 group 可单查某个表格范围。

```python
import ast, collections, pathlib, subprocess
paths = subprocess.check_output(["git","ls-files","-z"]).decode().split("\0")
groups = ["backend/app","frontend/src","backend/tests","ftest","backend/scripts","frontend/e2e","frontend/scripts"]
for group in groups:
    windows, hit = collections.defaultdict(list), set()
    files = total = valid = 0
    for x in paths:
        p = pathlib.Path(x)
        if p.suffix not in {".py",".vue",".js",".css",".mjs",".ts"}: continue
        g = "ftest" if x.startswith("frontend/src/") and ("/test/" in x or ".spec." in x) else next((d for d in groups if x.startswith(d+"/")), None)
        if g != group: continue
        s = p.read_text(encoding="utf-8-sig")
        py, skip = p.suffix == ".py", set()
        if py:
            for n in ast.walk(ast.parse(s)):
                if isinstance(n,ast.Expr) and isinstance(n.value,ast.Constant) and isinstance(n.value.value,str):
                    skip.update(range(n.lineno,n.end_lineno+1))
        lines = [v.strip() for i,v in enumerate(s.splitlines(),1) if i not in skip and v.strip() and not v.strip().startswith(("#",) if py else ("//","/*","*","<!--"))]
        files += 1
        total += len(s.splitlines())
        valid += len(lines)
        for i in range(len(lines)-9): windows[tuple(lines[i:i+10])].append((x,i))
    for matches in windows.values():
        if len(matches)>1: hit.update((x,k) for x,i in matches for k in range(i,i+10))
    print(group,files,total,valid,len(hit))
```

## 3. 先修测试可信度

### R223 · P0 · 不同检查同名覆盖

T/test_advice_p0a_slots.py:440/445/450 与 712/717/722 分别针对 L1 意图和 L2 提示词。前者要求至少 60 个案例并校验意图次序，后者要求至少 3 个案例并校验 ctx 与正负期望。3 对函数 AST 均不同，Python 后绑定覆盖前绑定。读取 backend/scripts/advice_evals/goldens 下两份 JSONL，跳过空行和 // 注释，L1 为 155 行、155 个唯一 ID，L2 为 16 行、16 个唯一 ID，两组缺 source/notes 均为 0。样本当前完整不等于断言生效。

**方案** 按 l1/l2 区分测试节点，保留两套不同约束。可共用 JSONL 读取，别把两套检查塞进条件分支。用临时样本破坏 L1 次序、重复 ID 或去掉来源，验证 L1 会失败且 L2 不受影响。预期这三组节点由 3 变 6。

### R224 · P1 · 完全相同的测试类重复四次

T/test_market_context.py 中 TestDesignAsyncMarketParam 在 230/304/378/452，TestLLMReportMarketAwareness 在 241/315/389/463，TestSectorAnalysisMarketAwareness 在 279/353/427/501。各组去掉定位信息后的 AST 唯一值均为 1。保留末组，前 3 × 74 = 222 个物理行位置可清理（只删 230–451 的重复定义与重复注释，不跨越文件级 fixture），保留必要注释。当前收集到 1 + 2 + 2 = 5 个对应节点，清理后节点 ID 和数量应完全一致。

```python
import ast, collections, pathlib
for p in pathlib.Path("backend/tests").rglob("*.py"):
    t = ast.parse(p.read_text(encoding="utf-8-sig"))
    for scope in [t]+[n for n in ast.walk(t) if isinstance(n,ast.ClassDef)]:
        groups = collections.defaultdict(list)
        for n in scope.body:
            if isinstance(n,(ast.FunctionDef,ast.AsyncFunctionDef,ast.ClassDef)): groups[n.name].append(n)
        for k,v in groups.items():
            if len(v)>1: print(p.name,k,[n.lineno for n in v],len({ast.dump(n) for n in v}))
```

在 backend 下隔离收集两个文件，结果为 **246 tests collected**，其中上述两组分别为 3 和 5。R223、R224 单独实施后同口径预计 249。默认加载配置的收集在 55 秒限时探针中未完成，以下仅证明名字覆盖，未运行 fixture 或测试体。实施时还须恢复默认环境复验，不能据隔离收集宣称测试通过。

```powershell
# 仅在临时 PowerShell 进程中复查，不把此环境变量带到正式验收
$env:PYTEST_DISABLE_PLUGIN_AUTOLOAD=1
python -B -m pytest -p no:cacheprovider -o addopts= --noconftest --collect-only -q tests/test_market_context.py tests/test_advice_p0a_slots.py
```

### R225 · P1 · 测试自带实现会掩盖回归

T/test_design_report_validation.py:12/29 自定义两个校验函数，44–144 的 6 + 3 个测试直接测文件内副本。生产实现位于 B/tasks/design_report.py:373/414。T/test_design_report_format.py:53 已有直接导入先例。先按 R229 确认线上行为归属，再将有效断言迁到真实调用点。负例要让生产代码少检一次截断、重复标题或越界标的时对应测试失败。若规则已废弃，记录契约依据后连同副本退役。

T/test_allocation_engine_fixes.py:619 和 T/test_large_cap_wide_basis_exclusion.py:388 起连续 53 个有效行相同，含 _candidate_pool、_allocs_by_id。跨文件没有找到 AST 完全相同的 test_ 函数。仅提取可返回独立新对象的共用数据工厂，保留层数、宽基排除等不同断言，验证打乱顺序互不污染。

## 4. 死代码处置清单

### R226 · P2 · 高置信局部残留

|位置|证据及建议|防误删验证|
|---|---|---|
|B/fetchers/sector_fetcher.py:247–248|局部 _ak_v2 只有定义，补充分支 258–262 直接调用 _ak_concept_sectors_v2。删 2 行包装|少于 60 条触发补充，热缓存不再请求，保留真正的 v2 函数|
|F/utils/chartColors.js:60、F/utils/format.js:29|getChartColor、formatAmount 在前端只找到定义，核查命名空间动态索引后删未用导出|构建及图表配色、金额格式回归，保留其他导出|
|F/styles/theme.css:568–699、F/components/market/AiAdvisor.vue:235|17 个 .response 选择器分支及 1 个局部规则，模板 13/17 已用 chat-bubble，273 起另有深层样式|只删失效分支，保留同组 .result、.report 等选择器。检查聊天流式及静态表格、标题、列表，审计由 1 降至 0，不刷新基线|

F/utils/formatDate.js:35 的 formatDateOnly 仅查到 F/test/formatDate.spec.js:66–80 测试，先核时区格式需求。B/models/schemas.py:83/148/166/204 四个响应模型没有找到明确消费方，先对照 OpenAPI、契约及外部脚本。二者均列待核，不与上述局部清理混删。

### R227 · P2 · 海报组件仅剩测试消费

F/components/common/SharePoster.vue 共 52 行，唯一直接导入为同目录 SharePoster.spec.js:3（16 行）。已查到 5 个页面或组件使用预览，包括 F/views/NewsView.vue:189、F/components/dashboard/NewsDigestList.vue:56 和 F/components/market 下 AiAdvisor.vue:76、MarketReport.vue:75、UnifiedAnalysis.vue:115，共同进入 F/composables/useSharePreview.js:5/29/66/73 → useSharePoster.js 的 Canvas 绘制、复制与下载。先确认无动态组件或仓库外入口，逐一比对五处传参，按各自产品要求把仍有价值的标题、模型、免责声明断言迁到真正输出。新断言先能抓到漏绘，再撤旧组件和专用测试。保留 useSharePoster.js、SharePreviewModal、Canvas 测试。用实际生成的非空 PNG 检查中文、长文截断、复制拒绝与下载。68 行是涉及范围，迁移后的净差另计。

### R228 · P1 · 自选写入存在一套无人调用的旧实现

B/services/market_service.py:2011/2062/2094/2110 中 add_watchlist、update_watchlist、remove_watchlist、batch_remove_watchlist 横跨 2011–2122 共 112 行。实际 HTTP 入口 B/routers/market.py:1335/1446/1474/1486 自行操作数据库。全仓按完整词搜索旧函数名，代码仅命中四个定义。四个函数均列待删候选。先比较活动路由与旧逻辑的代码前缀处理、市场回填、重名冲突及异常语义。无独有需求后只撤这四个函数及专属导入，避免借机改写活动路由。先确认导入脚本和外部调用，逐项对照 api-contracts/market/watchlist.md。隔离库核对新增、重复、改备注、改市场、删除不存在项、批删计数及随后列表缓存。线上只读测列表耗时。

### R229 · P0 · 旧报告管线藏有仍需要的校验

- B/tasks/design_report.py:576–748 的 compose_and_push_report 共 173 行，生产侧另一处命中为 B/tasks/task_manager.py:474 注释。旧路径通过 :597/601/748 管理运行态，:686 调用 _validate_report_consistency。该函数 :435–447 声明候选池外代码、缺方案、纯现金等检查。
- 实际 B/tasks/task_manager.py:295/465/476/526/558–570 构表、去重、调用报告生成并写入 full_text。未见该路径调用上述一致性函数。**只能确认该校验调用缺失，不能据此断言所有输出都错误。**
- 先对照 api-contracts/portfolio/report-quality.md、design.md 和现有 prompt。通过实际任务写库入口验证越界代码、遗漏方案、纯现金、空回复、重复标题和正常文本，核对持久化、读取结果、质量标识与日志。确认哪些校验仍属契约，迁入现有最终写入阶段，保留 _build_plan_tables、_dedup_headers 的真实调用。B/tasks/design_report.py:526 对全文抽取六位数字。用“投入 100000 元”“比较基准 000300”“新增持仓 510500”分别做反例和正例，不能原样接上正则就认作恢复保护。T/test_report_quality.py:114–153、339 以及 T/test_design_report_format.py:578–586 仍覆盖旧辅助逻辑，先迁断言，再决定辅助函数去留。候选外标的不得偷偷变更持仓，修正脚注须幂等。
- 证明无独立触发者后再退役旧协程、仅旧路径使用的 manager 和推送逻辑。保留任务通知与报告读取。同步修订 AGENTS.md 对现行报告管道的描述。不得把这 173 行计为已确认净收益。round63 R222 指数核对另行处理。

### R230 · P1 · 资讯批量推送有消费者，生产调度待证

B/tasks/news_refresh.py:17/46 的 refresh_news_cache 是检出的 news_batch 发送点，T/test_news_sort_order.py:247/276 直接调用。B/main.py:410–439 定时执行 market_data_hub.refresh_news 和摘要任务，B/routers/ws.py:97–111 首帧发送 news。F/views/NewsView.vue:349–350 消费 news_batch，api-contracts/news/all.md:215–225 明确首批和后续标题去重。

先保持连接跨越两个实际刷新周期，记录新增标题和对应批次。没有新增内容时结论为待复测。若确实缺调度，把差量广播接到现有刷新成功后的同一批真实头条上。B/services/hub/_news.py:33–48 的读取可触发懒刷新，:195–215 在失败时保留旧桶。不能额外调用一次可回源的读取来猜本轮是否成功。B/tasks/news_refresh.py:17–46 以标题集合维护上次状态，空输入会将集合清空，且发送前就更新。离线验证 A → 空或失败 → A+B、同批重名、发送失败后重连；确认 B 不漏发、A 不被误当新项，首帧与首批不重复展示。保持 api-contracts/news/all.md:228 两种消息格式，不增加第二个计时器或可靠消息队列。核对时间排序、去重、无新增不重发、重连不丢失。验收前保留发送行为和前端兼容分支，不凭 WS 101 或初始快照判定通过。

## 5. 重复业务规则及过度设计

### R231 · P0 · 同步与搜索各收敛一处，关联 round63 R220

**证据** B/tasks/startup.py:206–209 调用 B/services/instruments_sync.py:38–77，命令行另走 B/fetchers/sync_instruments.py:346–387。collect_all 在 :133–149 跳过失败段，两个写入点都只保护全空，然后删整表。只读查询当前 data/portfolio.db 仅有 US/US 120 个活跃标的。部分覆盖是可行故障机制，缺少当次日志，尚不能断言这是现存数据或容器回归的根因。

**搜索分支** B/routers/market.py:105、489 有 17 行相同查询。:158–164 任一并发分支抛错会清空两边，:170 只留 type=etf。B/services/market_service.py:585–610 跨市场查询未限定类型，统一标成 etf。:617–622 失败后可能缓存空列表，B/core/ttl.py:37 为 3,600 秒。B/fetchers/china_market.py:1849 的同名 search_etf 与 B/services/hub/_realtime.py:76–79 实际委托的函数不同。核实无动态入口后可撤前者，保留 :1878 的 fetch_etf_list。

**拆成独立变更** ① 先用隔离库刻画现状，两入口复用同一写入函数。② 采集时保留分段成功、失败、可信空集和截断信息。先保护旧数据。若分段归属无法证明，禁止删除本轮缺失的行；完整性可验证后才替换对应段。不能用 market 直接替代“同市场股票与 ETF”两个段。新增来源列或主键迁移另行设计，不在本轮默认范围。③ 对照 api-contracts/market/search.md 统一品种与市场映射，失败分支独立处理，空失败不长缓存。不得将失败结果伪装为完整成功。

**验收** 全失败不改表、部分成功不抹其他段、重复执行不增行、事务异常回滚。真实查询 510300、创新药、沪深300，分开核验 symbol/all/index 与市场筛选，检查名称、类型及来源。AAPL 不得被标成 A 股 ETF。保留 api-contracts/market/search.md:8–10、200–202 的 A 股个股优先分支与 HK/US 差异，境外 asset_type 仍是市场码，type 才是品种。统一口径不能改成所有市场都返回 asset_type=etf。不能用 ETF 修复代替指数分支复测。若 round63 已处理则只补差异。

### R232 · P0 · 权重变化后统一计算衍生字段，关联 round63 R208

B/services/strategy_design.py:685–704 桶化后计算金额和告警，:715–721 再限制层预算，:729–730 重新处理现金、金额与校验。:1316–1350 的回补没有同步所有告警。B/engine/allocation_engine.py:1847–1858、1912、1945 另有告警权重写入。历史样本 #107，588000 与 159995 的最终权重为 0.2 + 0.0786 = 0.2786，记录 0.3，高 2.14 个百分点。历史输出只能证明差异存在，须先核告警是调整前事件还是最终快照。

先对照 api-contracts/portfolio/design-precision.md、design-enhanced.md 补清告警语义。T/test_near_substitute_merge.py:126–175 已要求 merged 取保留方最终值（样例 0.24），未合并近替代取当前两只之和（0.10 + 0.08 = 0.18）。B/engine/allocation_engine.py:1945–1946 带 reduced_symbol 的事件记录调整前 wa + wb，不能因样例 #107 把所有类型一律改写。按类型和阶段分组，未定语义的事件保持原值。若契约要求最终值，优先沿用 _reconcile_after_enforce，补齐最后一次实际权重变化后的最终合计，保留约束过程中的必要检查。调整前事件和已移除标的不能直接按 0 覆盖。若需新增字段先改契约。禁止归一化，金额按资本乘目标权重，现金为 1 减非现金权重之和。无新 I/O，先建一次 symbol 索引再求和，复杂度随持仓和告警涉及的代码总数线性增长。

验 exact/coarse、预算缩放、同类合并、纯现金和缺失配对，核对 API、数据库、报告及前端。还要验证从 B/routers/portfolio.py:329–334 的 weight → target_weight 到 F/views/AiDesign.vue:693–719 的非现金映射，再到 B/routers/portfolio.py:141–159 和 B/services/portfolio/design.py:47–72 写入值。后者对缺项默认 0.1 并限制范围，不能只验 applied 非空。用隔离库验证 0.0786 原值及缺项、零权重、CASH 反例，禁止在真实组合上应用。api-contracts/portfolio/apply-design.md:35 对空映射与路由行为有差异，另列契约核对，不随精简改默认值。样本只读复核如下。

```python
import sqlite3,json
db=sqlite3.connect("file:data/portfolio.db?mode=ro",uri=True)
print(db.execute("select market,asset_type,count(*) from instruments where is_active=1 group by market,asset_type").fetchall())
for s in json.loads(db.execute("select strategies_json from portfolio_designs where id=107").fetchone()[0]):
    m={x["symbol"]:x["weight"] for x in s["etfs"]}
    for w in (s.get("risk_metrics") or {}).get("correlation_warnings") or []:
        if set(w.get("pair") or [])=={"588000","159995"}:
            print(w["pair"],[m[x] for x in w["pair"]],w.get("combined_weight"))
db.close()
```

### R233 · P1 · 一个任务只处理一次完成事件

F/views/AiDesign.vue:414/443 设计任务和 :516/536 策略任务各有 WS 回调与异步定时轮询。:518 和 :547 都取检查结果。:546 在详情返回前清定时器，若详情请求失败，:560–568 的连续错误计数可能不再前进。:572 起前端 120 秒判失败，B/tasks/strategy_check_worker.py:48 后端管线 150 秒，差 30 秒且未含排队。这是可达风险，未实测出现频率。

沿用 F/stores/task.js:87–97 的 _tid 归一化，先在本页按任务 ID 合并完成处理，单次详情请求进行中复用结果，过期回包不得覆盖新任务。轮询等待上一请求结束，区分任务失败、等待超时和详情加载失败，详情失败可重取。保持 WS 快速通知及断线轮询。仅两条链行为验证一致后再抽共用函数，避免为此引入通用状态机或另建任务仓库。核验同时完成只拉一次详情、仅一条成功提示、详情失败可恢复、121 秒仍在运行、切页卸载无残留、旧任务迟到不覆盖。保持 api-contracts/portfolio/strategy-check-v2.md 的终态定义。

### R234–238 · P2 · 有条件合并，按维护收益排序

|编号|重复或复杂度证据|最小改法及保留边界|验证|
|---|---|---|---|
|R234 LLM 客户端|B/analysis/llm/client.py:127、566 两个非流式入口，:175/629 和 :245/717 分别命中 26、28 行；B/analysis/runtime.py:73 有实际调用|优先共用响应解析和 200 错误信封处理。保留系统消息、JSON、403、限流、用量与重试语义。:298 的流式 SSE 单独维护|同输入比较成功、空 choices、200 错误、403、429、超时、取消；每次尝试只计费一次，不增加请求或最坏等待|
|R235 组合兼容层|B/services/portfolio_service.py:77 与 portfolio/__init__.py:78 各 52 个导出，54 行连续相同。portfolio/_facade_refs.py:21–46 有 8 个延迟代理，crud.py:22 和 strategy_check.py:31 另有两份同体 _facade。15 个生产文件和 26 个测试文件文本包含 portfolio_service|仅在依赖变更时核对重复的模块查找与导出维护，保留 B/routers/portfolio.py:23/66 公共入口。按使用方迁移 patch 后再决定是否撤代理，避免立即删除整个 facade|冷启动导入、任意顺序导入、patch 命中、交易成本回算、组合 CRUD、策略检查同时验证。出现循环引用停止|
|R236 监控页|F/router/index.js:43/49 挂载两个页面。F/views/system/SourceMonitor.vue:762/577 与 TokenMonitor.vue:509/386 分别重复 39/33 行，主要为 scoped CSS。:172/127 还有 18 行失败消息模板|先合并失败消息复制交互和同名同义样式，保留两页指标、数据加载和图表逻辑；避免把通用 .card 泄漏到全局|两页明暗主题、窄屏、无记录、长错误消息、复制被拒绝，保持样式 token|
|R237 行情解析|B/fetchers/sector_fetcher.py:62/95 同 25 行、:441/493 同 19 行。B/fetchers/sync_indices_meta.py:24 和 sync_instruments.py:49 的 _to_pinyin 函数体 AST 相同|仅提取纯字段转换，保留行业和概念各自源、熔断、缓存及超时。拼音辅助若需引入反向依赖则暂缓|真实字段样本离线回放，区分缺列、乱码、0 和 None。请求次数不增|
|R238 连接生命周期|F/composables/useNewsWS.js:30、useTaskWS.js:53 和 F/stores/market.js:97 三处心跳；market.js:131–164 有主动停用及退避|仅在三路生命周期一致时共用计时器清理与退避。保留各自订阅、首帧和主动断开行为。先完成 R230、233|反复挂载、断线重连、主动关闭、旧连接迟到，每个频道最多一个活动心跳|

**保留项** B/main.py:222 的 lifespan 686 行、B/services/portfolio/strategy_check.py:54 的 strategy_check 627 行、B/services/strategy_design.py:264 的 generate_enhanced_design 581 行、B/engine/allocation_engine.py:1332 的 allocate 461 行。长度仅作为定位信号。优先拆有独立不变量的片段，保留启动顺序、超时、任务回收和纯引擎边界。B/services/market_data_hub.py:45–54 的 10 个 mixin 与集中缓存共用状态，暂不因转发或重复 import 改写为新框架。

**脚本和仓库卫生** backend/scripts/probe_openrouter_free_models.py:49 与 probe_zen_model_list.py:48 有 19 行相同，:213/159 有 13 行相同。先核是否长期共维护。两者 :42/41 默认输出到已跟踪 JSON，本次 git status 已有两处修改。若要分离快照证据与临时结果，先核所有读取方并保留可追溯基线，不覆盖现有结果。一次性脚本、历史诊断、契约、测试凭据不按最后修改时间批删。

## 6. 实施、验收与反证

### 重点结论质量矩阵（基线判断与实施复核）

|判断|事实或推断|支撑|反例及行情适用性|分级及处理|
|---|---|---|---|---|
|L1 三项检查被覆盖|事实|T/test_advice_p0a_slots.py:440/712 等，6 定义只收 3|与行情无关，隔离收集未运行断言|合理，R223 恢复。恢复 3 项 `d6e91e8`|
|市场测试类可去重|事实|T/test_market_context.py:230–501，12 定义仅 3 种 AST|与行情无关，保留有效 5 节点|合理，R224。保留 5 项 `153626e`|
|当前写库链未调用旧一致性函数|静态事实|B/tasks/task_manager.py:558–570，旧调用在 design_report.py:686|可能存在别的保护，未实时生成报告|合理，先测越界样本。现行管线已验证 `24d28a3`|
|当前生产一定没有资讯增量|推断|B/main.py:410，B/tasks/news_refresh.py:46，找到 1 个发送点|动态调度与无新增均可影响结果，待真实窗口|部分合理，仅立验证项。已接入，真实增量待验 `9b6e121`|
|部分同步解释 round63 回归|推断|B/services/instruments_sync.py:51–66，活跃 US 120|本地库与容器来源可能不同，指数另有路径|部分合理，重放分段失败。已防护，容器归因未定 `f036c68`、`70a53ac`|
|历史告警与最终权重不一致|事实|B/services/strategy_design.py:699/719，#107 差 0.0214|若为纠偏前事件可以不同，历史样本不能外推当下发生率|合理，先定字段语义。快照已修复，事件保留 `0970d7d`|

本表可采信 4 项，需补证 2 项，作为实施依据的无支撑断言 0 项。本轮不对市场方向或投资建议作评价。

### 对照 docs/design-checklist.md 八项

1. 可行性。§2–5 给出静态、隔离收集、SQL 探针。默认收集未完成、外部功能尚未证真，相关条目先做验证，未验证通过的假设不直接实施。
2. 证据链。每项保留基线位置、数量或输入输出、调用方和反例。复查可用下列命令，按文件排除注释、测试和同名实现。
3. 验证窗口。涉及外部行情、搜索、资讯和实时报告的结论均为**待交易时段复测**。在真实环境交易日北京时间 9:30–11:30 / 13:00–15:00 验证，境外市场另按当地开市窗口。单次探测失败间隔至少 60 秒。
4. 非兜底。保存 as_of、来源、降级原因、关键数值和同时间参照。空列表、全现金、默认值和首帧均不得单独作为成功证明。
5. 真实调用。每个新共用函数列出生产调用方；删除后反向搜索旧符号、字符串 patch、契约、路由注册、脚本和动态入口。零调用不留新包装。
6. UI 四态。加载中清旧值，空态提示含义，错误支持重试，慢数据标注等待或时效；另测断连、乱序和卸载。浏览器走查设计、资讯、分享、监控页。
7. 复杂度。无新增无界 I/O。同步批量事务、异步超时、并发请求合并、禁止循环逐条回源。记录同环境冷暖耗时和请求数。搜索 ≤1s、自选 ≤3s、因子健康 ≤2s；首页性能 ≥60、CLS <0.1。本文未测运行时延迟，不报性能提升。超标记软债。
8. 已知盲区。避免只断言格式、理想 mock、契约漂移、样式零覆盖及降级误报。任何可观察字段或语义变化先修订对应 API 契约与核对表。沿用现有门禁，不加第 17 段，不改凭据机制。

```powershell
rg -n -w 'add_watchlist|update_watchlist|remove_watchlist|batch_remove_watchlist|compose_and_push_report|refresh_news_cache|_validate_report_consistency' backend
rg -n 'SharePoster|getChartColor\b|formatAmount\b|formatDateOnly\b|news_batch|\.response\b' frontend/src
rg -n 'delete\(Instrument\)|combined_weight|_enforce_layer_budget_final|_reconcile_after_enforce' backend/app
rg -n 'registerTaskCompletion|getStrategyCheckResult|setInterval|clearStrategyTimers' frontend/src/views/AiDesign.vue
```

### 后续实施节奏

- 先查 round63 最新状态，已修复项只做差异复核。每一批先留失败用例或等价性样本，再最小变更。开发期只跑影响范围内的 pytest、Vitest、mypy 与现有针对性审计。
- 实施验收按仓库规定启动真实服务，在 backend 执行 `python scripts/patrol.py --full`，核对其实际覆盖的全量测试、`verify_e2e.py`、前端测试及 build，遗漏项单独补跑，避免重复全量。业务输出逐项对照本方案，保留有值响应与失败反例。
- 记录净差、有效节点变化、生产调用路径数、重复请求次数及耗时。R223 预期新增 3 个有效节点，R224 应无节点变化，R231 两个写库实现收为一个，R233 同任务成功详情拉取一次。撤旧测试时列明替代断言和保留位置。
- 每批只提交白名单，按独立提交回退。涉及同步写库先在临时副本试验并核恢复；回滚代码不会自动恢复旧数据。

## 7. 职责归属、迁移顺序与旧入口退出条件

**本节是 §1 的实施导航，沿用 R223–238。** 对每条链先回答谁决定结果、谁保存、谁转发。允许保留不同使用场景的入口。收敛的对象是重复做决定、重复写入、重复触发副作用的地方。沿用现有模块，避免再加一层总调度器、事件总线或通用基类。

### 7.1 目标职责表

下表为建议的代码归属。箭头右侧是后续迁移方向，当前状态与证据见 §3–5 及本节探针。

|业务决定|负责模块|调用方保留的工作|退出条件与禁止事项|
|---|---|---|---|
|标的和指数元数据能否替换旧记录（R231）|分别由 services/instruments_sync.py 和 services/indices_meta_sync.py 负责本表事务|启动任务管时限，CLI 保留调用与输出语义，fetchers 只采集并标明各段完整性|同一张表的 CLI 与启动入口共用写入逻辑，各表 2→1。两张表分开迁移，禁止混用主键与来源规则|
|搜索命中的市场和品种（R231）|market_service 搜索逻辑按数据源映射一次，hub 保持对外入口|路由解析 kind/market、校验参数和输出契约，前端只展示|同一代码经本地表与回源的类型一致后，撤路由重复 SQL 和无调用的旧搜索。保留指数、板块的独立匹配语义|
|最后一次调整权重及衍生值（R232）|engine 保留现有纯约束计算，strategy_design 在已有回补点整理最终字段|报告、接口、组件读取同一份最终持仓，展示可以改变格式|最终快照产出后下游对 weight 写入为 0。调整前审计事件独立保留，不能被最终值抹掉|
|报告正文与质量（R229）|tasks/design_report.py 负责确定性检查和分级，tasks/task_manager.py 负责阶段、持久化与通知|LLM 只产候选文本，历史、详情、任务、WS 和前端消费已保存结果|运行中的正常分级与 B/main.py:570–600 的启动恢复分开。每阶段只产生一个质量结论，允许 pending→最终级别。旧推送入口只有在其独有保护都被验证后退出|
|任务终态与页面加载（R233）|后端 TaskManager 决定执行状态，F/stores/task.js 按任务 ID 接收状态，页面管理详情加载|WS、轮询与页面恢复都提交观察结果，页面只对本次任务请求详情并呈现|同一终态在页面只提示一次，有合法结果 ID 才首次取详情。后续补发 record_id 必须合并，不能吞掉。显式重试允许再次获取，等待超时不得写成后端失败|
|资讯刷新与广播（R230）|hub/_news.py 管缓存，main.py 已有循环安排刷新，news_refresh.py 只承担差量计算与推送|WS 连接处理初始快照，页面按标识去重和排序|一个后台周期只抓一轮，失败回放上次缓存不算新增；不另起轮询循环|
|组合服务兼容（R235）|portfolio 子模块拥有业务实现，portfolio_service.py 过渡期保留外部导入|调用方逐批直接依赖实际实现或稳定公共入口|无反向依赖、无旧 patch、无外部兼容要求后才撤相应代理；稳定公共入口可长期保留|

### 7.2 三个会改变实施顺序的核对结果

**① 搜索同步先核键，再合并写入。** B/fetchers/sync_instruments.py:143–148 用 (symbol, market) 去重，B/models/search.py:16–25 声明 symbol 单列主键。若同代码跨市场，采集可保留两行而表模型只允许一行。此为结构风险，尚无本地冲突样本。先对实际库执行只读 PRAGMA table_info(instruments)，再对写入前的分段样本检查碰撞。不能从已按主键去重的存量表推断采集无冲突。键不兼容时先保留上次有效数据并报告冲突，另行评审迁移，不能直接改主键。指数也有相同的双入口形态，B/tasks/startup.py:220–221 → services/indices_meta_sync.py:61 和 fetchers/sync_indices_meta.py:302 各一次 delete(IndexMeta)。这只证明两处写表，未证明指数搜索异常原因。先迁一张表，另一张用各自样本复验。

**② 报告先统一分级和持久化结果，再退役旧管线。** api-contracts/portfolio/report-quality.md:28–30 要求全空为 empty，至少一套含 3 只真实 ETF 且报告完整可为 full。B/tasks/task_manager.py:400–450 已有全空分支，不能删除。:566–571 使用任一非 CASH 条目，:576–578 写库异常后仍能把任务侧级别设为 full。B/routers/portfolio.py:275/355 读设计库，:376–383 经 B/tasks/task_manager.py:132–136 读任务记录，:235–258 组装 WS，存在分歧路径。:507 属于策略检查，不能拿来验证设计报告。用下列输入从同一设计 ID 验证，不对外部行情做假设。

|隔离输入|预期与决策|
|---|---|
|启动时 pending 记录的年龄分别为 4、5、6 分钟|以冻结时间测试 B/main.py:570–600 的严格早于条件，仅 6 分钟档转 fallback。另测 :601 起非终态任务恢复；任务 failed 与报告 fallback 可以并存，不能用其中一个字段覆盖另一个|
|三套真实 ETF 数为 [0,0,0]|保留 empty 及现有任务失败语义，不能被后续报告覆盖|
|[1,1,1] 或 [2,0,0]，正文完整|最大值为 1 或 2，未达到 3。先补清契约中低于阈值的级别，建议 partial，待评审后实施|
|[3,0,0]，正文完整且校验通过|满足 full 前提；数据库、任务详情、历史、通知保持一致|
|[3,0,0]，LLM 超时或返回占位|保留可用方案，按契约降级；不得显示完整报告|
|提交事务失败、记录缺失|不能广播未持久化的 full。保留已提交阶段，按现有错误契约处置，验证恢复时读取同一版本|

**③ 任务先区分执行状态和详情状态，再共用轮询。** F/stores/task.js:131–136 对 completed 与 failed 都触发回调并删除注册；F/views/AiDesign.vue:516–530 注册的策略回调未区分两者即读取结果。再加上轮询 :545–553，同一任务有两条成功处理路径。优先修正以下状态边界。

|输入顺序|任务状态归属|页面动作及可验指标|
|---|---|---|
|completed_with_errors 且无 design_id|首次写库失败，B/tasks/task_manager.py:495–503 保留任务结果|停止轮询，展示可用方案及未保存状态，不用空 ID 拉详情，不冒充已保存|
|completed_with_errors 且有 design_id|报告异常但已有设计，B/tasks/task_manager.py:603–619|允许查看已存方案并标记报告降级，任务面板仍可进入，不能统一按失败丢弃|
|WS failed 早于轮询|保留后端失败和原因|成功详情请求 0 次，成功提示 0 次|
|轮询 completed 与 WS completed 同到|store 接收一次有效转移|并发详情请求峰值 1，成功提示 1 次，清理订阅与定时器|
|completed 后首次详情请求失败|任务仍 completed|页面提示详情加载失败，可重取，不重复提交任务|
|等待超时、关闭页面、迟到响应|后端任务继续；不自行写 failed|释放页面订阅，重开后按任务 ID 恢复，旧响应不得覆盖新任务|
|设计 quick_ready 后最终完成|B/tasks/task_manager.py:453–463、508–516，同一状态横跨写库前后|无 ID 时不拉详情；回填关联后时间线不重复。若已有预览允许保留，最终报告仍须刷新，预览和终态分别统计|

补充探针在仓库根运行，均为只读。前两张表共命中 4 个全表删除点；本地 SQLite 主键查询返回 `[('symbol', 1)]`，与模型一致。

```powershell
rg -n 'delete\(Instrument\)|delete\(IndexMeta\)' backend/app
rg -n 'report_quality|has_real_etfs' backend/app/tasks/task_manager.py backend/app/routers/portfolio.py
rg -n 'registerTaskCompletion|_completionCallbacks|getStrategyCheckResult' frontend/src/stores/task.js frontend/src/views/AiDesign.vue
python -B -c "import sqlite3; c=sqlite3.connect('file:data/portfolio.db?mode=ro',uri=True); print([(r[1],r[5]) for r in c.execute('pragma table_info(instruments)') if r[5]])"
```

### 7.3 如何逐步撤掉历史兼容层

1. **列实际依赖。** 先对 B/services/portfolio/_facade_refs.py:39–46 的 8 个代理逐一记录真实调用、测试 patch、导入环和外部使用。按符号迁移，不要求一次更换 52 个导出。按名称文本匹配得到的 26 个测试文件仅作为排查范围。
2. **选一条短链试迁。** 若需试迁，从只读 list_etfs 开始。实际调用覆盖 B/services/portfolio 下 allocation.py:29/188、design.py:43/71、transfer.py:25/145/150、pnl.py:28/86、strategy_check.py:80/82，另有 crud.py:205 的 _facade().list_etfs。10 个测试文件含 portfolio_service.list_etfs，不能只检查三个模块。先让测试 patch 使用方实际查找位置，再替换一处内部反向查找。保留旧公共导入，核对返回顺序、组合过滤和数据库调用次数。若出现循环依赖，保留这个延迟引用，不新增一层代理。
3. **只撤已经迁完的代理。** 对照 `rg -n 'portfolio_service|_facade_refs|_facade\(' backend/app backend/tests backend/scripts`，确认已迁符号的内部调用不再绕回 facade，相关 patch 能确实拦截依赖，导入顺序不影响结果。再逐个处理其余代理。对外导入的移除与内部依赖清理分开评审。
4. **限制继续扩张。** 新业务直接放入拥有规则的模块。兼容入口只转发，不再复制规则、缓存、重试和数据库操作。若只有一个使用者且没有独立不变量，就留在原模块。无需新建审计脚本或门禁。

### 7.4 建议实施次序与交付证据

|顺序|实施范围|该步独立交付的证据|
|---|---|---|
|1|R223–224，R225 先补真实入口测试|恢复 L1 三项检查；保留市场上下文 5 个节点；错误样本能令现行生产路径测试失败|
|2|R229 先补写库异常和报告分级测试，R232 按告警类别分别核对，随后收尾 R225|同一设计从最终持仓到报告、存储、任务通知可逐字段对账，写库失败无虚假成功，再撤旧管线|
|3|R231 先保护全失败与部分失败时的原表，再按表评估写入合并；此项可与 2 独立开展|隔离副本比较行内容与时间，确认失败不丢数据。交易窗口按市场与品种回查。round63 已修复则仅补差异|
|4|R233 与 R230 分开实施|终态竞态矩阵通过；资讯两个周期内真实新增只推一次。两项无相互依赖|
|5|R226 仅处理已验证局部残留。R227–228 按证据单独决定，R234–238 默认暂缓|不强制抽取共用层。R235 仅在确需修改依赖或已复现代理问题时按 §7.3 试迁|

每条链先在同一固定输入上对照新旧计算结果，明确列出允许变化的字段。只在隔离测试中比较两个实现，生产中不双写、不双发、不重复请求外部服务。已有兼容入口按依赖保留，无兼容需要时用独立提交回退，不为回滚新增永久开关。若新旧输出不同且无法由契约解释，暂停该链删除，保留其余可独立交付的工作。

## 8. 三轮 review 记录与最终范围

2026-12-25，针对同一工作树分三轮复核，沿用原编号。已检查调用点、现有断言、契约和只读样本。复核结论只用于确定改动边界，未进行生产实施或运行时验收。

### 8.1 第一轮 · 遗漏与反例

|原方案遗漏或需纠正处|复核证据|修订与验收|
|---|---|---|
|R229 将策略检查接口误当成设计任务接口|B/routers/portfolio.py:376–383 与 :472–507 是两个端点|已修正 §7.2。用同一 task_id、design_id 对齐任务、通知、设计详情与历史，避免串记录。启动恢复另测，先补 report-quality.md 未列出的 fallback 兼容定义，不能直接改历史行|
|R231 非空检查漏掉静态种子|4 个动态源全部返回异常的离线合并结果仍有 46 个不同 symbol；B/services/indices_meta_sync.py:48–61 与 B/fetchers/sync_indices_meta.py:289–302 都可能继续删表|先识别来源成功与完整性；静态补充不授予删除动态行的依据。旧库保留已有效动态数据，空库可保留静态可搜能力并标明来源。既不能把静态种子删掉，也不能以 46 作为生产阈值|
|R232 忽略应用方案的下游写入|详情转换、页面提交与实际写仓共有 3 次字段交接，见 §5 R232|同一标的核对最终值、请求值和隔离库值；合并事件与最终快照分别验证。历史 #107 暂列语义待核，不据此改写历史数据|
|R233 只考虑正常完成和失败|B/tasks/task_manager.py:59–60 共 3 种活动态和 3 种终态；F/stores/task.js:131–150 回调只消费其中 2 种终态|按 §7.2 区分带 ID 和无 ID 的异常完成，补测重复、乱序、断线恢复与迟到 ID。保持 F/components/TaskIndicator.vue:19/62–73 的查看入口|
|R233 页面恢复存在作用域断裂|F/views/AiDesign.vue:219/237 的 enterDesignMode 调用定义在 startDesign 内部的 :376 私有函数；:246–254 又把异常归因于重启|仅将已有详情读取移到两个调用方可见的页面作用域。模拟超过 120 秒的已完成任务重新进入，必须加载正确设计。网络错误、404 和本地异常分别展示，不凭一次异常移除任务|

**指数失败探针** 从仓库根按 §2 方法执行。仅在内存中重放原函数的合并段，不执行抓取、同步或写库。完整异步探针等待未返回，已中止；以下只证明合并结果可以非空，未证实任何生产数据丢失。

```python
import ast,pathlib,sqlite3
p=pathlib.Path("backend/app/fetchers/sync_indices_meta.py")
nodes=ast.parse(p.read_text(encoding="utf8")).body
seed=next(n for n in nodes if isinstance(n,ast.AnnAssign) and n.target.id=="_STATIC_EXTRA_INDICES")
fn=next(n for n in nodes if getattr(n,"name","")=="collect_all")
env={"_STATIC_EXTRA_INDICES":ast.literal_eval(seed.value),"results":[TimeoutError() for _ in range(4)]}
tail=fn.body[next(i for i,n in enumerate(fn.body) if isinstance(n,ast.Assign) and n.targets[0].id=="merged"):-1]
exec(compile(ast.Module(tail,[]),str(p),"exec"),env)
rows=env["merged"]
print(len(rows),len(set(r["symbol"] for r in rows)),bool(rows))
db=sqlite3.connect("file:data/portfolio.db?mode=ro",uri=True)
print([(r[1],r[5]) for r in db.execute("pragma table_info(indices_meta)") if r[5]])
```

输出为 `46 46 True` 和 `[('symbol', 1)]`。B/models/search.py:21/61 两张表都是单列主键。B/fetchers/sync_indices_meta.py:263/274 按二元组去重。实际迁移还需在临时副本模拟相同 symbol 跨市场、并发 CLI 与启动任务、较早采集晚完成、写到中途异常，确认不会覆盖较新结果。进程内互斥不覆盖另一个进程。先验证，不预设分布式锁或表结构变更。

**任务补证** F/composables/useTaskWS.js:84–101 先提交状态，再写 record_id/design_id，回调可能先于 ID 运行。优先把同帧已有字段随状态一次交给现有 store，再按需补取缺失信息。B/routers/portfolio.py:483–491 对未完成的检查可以返回状态对象，HTTP 成功不等于检查成功。用真实 store 加可控请求验证失败响应不显示成功。F/views/AiDesign.vue:427–430/461–463 已有设计去重，详情失败时须允许显式重试，勿叠加第二套去重集合。

### 8.2 第二轮 · 误删风险

|处置|涉及项|删除前要证明的内容|
|---|---|---|
|可优先处理|R223、R224、R226 局部包装|R223 保留六项不同规则，R224 保留末组真实节点。只撤 _ak_v2 包装，不撤实际 v2 采集、缓存或其测试。样式、工具函数另查动态使用|
|有替代断言才撤|R225、R227、R233|旧测试中的断言需要在真实入口能失败。F/test/AiDesign.spec.js:702–708 仅查源码字符串，先补 WS 与轮询竞态行为测试再调整。保留 F/test/TaskIndicator.spec.js:86–108 对降级入口的覆盖|
|待核，禁止整文件删除|R228、R229、R230|旧自选仅核四个函数，报告保留正在调用的表格和标题函数，资讯保留单条与批次协议。未查清外部入口时只列候选，不为猜测中的兼容需求造包装|
|保留现有导入与命令边界|R231、R235、R237|backend/scripts/sync_instruments.py:7–17 与 sync_indices_meta.py:7–16 是重导出，T/test_instruments_sync_service.py:181–192 还断言同一函数对象。保留导入路径及现有 app.fetchers 模块入口。scripts 两文件没有 main 调用，不能把导入成功算作同步成功，也不要在精简时突然使其执行写库|
|保留特殊语义|R232、R234、R236、R238|不批量重录引擎快照，不合并不同重试预算、局部样式作用域和频道断开规则。检查取消、超时、热缓存、明暗主题及主动关闭|

**容易遗漏的失败场景** T/test_global_indices.py:464–478 的名称提到 collect_all 与 60 条，实际只验证静态 HK 项唯一且至少 10 条，不能证明四路失败时原表受保护。补测时用有动态行的隔离库，比较失败前后逐行内容与更新时间。禁止调用脚本的真实写入口测试兼容性。B/services/indices_meta_sync.py:62–88 和 B/fetchers/sync_indices_meta.py:294–316 对空拼音、空 symbol、缺字段的处理不完全相同，先记录行为差异再决定共用哪段。

### 8.3 第三轮 · 防止精简引入新的过度设计

|本轮建议|最小处理|明确暂缓或不做|
|---|---|---|
|R223–226|恢复真实断言、去同名副本、删确认无调用的包装|不按重复行数自动合并测试，不再追加门禁或基线文件|
|R227–228|完成调用与行为核对后，按组件或函数单独删除|不重写海报渲染，不把活动路由搬回旧服务|
|R229–230|在现行写库和刷新点修复已复现的偏差，复用现有质量字段及连接管理|不恢复旧报告推送管线，不新建事件总线、消息队列或刷新循环|
|R231–233|先保护旧表、在既有回补点修正确定的最终值、沿用现有 task store|不先造跨表同步框架、权重处理框架、全局任务状态机或第二个任务仓库|
|R234–238|全部暂缓。仅在同一规则需跨处同步修正、可复现分歧或能移除真实依赖时重开|R234 不合流式与非流式，R235 不以代理清零为目标，R236 不建监控基类，R237 不统一数据源生命周期，R238 不抽通用 WS 客户端|

**退出标准** 若局部修复已消除问题，且进一步拆分只会增加转发、配置开关、额外 I/O 或要求改写大量无关测试，就在局部修复处结束。保留两段短而独立的实现可以是合理结果。新增共享逻辑必须有真实调用方、可描述的共同规则与能失败的反例。未定契约、未复现的实时问题和待核删除项均单列，不阻塞独立测试修复。

## 9. 实施记录 · 2026-12-26

基线 `d4fadce`，分项提交见 §1。仅统计实施白名单，47 个文件 +1,184 / −1,499，净减 315 行，其中后端业务 −325、前端业务 −164、测试合计 +143、契约 +31。没有按行数删代码。

|项|执行结果|验证与保留边界|
|---|---|---|
|R223–224|恢复 3 个 L1 检查，保留 3 个 L2 检查；清掉 222 行同名测试类副本|两文件实施前收集 246 个节点，三个被遮蔽的检查改名独立运行。市场上下文保留 5 个对应节点|
|R225|报告校验测试导入生产函数，两个引擎测试文件共用 tests/allocation_samples.py|按调用创建新候选，保留独立业务断言。报告验证、管线等 9 文件 173 项通过|
|R226–228|去掉 _ak_v2 局部包装、两个未用导出和失效 .response 分支。移除旧 DOM 海报和 4 个非路由自选函数|保留 v2 采集与缓存、五处 Canvas 调用及活动 HTTP 路由。真实绘制函数接收品牌、标题、模型、免责声明的断言。临时 SQLite 验证前缀、US 代码、409、修改、单删 404、批删计数。清理后自选和板块 47 项通过。未动 formatDateOnly、未定响应模型或任何外部使用情况不清的批量候选|
|R229|现行管线接入正文一致性检查，成功提交才发布最终质量，失败保留最后确认状态。区分金额、比较基准与新增持仓|覆盖提交失败、记录缺失、空仓、重复说明。冻结时间模拟启动恢复，4/5/6 分钟 pending 分别为 pending/pending/fallback。保留旧独立报告入口，未变更 1–2 只 ETF 的未定分级或改写历史行|
|R230|原 120s 后台循环直接消费成功刷新的头条，按标题去重，发送异常不提交标题集合|无第二次拉取。受控输入 A → 空 → B/B/A → B/A → B/A，整批发送第二次失败，实际尝试 [A]、[B]、[B]，恢复后同批不重发。保留 news 和 news_batch 两种协议。现场观察见下|
|R231|两张表分别由一个服务写入，保留各自 CLI 和 scripts 兼容导入。以 symbol 为冲突键，市场/时间条件限制更新，静态指数只补缺；搜索隔离分段失败，不长缓存空 ETF 列表|12 文件 132 项通过、2 项排除。临时库验证回滚、跨市场保护、晚到批次 0 更新、旧动态记录保留。未取得完整性证明时不因本轮缺席删除旧标的，退市清理须另有可靠依据|
|R232|近替代及未评估配对在最终预算回补点重算，已合并按保留方，削减事件和缺失配对不改，取消提前的重复金额计算|隔离库实测 0.0786、0、缺失项 0.1，前端用例验证 CASH 不提交。真实 #108–111 见下。保留原应用接口默认值及历史事件，不批量更新快照|
|R233|现有 store 合并 WS、轮询和恢复，支持异常完成、迟到 ID、详情重读和清理，修复恢复作用域|真实 Pinia 等 5 文件 77 项通过。设计及检查页面复用局部观察逻辑，未另建状态机；组件测试覆盖乱序、失败及慢等待|
|R234–238|全部暂缓|未开展 LLM 客户端、组合兼容层、监控页、行情解析或 WS 生命周期抽象。任务 WS 仅改终态交付|

### 隔离后端与浏览器实证

Windows 本地，周六凌晨，生产数据目录的 SQLite 一致性副本，独立 DATA_DIR 和 DATABASE_URL。运行 FastAPI 和 localhost Vite，未对用户组合应用方案。外部行情与资讯均**待交易时段复测**。以下证明本轮观察到的字段和状态，不能外推盘中可用率。

- 设计任务 #190 先 quick_ready 关联设计 #108，随后 completed。任务和设计详情均为 full，数据库正文 6,338 字符，有两段主标题。50 万本金，防御、平衡、进攻分别含现金 11/10/12 行，现金权重 0.35/0.34/0.275。逐行复核 target_amount 与资本乘权重相差小于 0.006，三组权重各为 1，复算 3+2+2 条已定口径告警全部相符。第二次任务 #192 对应设计 #109，full，6,443 字符。用相同方法另核对 1,000 元的 #110 和 50 万元的 #111，最终均为 full。4 份设计共核对 12 套方案、132 行金额与 28 条告警。仅验证数据一致性，不据此评价投资建议。
- 510300 返回沪深300ETF华泰柏瑞，market=A、type=asset_type=etf。创新药 12 条中含 159622、159748，沪深300 指数 3 条含 sh000300。AAPL 默认不含个股为 0，显式 US + include_stocks=true 返回 AAPL、stock、US。启动时 A 股股票、ETF、港股段失败，美股 120 条，指数服务写入 1,064 行并保留 41 个冲突记录。ETF 命中包含列表回源，不能据此声明 A 股同步源恢复。
- 浏览器检查了运行中空筛选、已完成历史方案的三张卡片和降级提示，资讯页显示已连接、来源和真实正文。对当时可见新闻成图，预览加载成功，naturalWidth × naturalHeight = 750 × 584，本次未执行剪贴板写入或下载。
- 性能债。预热 32.0s > 30s，LLM 151.1s > 150s 提示线，510300 两次 kind=all 请求分别为 11.28s、8.453s，均超过 1s。创新药和沪深300 各 0.02s，美股 AAPL 0.016s，自选 0.078s。不可将不同关键字的耗时当作同一请求的冷热改善。

- 补验 kind=symbol，market=A 查 510300 仅命中 1 个 A 股 ETF，8.051s。global 查创新药 10 个结果，0.009s。kind=index 且 market=A 查沪深300 只含 sh000300 与 sz399300，0.009s。
- 资讯 WS 观察约 268 秒，收到 1 个初始快照。00:34:47、00:36:51 两轮刷新各有 1 条头条，未观察到新增帧。交易日 9:30–11:30 或 13:00–15:00 在真实环境核对新增标题只发一次、无新增不重发，同时复查 A 股及港股分段来源、搜索延迟和交易数据新鲜度。

### 验收记录与未结项

- 后端 `python scripts/patrol.py --full` 初次退出 1。首次误将服务副本的 DATA_DIR 同时传给测试，路径用例失败后中断。去掉覆盖后路径测试 4/4，独立补跑 `--full --layer L1-unit` 得 3,672 通过、11 跳过、22 警告。分项提交改变 HEAD，R229 提交钩子额外跑了一次全量，同样通过。随后核对工作区指纹一致才复用凭据。未跳过钩子。
- L2 分配不变量、LLM 排除检查、L4 路由、引擎纯度、异步审计和测试基线通过。mypy 154 文件通过，API 调用 57/57，未引用符号及死样式均为 0。L5 前端 npm test 与 npm run build 通过。Ruff 留 1 个 I001 提示，B/routers/market.py:876 对应基线 :903，原导入未改。L3 脚本在 backend/scripts/verify_perf.py:65 固定探测 IPv4，实际跳过，性能以本节实测为准。
- 数据健康层 120s 超时。单跑 `python scripts/data_health_check.py` 125s，13/13 通过。关键因子检查使用降级口径，报告 5 项疑似断链，不能视为数据完整。
- `verify_e2e.py` 初次 234/251，17 项失败，另有 1 项跳过、14 项因连接异常跳过。巡检仅保留输出末 8 行，下列复测有重叠，不相加替代全量结果。

|复测范围|结果|解释与下一步|
|---|---|---|
|design-quality 及末段检查|单独重放 32/40，8 次地址解析失败、14 项快速跳过|导入 app.analysis.llm 后 B/config.py:57–68 启用 IPv4，无法解析 ::1。仅在复测进程调用 disable_ipv4_only()，LLM 4/4 通过，健康返回 9/20 可用。另进程 `--module task-persistence,search,factor_ic,hk-market,us-market,round19-boundary` 34/34 通过，#195 成功关联 #111|
|健康、市场、资讯、板块、因子、数据质量等 19 个模块|151/158，另跳过 1 项|行业及概念板块均 0 条（2 项）。精确搜索 510300 返回 1 条，未达 10 条，成交额与基金规模均未达标（3 项）。instruments 120 未达 >1,000（1 项）。etf_specific 缺 4 项，门槛 ≤2（1 项）|
|分析模块|11/11 通过|资讯与板块数据覆盖仍按各自来源判断，分析流通过不抵消数据缺项|

搜索契约 api-contracts/market/search.md:29 示例只有标识字段。backend/scripts/verify_e2e.py:1080 起用单个代码的搜索结果检验全表覆盖和行情字段。实际命中的 ETF 类型正确，不能据此确认成交额、规模或来源完整。建议独立核对这些检查的数据入口，本轮未调整阈值。板块与标的分别在真实源恢复后复核，不推断容器原因。巡检没有保留首次全部失败项明细，无法将每一项与复测逐一对应，**整体 E2E 仍未通过**。

**会话承接** Round64 按 §1 各提交落地，§9 记录验证范围。后续优先复查盘中资讯、同步覆盖、搜索慢路径和 E2E 未结项。R234–238 与未证实的删除项继续保留，不能按 74 个静态候选批删。

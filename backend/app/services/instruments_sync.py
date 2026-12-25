"""instruments 表同步 service（F17, round6 §16.5）。

- 启动自动同步：lifespan 后台任务调用（不阻塞启动/健康检查，失败静默）；
- scheduler 每日 16:30 同步：复用本函数（内置防并发互斥锁，避免双写竞态）；
- 全部段失败保留旧表（N09 语义，不复用 collect_all 的空表风险）。
"""
import asyncio
import logging
import os
from datetime import datetime
from typing import cast

logger = logging.getLogger(__name__)

# F17: 防并发互斥锁 + 运行标志（启动同步与每日同步不得同时写表）
_sync_lock = asyncio.Lock()
_syncing = False

# O1 (round8 §7 P0-新): 服务层整体超时——默认 120s（可 env 覆盖），
# 覆盖 collect_all 内部所有段（含美股黑洞段），超时仅降级不阻塞启动。
_INSTRUMENTS_SYNC_TIMEOUT = float(os.environ.get("INSTRUMENTS_SYNC_TIMEOUT", "120"))


def _sync_disabled() -> bool:
    """O1: 环境开关 INSTRUMENTS_SYNC_DISABLED=1 跳过 instruments 同步。"""
    return os.environ.get("INSTRUMENTS_SYNC_DISABLED", "").strip().lower() in ("1", "true", "yes")


async def _collect() -> list[dict]:
    """复用 app.fetchers.sync_instruments 的收集逻辑（A 股/ETF/港股分段）。

    round25 R30: 原 `from scripts.sync_instruments import collect_all`——scripts/ 被
    .dockerignore 排除出容器镜像，容器内启动同步静默失败（No module named 'scripts'）；
    生产代码已移入 app/fetchers/。
    """
    from ..fetchers.sync_instruments import collect_all
    return await collect_all()


async def sync_instruments_table() -> int:
    """增量同步 instruments 表。成功返回行数；失败/被锁返回 0；永不抛异常。"""
    global _syncing
    if _sync_disabled():
        logger.info("[instruments-sync] INSTRUMENTS_SYNC_DISABLED=1 — skip")
        return 0
    if _syncing:
        logger.info("[instruments-sync] already running — skip (mutex)")
        return 0
    async with _sync_lock:
        _syncing = True
        try:
            # O1: 整体超时保护——黑洞段（US）在窗口内必然结束，不阻塞事件循环
            started = datetime.utcnow()
            rows = await asyncio.wait_for(_collect(), timeout=_INSTRUMENTS_SYNC_TIMEOUT)
            if not rows:
                logger.warning(
                    "[instruments-sync] all segments failed — keeping existing table"
                )
                return 0
            from sqlalchemy import CursorResult, Table
            from sqlalchemy.dialects.sqlite import insert

            from app.database import async_session, init_db
            from app.models.search import Instrument

            # No source guarantees a complete listing. Never infer removals from absence.
            values = []
            seen: dict[str, str] = {}
            for r in rows:
                symbol, market = r.get("symbol"), r.get("market")
                if not symbol or not market or not r.get("name"):
                    continue
                if symbol in seen:
                    if seen[symbol] != market:
                        raise ValueError(f"conflicting markets for {symbol}")
                    continue
                seen[symbol] = market
                values.append(dict(symbol=symbol, name=r["name"], market=market,
                                   asset_type=r["asset_type"], pinyin=r.get("pinyin", ""),
                                   first_letter=r.get("first_letter", ""), updated_at=started))
            if not values:
                return 0
            # Compare inside SQLite so a late CLI/startup batch cannot overwrite a
            # newer observation. Keep local activation flags and foreign-market rows.
            t = Instrument.__table__
            stmt = insert(cast(Table, t))
            new = stmt.excluded
            update_fields = ("name", "asset_type", "pinyin", "first_letter", "updated_at")
            stmt = stmt.on_conflict_do_update(
                index_elements=[t.c.symbol],
                set_={key: new[key] for key in update_fields},
                where=(
                    (t.c.market == new.market) & (t.c.asset_type == new.asset_type)
                    & (t.c.updated_at.is_(None) | (t.c.updated_at < new.updated_at))
                ),
            )
            await init_db()
            async with async_session() as session:
                result = await session.execute(stmt, values)
                await session.commit()
            written = cast(CursorResult, result).rowcount
            if written < len(values):
                logger.info("[instruments_sync] kept %d existing rows on conflict", len(values) - written)
            return written
        except Exception as e:  # noqa: BLE001 — 启动路径失败静默（不阻塞应用）
            logger.warning("[instruments-sync] failed (non-fatal): %s", e)
            return 0
        finally:
            _syncing = False

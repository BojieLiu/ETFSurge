"""向资讯频道推送本轮成功刷新的头条差量，保留原有排序。"""
import asyncio

from ..core.logging import get_logger
from ..routers.ws import manager

logger = get_logger(__name__)

_last_titles: set[str] = set()


async def refresh_news_cache(items: list[dict]) -> None:
    """空桶和整批发送失败不推进游标，重连时由 WS 初始快照补齐。"""
    seen: set[str] = set()
    new_items = []
    for item in items:
        title = item.get("title")
        if not title or title in seen:
            continue
        seen.add(title)
        if title not in _last_titles:
            new_items.append(item)
    if not seen:
        return
    if new_items:
        try:
            await asyncio.wait_for(
                manager.broadcast("news", {"type": "news_batch", "data": new_items}),
                timeout=10,
            )
        except Exception:
            logger.exception("资讯广播失败，保留上次成功的标题集合")
            return
    _last_titles.clear()
    _last_titles.update(seen)

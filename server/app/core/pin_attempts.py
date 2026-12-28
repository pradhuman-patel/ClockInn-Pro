"""Reserve an attempt before expensive PIN checks, including concurrent requests."""
import logging
import time
from fastapi import HTTPException
from app.core.config import settings
from app.core.login_attempts import _get_redis

_local = {}
_window = 300


async def reserve(scope):
    key = f"clockinn:pin:{scope}"
    redis = await _get_redis()
    if redis is None:
        now = time.monotonic()
        for old in list(_local):
            if _local[old][1] <= now:
                del _local[old]
        counter = _local.setdefault(key, [0, now + _window])
        counter[0] += 1
        count = counter[0]
    else:
        try:
            count = await redis.eval("""
                local n = redis.call('INCR', KEYS[1])
                if n == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end
                return n
            """, 1, key, _window)
        except Exception as exc:
            raise HTTPException(503, "PIN verification temporarily unavailable") from exc
    if count > settings.PIN_ATTEMPTS_LIMIT:
        logging.getLogger(__name__).warning("PIN attempts blocked")
        raise HTTPException(429, "Too many PIN attempts. Try again in five minutes.")

    async def success():
        if redis is None:
            counter[0] -= 1
        else:
            await redis.eval("if redis.call('EXISTS', KEYS[1]) == 1 then redis.call('DECR', KEYS[1]) end", 1, key)
    return success

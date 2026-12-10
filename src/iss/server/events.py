"""The event bus and the server-sent-events stream (design 2.2: one stream for issues, lists,
config, log, sync progress and remote states; `renamed` maps old addresses to new ones when a
write or a sync renames issues, so an editor tab on `#new-…` can follow)."""

import asyncio
import json
import threading
from collections.abc import AsyncGenerator, Callable
from dataclasses import dataclass
from typing import Literal

EventType = Literal["hello", "issues", "lists", "config", "log", "sync", "remotes", "renamed"]

QUEUE_SIZE = 1000
PING = ": ping\n\n"


@dataclass(frozen=True)
class Event:
    id: int
    type: EventType
    data: dict


class EventBus:
    """Publishes events to subscribers, from any thread. Ids increase by 1 from 1. A subscriber
    that raises is dropped; the others still get the event."""

    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._subs: dict[int, Callable[[Event], None]] = {}
        self._next_sub = 0
        self._last_id = 0

    @property
    def subscribers(self) -> int:
        with self._lock:
            return len(self._subs)

    def subscribe(self, fn: Callable[[Event], None]) -> Callable[[], None]:
        with self._lock:
            key = self._next_sub
            self._next_sub += 1
            self._subs[key] = fn

        def unsubscribe() -> None:
            with self._lock:
                self._subs.pop(key, None)

        return unsubscribe

    def publish(self, type: EventType, data: dict) -> Event:
        # Delivery happens under the lock so every subscriber sees events in id order even when
        # several threads publish; subscribers only hand the event on, so this stays short.
        with self._lock:
            self._last_id += 1
            ev = Event(id=self._last_id, type=type, data=data)
            for key, fn in list(self._subs.items()):
                try:
                    fn(ev)
                except Exception:
                    self._subs.pop(key, None)
            return ev


def format_sse(ev: Event) -> str:
    """One SSE message. JSON escapes newlines, so the data is always one line."""
    data = json.dumps(ev.data, separators=(",", ":"), ensure_ascii=False)
    return f"id: {ev.id}\nevent: {ev.type}\ndata: {data}\n\n"


async def sse_stream(bus: EventBus, hello: dict, heartbeat: float) -> AsyncGenerator[str]:
    """`hello` (id 0) first, then the bus's events in order, a ping after `heartbeat` seconds
    without one. If the client falls `QUEUE_SIZE` events behind, the stream ends: the client
    reconnects and refetches everything on the new `hello`."""
    loop = asyncio.get_running_loop()
    queue: asyncio.Queue[Event] = asyncio.Queue(maxsize=QUEUE_SIZE)
    overflowed = False

    def put(ev: Event) -> None:
        nonlocal overflowed
        if overflowed:
            return
        try:
            queue.put_nowait(ev)
        except asyncio.QueueFull:
            overflowed = True

    def hand_over(ev: Event) -> None:  # runs on the publishing thread
        loop.call_soon_threadsafe(put, ev)

    unsubscribe = bus.subscribe(hand_over)
    try:
        yield format_sse(Event(id=0, type="hello", data=hello))
        while not overflowed:
            try:
                ev = await asyncio.wait_for(queue.get(), heartbeat)
            except TimeoutError:
                yield PING
                continue
            if overflowed:
                break
            yield format_sse(ev)
    finally:
        unsubscribe()

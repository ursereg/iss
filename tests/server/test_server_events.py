import asyncio
import threading

import pytest

pytest.importorskip("fastapi")

from iss.server.events import Event, EventBus, format_sse, sse_stream


def test_publish_reaches_subscribers_in_order():
    bus = EventBus()
    got_a: list[Event] = []
    got_b: list[Event] = []
    bus.subscribe(got_a.append)
    bus.subscribe(got_b.append)
    e1 = bus.publish("issues", {"changed": [], "removed": []})
    e2 = bus.publish("config", {"error": None})
    assert (e1.id, e2.id) == (1, 2)
    assert got_a == [e1, e2]
    assert got_b == [e1, e2]
    assert bus.subscribers == 2


def test_unsubscribe_stops_delivery():
    bus = EventBus()
    got: list[Event] = []
    unsubscribe = bus.subscribe(got.append)
    bus.publish("log", {"entries": []})
    unsubscribe()
    unsubscribe()  # a second call is harmless
    bus.publish("log", {"entries": []})
    assert [e.id for e in got] == [1]
    assert bus.subscribers == 0


def test_failing_subscriber_dropped():
    bus = EventBus()
    got: list[Event] = []

    def boom(ev: Event) -> None:
        raise RuntimeError("gone")

    bus.subscribe(boom)
    bus.subscribe(got.append)
    bus.publish("lists", {"todo_revision": "r", "pending": 0})
    assert bus.subscribers == 1
    bus.publish("lists", {"todo_revision": "r", "pending": 1})
    assert [e.id for e in got] == [1, 2]


def test_format_sse_data_is_one_line():
    ev = Event(id=3, type="issues", data={"changed": [{"title": "a\nb", "t": "ü"}], "removed": []})
    text = format_sse(ev)
    assert text.endswith("\n\n")
    lines = text[:-2].split("\n")
    assert lines[0] == "id: 3"
    assert lines[1] == "event: issues"
    assert [ln for ln in lines if ln.startswith("data:")] == lines[2:]
    assert len(lines) == 3
    assert lines[2] == 'data: {"changed":[{"title":"a\\nb","t":"ü"}],"removed":[]}'


def test_stream_hello_events_ping():
    bus = EventBus()

    async def run() -> list[str]:
        stream = sse_stream(bus, {"server": "abc", "version": "1"}, heartbeat=0.05)
        chunks = [await anext(stream)]
        t = threading.Thread(target=bus.publish, args=("config", {"error": None}))
        t.start()
        t.join()
        chunks.append(await asyncio.wait_for(anext(stream), 2))
        chunks.append(await asyncio.wait_for(anext(stream), 2))
        await stream.aclose()
        return chunks

    hello, event, ping = asyncio.run(run())
    assert hello.startswith("id: 0\nevent: hello\n")
    assert '"server":"abc"' in hello
    assert event == 'id: 1\nevent: config\ndata: {"error":null}\n\n'
    assert ping == ": ping\n\n"


def test_stream_unsubscribes_on_close():
    bus = EventBus()

    async def run() -> None:
        stream = sse_stream(bus, {"server": "abc", "version": "1"}, heartbeat=10)
        await anext(stream)
        assert bus.subscribers == 1
        await stream.aclose()

    asyncio.run(run())
    assert bus.subscribers == 0


def test_stream_ends_on_overflow():
    bus = EventBus()

    async def run() -> list[str]:
        stream = sse_stream(bus, {"server": "abc", "version": "1"}, heartbeat=10)
        await anext(stream)
        for _ in range(1001):
            bus.publish("log", {"entries": []})
        await asyncio.sleep(0)  # let the queued call_soon_threadsafe callbacks run
        return [chunk async for chunk in stream]

    chunks = asyncio.run(run())
    assert len(chunks) <= 1000
    assert bus.subscribers == 0

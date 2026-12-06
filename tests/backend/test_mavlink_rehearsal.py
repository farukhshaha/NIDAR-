import asyncio
import time
from collections import deque

import pytest
from httpx import ASGITransport, AsyncClient

from app.api.telemetry import set_pipeline
from app.config import get_settings
from app.database.session import init_db
from app.main import app
from app.services.simulator_service import get_simulator_service
from app.telemetry.pipeline import TelemetryPipeline
from simulator.simulator import TelemetrySimulator
from tests.integration.test_pipeline_e2e import MockTransport


@pytest.mark.asyncio
async def test_map_rehearsal_uses_mavlink_and_lands_at_home(monkeypatch):
    settings = get_settings()
    monkeypatch.setattr(settings, "operation_mode", "SIMULATOR")
    await init_db()
    to_simulator = deque()
    sender = ("127.0.0.1", 14555)

    class RehearsalTransport(MockTransport):
        async def send(self, data, target_addr=None):
            assert target_addr == sender
            to_simulator.append((data, ("127.0.0.1", 14550)))
            return True

        async def inject_packet(self, data):
            await self._packet_callback(data, sender, int(time.time() * 1000))

    transport = RehearsalTransport()
    pipeline = TelemetryPipeline(transport=transport, mission_id="REHEARSAL-TEST")

    class SimulatorSocket:
        def recvfrom(self, _size):
            if not to_simulator:
                raise BlockingIOError
            return to_simulator.popleft()

        def sendto(self, data, _target):
            asyncio.create_task(transport.inject_packet(data))

        def close(self):
            pass

    def start_socket(sim):
        sim.sock = sim.recv_sock = SimulatorSocket()
        sim.is_running = True

    # Exchange real MAVLink bytes with an in-memory UDP substitute.
    monkeypatch.setattr(TelemetrySimulator, "start", start_socket)
    await pipeline.start()
    set_pipeline(pipeline)
    route = {"waypoints": [{"lat": 19.87665, "lon": 75.34340, "alt_m": 2}], "wind_east_mps": 3}
    try:
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            rejected = await client.post("/api/simulator/rehearsal", json={**route, "wind_east_mps": 7})
            assert rejected.status_code == 422
            started = await client.post("/api/simulator/rehearsal", json=route)
            assert started.status_code == 200, started.text
            assert started.json()["checks"]["route"] == "ACCEPTED"
            sim = get_simulator_service().simulator
            assert sim is not None

            async with asyncio.timeout(3):
                while sim.flight.phase != "TAKEOFF":
                    await asyncio.sleep(0.05)

            phases = set()
            for _ in range(1200):
                phases.add(sim.flight.phase)
                sim.flight.step()
                if not sim.flight.armed and sim.flight.phase == "GROUND":
                    break
            assert {"TAKEOFF", "CRUISE", "RETURN_HOME", "LANDING"} <= phases
            assert sim.flight.current_wp_idx == 1
            assert sim.flight.phase == "GROUND"
            assert not sim.flight.armed
            assert sim.flight.latitude == sim.flight.home_lat
            assert sim.flight.longitude == sim.flight.home_lon

            monkeypatch.setattr(settings, "operation_mode", "HARDWARE")
            blocked = await client.post("/api/simulator/rehearsal", json=route)
            assert blocked.status_code == 409
    finally:
        await get_simulator_service().stop()
        await pipeline.stop()
        set_pipeline(None)

"""Stage 1 regression tests: connection/source separation, hardware isolation, staleness/link-loss, and ABORT/LAND audit."""
import asyncio
import time
import pytest
from fastapi.testclient import TestClient
from httpx import AsyncClient, ASGITransport
from pymavlink.dialects.v20 import common as mavlink2

from app.main import app
from app.config import get_settings, update_settings
from app.api.telemetry import set_pipeline
from app.database.models import Mission, TelemetryPacket, current_time_ms
from app.database.session import init_db, AsyncSessionLocal
from app.services.simulator_service import get_simulator_service
from app.telemetry.pipeline import TelemetryPipeline
from tests.integration.test_pipeline_e2e import MockTransport


@pytest.fixture(autouse=True)
def reset_operation_mode_to_simulator():
    """Restore SIMULATOR mode after each test so tests remain isolated."""
    orig = get_settings().model_dump()
    yield
    update_settings(**orig)


@pytest.mark.asyncio
async def test_browser_ws_online_with_no_aircraft_heartbeat_does_not_start_simulator():
    """Connecting/reconnecting browser WebSocket must keep vehicle DISCONNECTED, source UNKNOWN, and simulator stopped."""
    await init_db()
    update_settings(operation_mode="SIMULATOR")
    sim_svc = get_simulator_service()
    await sim_svc.stop()

    transport = MockTransport()
    pipeline = TelemetryPipeline(transport=transport, mission_id="TEST-STAGE1-WS")
    await pipeline.start()
    set_pipeline(pipeline)

    try:
        # Use TestClient without lifespan context manager so UDP port 14550 is not rebound
        client = TestClient(app)
        with client.websocket_connect("/ws/telemetry") as ws1:
            init_msg1 = ws1.receive_json()
            assert init_msg1["type"] == "INITIAL_STATE"
            telem = init_msg1["telemetry"]
            assert telem["data_health"]["status"] == "DISCONNECTED"
            assert telem["data_source"] == "UNKNOWN"
            assert telem["last_heartbeat_at"] is None

            # Opening a second browser tab must not start simulator implicitly
            with client.websocket_connect("/ws/telemetry") as ws2:
                init_msg2 = ws2.receive_json()
                assert init_msg2["type"] == "INITIAL_STATE"
                assert sim_svc.is_active is False

            health_res = client.get("/api/health")
            assert health_res.status_code == 200
            health_data = health_res.json()
            assert health_data["websocket_client_count"] >= 1
            assert health_data["simulator_active"] is False
            assert health_data["data_source"] == "UNKNOWN"
            assert health_data["last_heartbeat_at"] is None
            assert health_data["data_health"]["status"] == "DISCONNECTED"
    finally:
        await sim_svc.stop()
        await pipeline.stop()
        set_pipeline(None)


@pytest.mark.asyncio
async def test_explicit_simulator_start_and_hardware_isolation():
    """Simulator, replay, and mock GNSS work in SIMULATOR mode and are blocked/isolated in HARDWARE mode."""
    await init_db()
    update_settings(operation_mode="SIMULATOR", drone_ip="192.168.50.10")
    sim_svc = get_simulator_service()
    await sim_svc.stop()

    transport = MockTransport()
    pipeline = TelemetryPipeline(transport=transport, mission_id="TEST-STAGE1-HW")
    await pipeline.start()
    set_pipeline(pipeline)

    try:
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as ac:
            # 1. Explicit simulator start works in SIMULATOR mode
            res_start = await ac.post("/api/simulator/start", json={"rate_hz": 5.0})
            assert res_start.status_code == 200
            assert sim_svc.is_active is True

            # 2. Mock GNSS works in SIMULATOR mode and marks non-hardware source
            res_mock = await ac.post("/api/telemetry/mock-gps", json={"enabled": True})
            assert res_mock.status_code == 200
            assert pipeline.latest_state.mock_gnss_active is True

            # 3. Switching to HARDWARE mode stops simulator/mock GNSS and locks them out
            res_cfg = await ac.post("/api/config/network", json={"operation_mode": "HARDWARE"})
            assert res_cfg.status_code == 200
            assert sim_svc.is_active is False
            assert pipeline.latest_state.mock_gnss_active is False
            assert pipeline.latest_state.data_source == "UNKNOWN"

            # Simulator start, fault inject, mock GNSS, and replay must return 409 in HARDWARE mode
            assert (await ac.post("/api/simulator/start", json={"rate_hz": 10.0})).status_code == 409
            assert (await ac.post("/api/simulator/inject", json={"mode": "gap"})).status_code == 409
            assert (await ac.post("/api/telemetry/mock-gps", json={"enabled": True})).status_code == 409
            assert (
                await ac.post("/api/telemetry/replay/start", json={"mission_id": "TEST-STAGE1-HW"})
            ).status_code == 409

            # 4. Loopback packet (standalone simulator) is blocked in HARDWARE mode when drone_ip is remote
            mav = mavlink2.MAVLink(None)
            hb = mav.heartbeat_encode(
                mavlink2.MAV_TYPE_QUADROTOR,
                mavlink2.MAV_AUTOPILOT_GENERIC,
                mavlink2.MAV_MODE_FLAG_SAFETY_ARMED,
                3,
                mavlink2.MAV_STATE_ACTIVE,
            )
            now_ms = int(time.time() * 1000)
            await pipeline._on_raw_packet_received(hb.pack(mav), ("127.0.0.1", 14550), now_ms)
            await asyncio.sleep(0.05)
            assert pipeline.latest_state.data_source == "UNKNOWN"
            assert pipeline.latest_state.last_heartbeat_at is None

            # 5. Packet from configured hardware drone_ip IS accepted as HARDWARE
            await pipeline._on_raw_packet_received(hb.pack(mav), ("192.168.50.10", 14550), now_ms)
            await asyncio.sleep(0.05)
            assert pipeline.latest_state.data_source == "HARDWARE"
            assert pipeline.latest_state.last_heartbeat_at == now_ms
    finally:
        await sim_svc.stop()
        await pipeline.stop()
        set_pipeline(None)


@pytest.mark.asyncio
async def test_replay_stays_distinct_from_live_and_hardware():
    """Replay must tag data_source=REPLAY and must not fake a LIVE hardware vehicle link."""
    await init_db()
    update_settings(operation_mode="SIMULATOR")
    mission_id = f"MIS-REPLAY-{current_time_ms()}"

    async with AsyncSessionLocal() as session:
        session.add(Mission(mission_id=mission_id, drone_id="VEGAPilot-01", name="Replay Test", status="ACTIVE"))
        now_ms = current_time_ms()
        session.add(
            TelemetryPacket(
                mission_id=mission_id,
                drone_id="VEGAPilot-01",
                source_sequence=1,
                receive_sequence=1,
                message_type="HEARTBEAT",
                source_timestamp=now_ms,
                received_at=now_ms,
                processed_at=now_ms,
                raw_message_type="HEARTBEAT",
                payload_json='{"base_mode": 128, "custom_mode": 3}',
                is_valid=True,
            )
        )
        await session.commit()

    transport = MockTransport()
    pipeline = TelemetryPipeline(transport=transport, mission_id=mission_id)
    await pipeline.start()
    set_pipeline(pipeline)

    try:
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as ac:
            res = await ac.post("/api/telemetry/replay/start", json={"mission_id": mission_id, "speed": 10.0})
            assert res.status_code == 200
            await asyncio.sleep(0.05)
            assert pipeline.latest_state.data_source in ("REPLAY", "UNKNOWN")
            assert pipeline.latest_state.data_health.status == "DISCONNECTED"
            await ac.post("/api/telemetry/replay/stop")
    finally:
        await pipeline.stop()
        set_pipeline(None)


@pytest.mark.asyncio
async def test_stale_link_loss_and_low_battery_without_aircraft_landing():
    """Verify STALE -> DISCONNECTED transitions preserve last-known values and low battery does not invent LAND mode."""
    await init_db()
    update_settings(
        operation_mode="SIMULATOR",
        stale_threshold_degraded_ms=80,
        stale_threshold_stale_ms=150,
        disconnected_timeout_ms=500,
    )
    transport = MockTransport()
    pipeline = TelemetryPipeline(transport=transport, mission_id="TEST-STAGE1-STALE")
    await pipeline.start()
    set_pipeline(pipeline)

    try:
        mav = mavlink2.MAVLink(None)
        now_ms = int(time.time() * 1000)

        # Send HEARTBEAT (AUTO mode) + SYS_STATUS (10% critical battery)
        hb = mav.heartbeat_encode(
            mavlink2.MAV_TYPE_QUADROTOR,
            mavlink2.MAV_AUTOPILOT_GENERIC,
            mavlink2.MAV_MODE_FLAG_SAFETY_ARMED,
            3,  # AUTO
            mavlink2.MAV_STATE_ACTIVE,
        )
        sys_msg = mav.sys_status_encode(0, 0, 0, 200, 14200, 1000, 10, 0, 0, 0, 0, 0, 0)
        mav.seq = 1
        b1 = hb.pack(mav)
        mav.seq = 2
        b2 = sys_msg.pack(mav)

        await pipeline._on_raw_packet_received(b1 + b2, ("127.0.0.1", 14550), now_ms)
        await asyncio.sleep(0.08)

        assert pipeline.latest_state.data_health.status == "LIVE"
        assert pipeline.latest_state.battery.percentage == 10
        assert pipeline.latest_state.flight.mode == "AUTO"  # Low battery must NOT fabricate LAND

        # Wait past 150ms stale threshold and 250ms health-monitor tick
        await asyncio.sleep(0.32)
        health_stale = pipeline.latest_state.data_health
        assert health_stale.status in ("STALE", "DISCONNECTED")
        assert pipeline.latest_state.battery.percentage == 10  # Preserved

        # Wait past 500ms disconnect timeout and next health-monitor tick
        await asyncio.sleep(0.38)
        health_lost = pipeline.latest_state.data_health
        assert health_lost.status == "DISCONNECTED"
        assert health_lost.last_packet_age_ms is not None and health_lost.last_packet_age_ms >= 500
        assert pipeline.latest_state.battery.percentage == 10  # Preserved
        assert pipeline.latest_state.flight.mode == "AUTO"  # Last known preserved
    finally:
        await pipeline.stop()
        set_pipeline(None)


@pytest.mark.asyncio
async def test_abort_and_land_shared_mapping_red_flag_preserved():
    """Verify ABORT and LAND preserve MAV_CMD_NAV_LAND mapping while surfacing the shared-mapping warning."""
    await init_db()
    transport = MockTransport()
    pipeline = TelemetryPipeline(transport=transport, mission_id="TEST-STAGE1-CMD")
    await pipeline.start()
    set_pipeline(pipeline)

    try:
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as ac:
            res_abort = await ac.post("/api/commands/send", json={"command": "ABORT"})
            assert res_abort.status_code == 200
            abort_data = res_abort.json()
            assert abort_data["command_id"] == mavlink2.MAV_CMD_NAV_LAND
            assert "shared_mapping_warning" in abort_data

            res_land = await ac.post("/api/commands/send", json={"command": "LAND"})
            assert res_land.status_code == 200
            land_data = res_land.json()
            assert land_data["command_id"] == mavlink2.MAV_CMD_NAV_LAND
            assert "shared_mapping_warning" in land_data
    finally:
        await pipeline.stop()
        set_pipeline(None)

"""Tests for MAVLink command gating, dispatch, lifecycle outcomes, source isolation, and event tracking."""
import asyncio
import time
import pytest
from httpx import AsyncClient, ASGITransport
from pymavlink.dialects.v20 import common as mavlink2

from app.main import app
from app.api.telemetry import get_pipeline, set_pipeline
from app.config import get_settings, update_settings
from app.database.session import init_db
from app.telemetry.pipeline import TelemetryPipeline
from tests.integration.test_pipeline_e2e import MockTransport


@pytest.fixture(autouse=True)
def restore_settings():
    orig = get_settings().model_dump()
    yield
    update_settings(**orig)


@pytest.mark.asyncio
async def test_commands_and_events_api():
    await init_db()
    update_settings(vehicle_source="LOCAL_SIMULATOR", operation_mode="SIMULATOR")
    transport = MockTransport()
    pipeline = TelemetryPipeline(transport=transport, mission_id="TEST-CMD-01")
    await pipeline.start()
    set_pipeline(pipeline)

    try:
        mav = mavlink2.MAVLink(None, srcSystem=1, srcComponent=1)
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as ac:
            # 0. Before first heartbeat, routine manual & mission commands are gated
            blocked = await ac.post("/api/commands/send", json={"command": "ARM"})
            assert blocked.status_code == 409
            assert "heartbeat" in blocked.json()["detail"].lower()

            # Inject initial STANDBY disarmed heartbeat so vehicle link is LIVE
            hb_init = mav.heartbeat_encode(
                mavlink2.MAV_TYPE_QUADROTOR,
                mavlink2.MAV_AUTOPILOT_GENERIC,
                mavlink2.MAV_MODE_FLAG_CUSTOM_MODE_ENABLED,
                0,
                mavlink2.MAV_STATE_STANDBY,
            )
            await pipeline._on_raw_packet_received(hb_init.pack(mav), ("127.0.0.1", 14555), int(time.time() * 1000))
            await asyncio.sleep(0.05)
            assert pipeline.latest_state.data_health.status == "LIVE"

            # 1. Send ARM command -> Sent (awaiting ACK)
            res = await ac.post("/api/commands/send", json={"command": "ARM"})
            assert res.status_code == 200
            cmd_data = res.json()
            assert cmd_data["command_name"] == "ARM"
            assert cmd_data["status"] == "SENT"
            assert cmd_data["outcome_label"] == "Sent"
            assert cmd_data["transport_sent"] is True

            # 2. Check command history
            res_hist = await ac.get("/api/commands/history")
            assert res_hist.status_code == 200
            hist = res_hist.json()
            assert len(hist) > 0
            assert any(c["command_name"] == "ARM" and c["outcome_label"] == "Sent" for c in hist)

            # 3. Simulate COMMAND_ACK(ACCEPTED) WITHOUT armed telemetry transition yet -> Accepted (not Effect observed)
            await pipeline._handle_command_ack(
                command_id=mavlink2.MAV_CMD_COMPONENT_ARM_DISARM,
                result=mavlink2.MAV_RESULT_ACCEPTED,
                recv_ms=int(time.time() * 1000),
            )

            res_hist_ack = await ac.get("/api/commands/history")
            arm_ack = next(c for c in res_hist_ack.json() if c["command_name"] == "ARM")
            assert arm_ack["status"] == "ACKNOWLEDGED"
            assert arm_ack["outcome_label"] == "Accepted"
            assert arm_ack["effect_observed"] is False

            # 3b. Follow-up telemetry confirming armed=True promotes outcome_label -> Effect observed
            mav.seq += 1
            hb_armed = mav.heartbeat_encode(
                mavlink2.MAV_TYPE_QUADROTOR,
                mavlink2.MAV_AUTOPILOT_GENERIC,
                mavlink2.MAV_MODE_FLAG_CUSTOM_MODE_ENABLED | mavlink2.MAV_MODE_FLAG_SAFETY_ARMED,
                4,  # GUIDED
                mavlink2.MAV_STATE_ACTIVE,
            )
            await pipeline._on_raw_packet_received(hb_armed.pack(mav), ("127.0.0.1", 14555), int(time.time() * 1000) + 10)
            await asyncio.sleep(0.05)

            res_hist_obs = await ac.get("/api/commands/history")
            arm_obs = next(c for c in res_hist_obs.json() if c["command_name"] == "ARM")
            assert arm_obs["outcome_label"] == "Effect observed"
            assert arm_obs["effect_observed"] is True

            # 4. Check events API
            res_events = await ac.get("/api/commands/events")
            assert res_events.status_code == 200
            events = res_events.json()
            assert len(events) > 0
            assert any(e["event_type"] in ("COMMAND_SENT", "COMMAND_ACKNOWLEDGED") for e in events)

            # 5. Waypoints management
            wps = [
                {"id": 1, "lat": 19.8765, "lon": 75.3432, "alt_m": 25.0, "command": "TAKEOFF", "action": "TAKEOFF"},
                {"id": 2, "lat": 19.8780, "lon": 75.3450, "alt_m": 35.0, "command": "WAYPOINT", "action": "NAVIGATE"},
                {"id": 3, "lat": 19.8765, "lon": 75.3432, "alt_m": 0.0, "command": "RTL", "action": "RTL"},
            ]
            res_wp_save = await ac.post("/api/commands/waypoints", json={"waypoints": wps})
            assert res_wp_save.status_code == 200
            assert res_wp_save.json()["waypoint_count"] == 3

            res_wp_get = await ac.get("/api/commands/waypoints")
            assert res_wp_get.status_code == 200
            saved_wps = res_wp_get.json()["waypoints"]
            assert len(saved_wps) == 3
            assert saved_wps[1]["lat"] == 19.8780
    finally:
        await pipeline.stop()
        set_pipeline(None)


@pytest.mark.asyncio
async def test_command_gating_rejection_transport_fail_timeout_and_source_isolation():
    """Verify AUTO lockout, rejection, transport send failure, timeout No reply, and source-switch isolation."""
    await init_db()
    update_settings(vehicle_source="LOCAL_SIMULATOR", operation_mode="SIMULATOR", drone_ip="192.168.50.10", drone_port=14550)

    class FlakyTransport(MockTransport):
        def __init__(self):
            super().__init__()
            self.fail_next_send = False

        async def send(self, data: bytes, target_addr=None) -> bool:
            if self.fail_next_send:
                self.fail_next_send = False
                return False
            return await super().send(data, target_addr)

    transport = FlakyTransport()
    pipeline = TelemetryPipeline(transport=transport, mission_id="TEST-CMD-STAGE4")
    await pipeline.start()
    set_pipeline(pipeline)

    try:
        mav = mavlink2.MAVLink(None, srcSystem=1, srcComponent=1)
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as ac:
            # 1. Connect LIVE in GUIDED mode
            hb_guided = mav.heartbeat_encode(2, 3, 128 | 1, 4, 4)  # ARMED, GUIDED
            await pipeline._on_raw_packet_received(hb_guided.pack(mav), ("127.0.0.1", 14555), int(time.time() * 1000))
            await asyncio.sleep(0.05)

            # Rejected command (COMMAND_ACK non-zero MAV_RESULT)
            res_loiter = await ac.post("/api/commands/send", json={"command": "LOITER"})
            assert res_loiter.status_code == 200
            loiter_id = res_loiter.json()["id"]
            await pipeline._handle_command_ack(
                command_id=mavlink2.MAV_CMD_NAV_LOITER_UNLIM,
                result=mavlink2.MAV_RESULT_UNSUPPORTED,
                recv_ms=int(time.time() * 1000),
            )
            hist_rej = next(c for c in (await ac.get("/api/commands/history")).json() if c["id"] == loiter_id)
            assert hist_rej["status"] == "FAILED"
            assert hist_rej["outcome_label"] == "Rejected"

            # Transport send failure -> Send failed
            transport.fail_next_send = True
            res_fail = await ac.post("/api/commands/send", json={"command": "CRUISE"})
            assert res_fail.status_code == 200
            fail_body = res_fail.json()
            assert fail_body["transport_sent"] is False
            assert fail_body["outcome_label"] == "Send failed"

            # MISSION_START before aircraft acceptance -> 409 Plan awaiting aircraft acceptance
            res_ms = await ac.post("/api/commands/send", json={"command": "MISSION_START"})
            assert res_ms.status_code == 409
            assert "acceptance" in res_ms.json()["detail"].lower()

            # Switch vehicle telemetry into AUTO mode -> manual commands must be blocked by server (409), safety RTH allowed
            mav.seq += 1
            hb_auto = mav.heartbeat_encode(2, 3, 128 | 1, 3, 4)  # ARMED, AUTO
            await pipeline._on_raw_packet_received(hb_auto.pack(mav), ("127.0.0.1", 14555), int(time.time() * 1000) + 10)
            await asyncio.sleep(0.05)

            for manual_cmd in ("ARM", "DISARM", "TAKEOFF", "CRUISE", "LOITER", "DESCEND"):
                res_blk = await ac.post("/api/commands/send", json={"command": manual_cmd})
                assert res_blk.status_code == 409
                assert "autonomous mission" in res_blk.json()["detail"].lower()

            res_rth = await ac.post("/api/commands/send", json={"command": "RTH"})
            assert res_rth.status_code == 200
            assert res_rth.json()["outcome_label"] == "Sent"

            # Source switch to REAL_ARIES must isolate prior simulator command history & readiness
            res_switch = await ac.post(
                "/api/config/network",
                json={"vehicle_source": "REAL_ARIES", "operation_mode": "HARDWARE"},
            )
            assert res_switch.status_code == 200
            hist_after_switch = (await ac.get("/api/commands/history")).json()
            assert hist_after_switch == []

            # While disconnected in REAL_ARIES, MISSION_START / ARM blocked
            assert (await ac.post("/api/commands/send", json={"command": "ARM"})).status_code == 409

            # Confirm Hardware ACK without matching telemetry state transition stays Accepted (not Effect observed),
            # and unacknowledged command >5s transitions to TIMEOUT -> "No reply"
            aries_mav = mavlink2.MAVLink(None, srcSystem=1, srcComponent=1)
            hb_hw = aries_mav.heartbeat_encode(2, 12, 128 | 1, 4, 4)  # GUIDED, ARMED
            await pipeline._on_raw_packet_received(hb_hw.pack(aries_mav), ("192.168.50.10", 14550), int(time.time() * 1000))
            await asyncio.sleep(0.05)

            res_rth_hw = await ac.post("/api/commands/send", json={"command": "RTH"})
            assert res_rth_hw.status_code == 200
            rth_hw_id = res_rth_hw.json()["id"]
            await pipeline._handle_command_ack(
                command_id=mavlink2.MAV_CMD_NAV_RETURN_TO_LAUNCH,
                result=mavlink2.MAV_RESULT_ACCEPTED,
                recv_ms=int(time.time() * 1000),
            )
            # Send follow-up GUIDED heartbeat (NOT RTL) -> must stay Accepted, NOT Effect observed
            aries_mav.seq += 1
            await pipeline._on_raw_packet_received(hb_hw.pack(aries_mav), ("192.168.50.10", 14550), int(time.time() * 1000) + 10)
            await asyncio.sleep(0.05)
            rth_hist = next(c for c in (await ac.get("/api/commands/history")).json() if c["id"] == rth_hw_id)
            assert rth_hist["status"] == "ACKNOWLEDGED"
            assert rth_hist["outcome_label"] == "Accepted"
            assert rth_hist["effect_observed"] is False

            # Simulate missing reply (>5000ms without ACK -> No reply)
            res_no_reply = await ac.post("/api/commands/send", json={"command": "CRUISE"})
            assert res_no_reply.status_code == 200
            no_reply_id = res_no_reply.json()["id"]
            from app.database.session import AsyncSessionLocal
            from app.database.models import CommandLog, current_time_ms
            async with AsyncSessionLocal() as session:
                row = await session.get(CommandLog, no_reply_id)
                row.status = "TIMEOUT"
                row.details = "No COMMAND_ACK received within 5000ms timeout"
                await session.commit()
            nr_hist = next(c for c in (await ac.get("/api/commands/history")).json() if c["id"] == no_reply_id)
            assert nr_hist["outcome_label"] == "No reply"
    finally:
        await pipeline.stop()
        set_pipeline(None)

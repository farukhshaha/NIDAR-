"""Simulator management and test scenario injection routes."""
import asyncio
import math
from typing import Dict, Any, Optional
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field
from pymavlink.dialects.v20 import common as mavlink2
from app.api.telemetry import get_pipeline
from app.telemetry.pipeline import calculate_distance_and_bearing
from app.config import get_settings
from app.services.simulator_service import get_simulator_service

router = APIRouter(prefix="/api/simulator", tags=["simulator"])


class StartSimulatorRequest(BaseModel):
    rate_hz: float = Field(default=10.0, gt=0, le=50)


class InjectFaultRequest(BaseModel):
    mode: str  # gap | duplicate | corrupt | loss_rate | disconnect | reconnect
    param: Optional[Any] = None


@router.post("/start")
async def start_simulator(req: Optional[StartSimulatorRequest] = None) -> Dict[str, Any]:
    """Start local telemetry simulator streaming to GCS UDP listener."""
    settings = get_settings()
    if settings.operation_mode == "HARDWARE" or settings.vehicle_source != "LOCAL_SIMULATOR":
        raise HTTPException(
            status_code=409,
            detail="Managed local simulator controls are available only when vehicle_source is LOCAL_SIMULATOR.",
        )
    svc = get_simulator_service()
    rate = req.rate_hz if req else 10.0
    await svc.start(
        target_host="127.0.0.1",
        target_port=settings.telemetry_port,
        rate_hz=rate,
    )
    return {"status": "started", "target": f"127.0.0.1:{settings.telemetry_port}", "rate_hz": rate}


class RehearsalWaypoint(BaseModel):
    lat: float = Field(ge=-85, le=85)
    lon: float = Field(ge=-180, le=180)
    alt_m: float = Field(ge=2, le=120)
    command: str = "WAYPOINT"
    action: str = "CRUISE"


class RehearsalRequest(BaseModel):
    waypoints: list[RehearsalWaypoint] = Field(min_length=1, max_length=50)
    wind_north_mps: float = Field(default=0, ge=-10, le=10)
    wind_east_mps: float = Field(default=0, ge=-10, le=10)


class RemoteRehearsalStartRequest(BaseModel):
    wind_north_mps: float = Field(default=0, ge=-10, le=10)
    wind_east_mps: float = Field(default=0, ge=-10, le=10)


_rehearsal_lock = asyncio.Lock()


def _validate_rehearsal_plan(
    waypoints: list[RehearsalWaypoint],
    home_lat: float,
    home_lon: float,
    wind_north_mps: float,
    wind_east_mps: float,
) -> tuple[float, list[float]]:
    wind = math.hypot(wind_north_mps, wind_east_mps)
    if wind > 6:
        raise HTTPException(422, "Simulated wind exceeds this rehearsal model's 6 m/s limit.")
    if any(w.command.upper() != "WAYPOINT" or w.action.upper() not in ("WAYPOINT", "CRUISE") for w in waypoints):
        raise HTTPException(422, "Rehearsal supports ordinary waypoints and adds its own takeoff and return.")
    distances = [
        calculate_distance_and_bearing(home_lat, home_lon, w.lat, w.lon)[0]
        for w in waypoints
    ]
    if max(distances) > 500:
        raise HTTPException(422, "Keep rehearsal checkpoints within 500 m of simulated home.")
    return wind, distances


@router.post("/rehearsal")
async def start_rehearsal(req: RehearsalRequest) -> Dict[str, Any]:
    """Preflight a map plan and dispatch it only to the managed loopback simulator."""
    if _rehearsal_lock.locked():
        raise HTTPException(409, "A rehearsal is already being prepared.")
    async with _rehearsal_lock:
        settings = get_settings()
        pipeline = get_pipeline()
        svc = get_simulator_service()
        if settings.vehicle_source != "LOCAL_SIMULATOR" or settings.operation_mode != "SIMULATOR" or pipeline is None:
            raise HTTPException(409, "Select Local Simulator mode and start the telemetry backend first.")
        if svc.is_active:
            raise HTTPException(409, "Stop the current simulator run in Diagnostics before rehearsing a route.")

        wind = math.hypot(req.wind_north_mps, req.wind_east_mps)
        if wind > 6:
            raise HTTPException(422, "Simulated wind exceeds this rehearsal model's 6 m/s limit.")
        if any(w.command.upper() != "WAYPOINT" or w.action.upper() not in ("WAYPOINT", "CRUISE") for w in req.waypoints):
            raise HTTPException(422, "Rehearsal supports ordinary waypoints and adds its own takeoff and return.")
        try:
            async with asyncio.timeout(30):
                await svc.start(target_port=settings.telemetry_port, rehearsal_wind=(req.wind_north_mps, req.wind_east_mps))
                sim = svc.simulator
                assert sim is not None
                home_lat, home_lon = sim.flight.home_lat, sim.flight.home_lon
                _, distances = _validate_rehearsal_plan(
                    req.waypoints, home_lat, home_lon, req.wind_north_mps, req.wind_east_mps
                )
                if sim.flight.armed or sim.flight.battery_pct < 35:
                    raise HTTPException(409, "Simulated aircraft failed ground or battery checks.")
                target = ("127.0.0.1", sim.listen_port)
                result = await pipeline.upload_mission_mavlink(
                    [wp.model_dump() for wp in req.waypoints], target, persist_upload_status=False
                )
                if result["status"] != "ACKNOWLEDGED":
                    raise HTTPException(409, result.get("message", "Simulator did not accept the route."))
                if get_settings().operation_mode != "SIMULATOR" or not svc.is_active:
                    raise HTTPException(409, "Simulator mode changed during preflight.")
                result = await pipeline.send_mavlink_command(
                    "MISSION_START", mavlink2.MAV_CMD_MISSION_START, target_addr=target
                )
                if result["status"] != "SENT":
                    raise HTTPException(409, "Could not send the simulator start command.")
        except TimeoutError as exc:
            await svc.stop()
            raise HTTPException(504, "Simulator preflight exceeded 30 seconds.") from exc
        except (Exception, asyncio.CancelledError):
            await svc.stop()
            raise
        return {
            "status": "START_SENT",
            "source": "SIMULATOR",
            "checks": {"ground": "PASS", "battery": "PASS", "route": "ACCEPTED", "wind_mps": round(wind, 2)},
            "home": {"lat": home_lat, "lon": home_lon},
            "furthest_checkpoint_from_home_m": round(max(distances), 1),
        }


def _require_live_remote_simulator(pipeline) -> tuple[float, float]:
    settings = get_settings()
    svc = get_simulator_service()
    if settings.vehicle_source != "REMOTE_SIMULATOR" or settings.operation_mode != "SIMULATOR" or pipeline is None:
        raise HTTPException(409, "Select Remote Simulator mode first.")
    if svc.is_active:
        raise HTTPException(409, "Managed local simulator must remain stopped in Remote Simulator mode.")
    state = pipeline.latest_state
    if state.identity_mismatch:
        raise HTTPException(409, state.mismatch_reason or "Remote simulator endpoint or MAVLink ID mismatch.")
    if state.data_source != "REMOTE_SIMULATOR" or state.last_heartbeat_at is None:
        raise HTTPException(409, "No active Remote Simulator heartbeat detected on the configured endpoint.")
    if state.data_health.status in ("DISCONNECTED", "STALE"):
        raise HTTPException(409, f"Remote Simulator link is {state.data_health.status}; cannot run preflight.")
    home_lat = state.home.latitude if state.home.is_set and state.home.latitude is not None else state.gps.latitude
    home_lon = state.home.longitude if state.home.is_set and state.home.longitude is not None else state.gps.longitude
    if home_lat is None or home_lon is None:
        raise HTTPException(409, "Waiting for Remote Simulator home/GPS position before route validation.")
    return float(home_lat), float(home_lon)


@router.post("/remote-rehearsal/upload")
async def upload_remote_rehearsal_route(req: RehearsalRequest) -> Dict[str, Any]:
    """Send a rehearsal route via binary MAVLink to the configured Remote Simulator without starting flight."""
    if _rehearsal_lock.locked():
        raise HTTPException(409, "A rehearsal transfer is already in progress.")
    async with _rehearsal_lock:
        settings = get_settings()
        pipeline = get_pipeline()
        home_lat, home_lon = _require_live_remote_simulator(pipeline)
        wind, distances = _validate_rehearsal_plan(
            req.waypoints, home_lat, home_lon, req.wind_north_mps, req.wind_east_mps
        )
        target = (settings.drone_ip, settings.drone_port)
        result = await pipeline.upload_mission_mavlink(
            [wp.model_dump() for wp in req.waypoints],
            target_addr=target,
            persist_upload_status=True,
            timeout_sec=10.0,
        )
        if result["status"] != "ACKNOWLEDGED":
            raise HTTPException(409, result.get("message", "Remote Simulator did not acknowledge the route."))
        return {
            "status": "ACKNOWLEDGED",
            "source": "REMOTE_SIMULATOR",
            "waypoint_count": len(req.waypoints),
            "target": f"{target[0]}:{target[1]}",
            "home": {"lat": home_lat, "lon": home_lon},
            "wind_mps": round(wind, 2),
            "furthest_checkpoint_from_home_m": round(max(distances), 1),
            "session_epoch": result.get("session_epoch"),
            "message": result.get("message", "Remote Simulator accepted route."),
        }


@router.post("/remote-rehearsal/start")
async def start_remote_rehearsal(req: RemoteRehearsalStartRequest) -> Dict[str, Any]:
    """Run 30-second bounded preflight (ground, battery, route, wind) and explicitly start Remote Simulator rehearsal."""
    if _rehearsal_lock.locked():
        raise HTTPException(409, "A rehearsal operation is already in progress.")
    async with _rehearsal_lock:
        settings = get_settings()
        pipeline = get_pipeline()
        try:
            async with asyncio.timeout(30):
                home_lat, home_lon = _require_live_remote_simulator(pipeline)
                state = pipeline.latest_state
                if state.flight.armed is not False or (state.position.relative_altitude_m or 0.0) > 1.0:
                    raise HTTPException(409, "Remote Simulator failed ground check (must be disarmed on ground).")
                if state.battery.percentage is None or state.battery.percentage < 35.0:
                    raise HTTPException(409, f"Remote Simulator failed battery check ({state.battery.percentage}% < 35%).")
                if pipeline._mission_upload_state != "UPLOADED" or not pipeline._pending_mission_wps:
                    raise HTTPException(409, "Send and confirm Remote Simulator route acceptance before starting rehearsal.")

                wind = math.hypot(req.wind_north_mps, req.wind_east_mps)
                if wind > 6.0:
                    raise HTTPException(422, "Simulated wind exceeds this rehearsal model's 6 m/s limit.")

                distances = [
                    calculate_distance_and_bearing(home_lat, home_lon, float(w["lat"]), float(w["lon"]))[0]
                    for w in pipeline._pending_mission_wps
                ]
                if max(distances) > 500.0:
                    raise HTTPException(422, "Keep rehearsal checkpoints within 500 m of simulated home.")

                target = (settings.drone_ip, settings.drone_port)
                cmd_res = await pipeline.send_mavlink_command(
                    "MISSION_START",
                    mavlink2.MAV_CMD_MISSION_START,
                    param1=0.0,
                    param2=0.0,
                    target_addr=target,
                    param3=1.0,
                    param5=req.wind_north_mps,
                    param6=req.wind_east_mps,
                    wait_for_ack_timeout=20.0,
                )
                if cmd_res["status"] == "TIMEOUT":
                    raise HTTPException(504, "Remote Simulator did not acknowledge MISSION_START within preflight window.")
                if cmd_res["status"] != "ACKNOWLEDGED":
                    reason = pipeline.latest_state.last_status_text or "Remote Simulator denied rehearsal start."
                    raise HTTPException(409, reason)
        except TimeoutError as exc:
            raise HTTPException(504, "Remote Simulator preflight exceeded 30 seconds.") from exc

        return {
            "status": "STARTED",
            "source": "REMOTE_SIMULATOR",
            "checks": {"ground": "PASS", "battery": "PASS", "route": "ACCEPTED", "wind_mps": round(wind, 2)},
            "home": {"lat": home_lat, "lon": home_lon},
            "furthest_checkpoint_from_home_m": round(max(distances), 1),
        }


@router.post("/stop")
async def stop_simulator() -> Dict[str, Any]:
    """Stop running simulator."""
    svc = get_simulator_service()
    await svc.stop()
    return {"status": "stopped"}


@router.get("/status")
async def simulator_status() -> Dict[str, Any]:
    """Inspect status of managed simulator."""
    svc = get_simulator_service()
    return svc.get_status()


@router.post("/inject")
async def inject_fault(req: InjectFaultRequest) -> Dict[str, Any]:
    """Inject a packet gap, duplicate, corruption, loss rate, or disconnect."""
    settings = get_settings()
    if settings.operation_mode == "HARDWARE" or settings.vehicle_source != "LOCAL_SIMULATOR":
        raise HTTPException(
            status_code=409,
            detail="Simulator fault injection is disabled outside LOCAL_SIMULATOR mode.",
        )
    svc = get_simulator_service()
    res = svc.inject_fault(req.mode, req.param)
    return res

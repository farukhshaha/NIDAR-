"""Operator command dispatch, waypoint management, and event retrieval routes."""
import json
import logging
from typing import List, Dict, Any, Optional
from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import select, desc
from pymavlink.dialects.v20 import common as mavlink2
from app.api.telemetry import get_pipeline
from app.config import get_settings
from app.database.models import CommandLog, TelemetryEvent, Mission, current_time_ms
from app.database.session import AsyncSessionLocal

logger = logging.getLogger("vegapilot.commands")
router = APIRouter(prefix="/api/commands", tags=["commands"])

SAFETY_COMMANDS = {"RTH", "RTL", "ABORT", "LAND"}
ROUTINE_MANUAL_COMMANDS = {
    "ARM",
    "DISARM",
    "TAKEOFF",
    "CRUISE",
    "LOITER",
    "DESCEND",
    "DESCEND_TO_ALT",
    "HOLD",
}
MISSION_COMMANDS = {"MISSION_START"}


class SendCommandRequest(BaseModel):
    command: str  # "ARM", "DISARM", "RTH", "ABORT", "LAND", "MISSION_START"
    param1: Optional[float] = 0.0
    param2: Optional[float] = 0.0


class WaypointItem(BaseModel):
    id: int
    lat: float
    lon: float
    alt_m: float
    command: Optional[str] = "WAYPOINT"
    action: Optional[str] = "NAVIGATE"


class WaypointPlanRequest(BaseModel):
    waypoints: List[WaypointItem]


COMMAND_MAPPING = {
    "ARM": (mavlink2.MAV_CMD_COMPONENT_ARM_DISARM, 1.0),
    "DISARM": (mavlink2.MAV_CMD_COMPONENT_ARM_DISARM, 0.0),
    "RTH": (mavlink2.MAV_CMD_NAV_RETURN_TO_LAUNCH, 0.0),
    "RTL": (mavlink2.MAV_CMD_NAV_RETURN_TO_LAUNCH, 0.0),
    # RED FLAG (Stage 1 audit): LAND and ABORT currently share MAV_CMD_NAV_LAND (CMD 21).
    # Preserve mapping until firmware-team contract specifies distinct ABORT semantics.
    "LAND": (mavlink2.MAV_CMD_NAV_LAND, 0.0),
    "ABORT": (mavlink2.MAV_CMD_NAV_LAND, 0.0),
    "MISSION_START": (mavlink2.MAV_CMD_MISSION_START, 0.0),
    "TAKEOFF": (mavlink2.MAV_CMD_NAV_TAKEOFF, 15.0),
    "CRUISE": (mavlink2.MAV_CMD_DO_CHANGE_SPEED, 15.0),
    "LOITER": (mavlink2.MAV_CMD_NAV_LOITER_UNLIM, 0.0),
    "DESCEND": (mavlink2.MAV_CMD_NAV_CONTINUE_AND_CHANGE_ALT, 10.0),
    "DESCEND_TO_ALT": (mavlink2.MAV_CMD_NAV_CONTINUE_AND_CHANGE_ALT, 10.0),
    "HOLD": (mavlink2.MAV_CMD_NAV_LOITER_TIME, 10.0),
}


@router.post("/send")
async def send_operator_command(req: SendCommandRequest) -> Dict[str, Any]:
    """Dispatches an authentic MAVLink command to the autopilot layer with context/phase gating."""
    pipeline = get_pipeline()
    if not pipeline:
        raise HTTPException(status_code=503, detail="Telemetry pipeline is not running")

    cmd_upper = req.command.strip().upper()
    if cmd_upper not in COMMAND_MAPPING:
        raise HTTPException(
            status_code=400,
            detail=f"Unsupported command: {req.command}. Supported: {list(COMMAND_MAPPING.keys())}",
        )

    st = pipeline.latest_state
    if pipeline.get_replay_status().get("is_replaying") or st.data_source == "REPLAY":
        raise HTTPException(
            status_code=409,
            detail="Unavailable during historical telemetry replay.",
        )
    if st.identity_mismatch:
        raise HTTPException(
            status_code=409,
            detail=st.mismatch_reason or "Vehicle identity mismatch — verify expected system/component IDs.",
        )

    is_auto_mission = st.flight.mode == "AUTO" or bool(st.mission_progress.is_active)
    if is_auto_mission and (cmd_upper in ROUTINE_MANUAL_COMMANDS or cmd_upper in MISSION_COMMANDS):
        raise HTTPException(
            status_code=409,
            detail="Unavailable during autonomous mission.",
        )

    if cmd_upper not in SAFETY_COMMANDS:
        if st.last_heartbeat_at is None:
            raise HTTPException(
                status_code=409,
                detail="Waiting for vehicle heartbeat.",
            )
        if st.data_health.status == "DISCONNECTED":
            raise HTTPException(
                status_code=409,
                detail="Vehicle link is disconnected.",
            )

    if cmd_upper in MISSION_COMMANDS:
        if pipeline._mission_upload_state != "UPLOADED" or not pipeline._pending_mission_wps:
            raise HTTPException(
                status_code=409,
                detail="Plan awaiting aircraft acceptance.",
            )

    mav_cmd_id, default_p1 = COMMAND_MAPPING[cmd_upper]
    p1 = req.param1 if req.param1 not in (None, 0.0) else default_p1
    p2 = req.param2 or 0.0

    result = await pipeline.send_mavlink_command(
        command_name=cmd_upper,
        command_id=mav_cmd_id,
        param1=p1,
        param2=p2,
    )
    if cmd_upper in ("ABORT", "LAND"):
        result["shared_mapping_warning"] = (
            "ABORT and LAND currently both dispatch MAV_CMD_NAV_LAND (CMD 21); "
            "awaiting firmware-team contract confirmation."
        )
    return result


@router.get("/history")
async def get_command_history(
    limit: int = Query(50, ge=1, le=200),
) -> List[Dict[str, Any]]:
    """Returns operator commands scoped to the active mission and source/link session."""
    pipeline = get_pipeline()
    mission_id = pipeline.mission_id if pipeline else None
    session_started_ms = getattr(pipeline, "_session_started_ms", 0) if pipeline else 0
    settings = get_settings()

    async with AsyncSessionLocal() as session:
        query = select(CommandLog).order_by(desc(CommandLog.timestamp)).limit(limit)
        if mission_id:
            query = query.where(CommandLog.mission_id == mission_id)
        if session_started_ms:
            query = query.where(CommandLog.timestamp >= session_started_ms)

        rows = (await session.execute(query)).scalars().all()
        items: List[Dict[str, Any]] = []
        for r in rows:
            rt = pipeline.get_command_runtime(r.id) if (pipeline and hasattr(pipeline, "get_command_runtime")) else None
            transport_sent = rt.get("transport_sent") if rt else (False if (r.details and "Transport did not send" in r.details) else True)
            ack_received = rt.get("ack_received") if rt else (r.status in ("ACKNOWLEDGED", "FAILED") and transport_sent)
            ack_result = rt.get("ack_result") if rt else (0 if r.status == "ACKNOWLEDGED" else None)
            effect_observed = bool(rt.get("effect_observed")) if rt else False
            effect_summary = rt.get("effect_summary") if rt else None
            if pipeline and hasattr(pipeline, "_classify_command_outcome"):
                outcome_label = pipeline._classify_command_outcome(
                    status=r.status,
                    transport_sent=transport_sent,
                    ack_received=ack_received,
                    ack_result=ack_result,
                    effect_observed=effect_observed,
                    details=r.details,
                )
            else:
                outcome_label = r.status
            items.append({
                "id": r.id,
                "mission_id": r.mission_id,
                "command_name": r.command_name,
                "command_id": r.command_id,
                "status": r.status,
                "outcome_label": outcome_label,
                "transport_sent": transport_sent,
                "ack_received": ack_received,
                "ack_result": ack_result,
                "effect_observed": effect_observed,
                "effect_summary": effect_summary,
                "vehicle_source": (rt or {}).get("vehicle_source", settings.vehicle_source),
                "session_epoch": (rt or {}).get("session_epoch"),
                "target": (rt or {}).get("target"),
                "timestamp": r.timestamp,
                "acknowledged_at": r.acknowledged_at,
                "details": r.details,
            })
        return items


@router.get("/events")
async def get_system_events(
    limit: int = Query(50, ge=1, le=200),
) -> List[Dict[str, Any]]:
    """Returns actual recorded system, flight mode, failsafe, and connection events."""
    pipeline = get_pipeline()
    mission_id = pipeline.mission_id if pipeline else None

    async with AsyncSessionLocal() as session:
        query = select(TelemetryEvent).order_by(desc(TelemetryEvent.timestamp)).limit(limit)
        if mission_id:
            query = query.where(TelemetryEvent.mission_id == mission_id)

        rows = (await session.execute(query)).scalars().all()
        return [
            {
                "id": r.id,
                "mission_id": r.mission_id,
                "event_type": r.event_type,
                "timestamp": r.timestamp,
                "payload": json.loads(r.payload) if r.payload else {},
                "created_at": r.created_at,
            }
            for r in rows
        ]


@router.get("/waypoints")
async def get_mission_waypoints() -> Dict[str, Any]:
    """Retrieves current mission waypoints."""
    pipeline = get_pipeline()
    mission_id = pipeline.mission_id if pipeline else "DEFAULT-MISSION"

    async with AsyncSessionLocal() as session:
        res = await session.execute(select(Mission).where(Mission.mission_id == mission_id))
        m = res.scalar_one_or_none()
        if not m or not m.waypoints_json:
            return {"mission_id": mission_id, "waypoints": []}

        try:
            wps = json.loads(m.waypoints_json)
        except Exception:
            wps = []
        return {"mission_id": mission_id, "waypoints": wps}


@router.post("/waypoints")
async def update_mission_waypoints(req: WaypointPlanRequest) -> Dict[str, Any]:
    """Stores waypoints for the active mission and broadcasts to the cockpit."""
    pipeline = get_pipeline()
    mission_id = pipeline.mission_id if pipeline else "DEFAULT-MISSION"

    waypoints_dicts = [w.model_dump() for w in req.waypoints]
    waypoints_json = json.dumps(waypoints_dicts)

    async with AsyncSessionLocal() as session:
        res = await session.execute(select(Mission).where(Mission.mission_id == mission_id))
        m = res.scalar_one_or_none()
        if m:
            m.waypoints_json = waypoints_json
        else:
            m = Mission(
                mission_id=mission_id,
                drone_id="VEGAPilot-01",
                name=f"Mission {mission_id}",
                status="ACTIVE",
                waypoints_json=waypoints_json,
            )
            session.add(m)
        await session.commit()

    if pipeline:
        await pipeline.ws_manager.broadcast({
            "type": "WAYPOINTS_UPDATED",
            "mission_id": mission_id,
            "waypoints": waypoints_dicts,
        })
        await pipeline.record_event(
            event_type="MISSION_UPLOADED",
            payload={"waypoint_count": len(req.waypoints)},
        )

    return {"mission_id": mission_id, "waypoint_count": len(req.waypoints), "status": "SAVED"}

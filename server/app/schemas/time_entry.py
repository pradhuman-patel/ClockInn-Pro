from pydantic import AwareDatetime, BaseModel, Field, field_validator
from typing import Optional, Literal
from datetime import datetime
from uuid import UUID
from app.models.time_entry import TimeEntrySource, TimeEntryStatus


class TimeEntryBase(BaseModel):
    clock_in_at: datetime
    clock_out_at: Optional[datetime] = None
    break_minutes: int = 0
    note: Optional[str] = Field(None, max_length=500)


class PunchContext(BaseModel):
    request_id: Optional[UUID] = None
    action: Optional[Literal["in", "out"]] = None
    latitude: Optional[str] = Field(None, max_length=20)
    longitude: Optional[str] = Field(None, max_length=20)
    accuracy: Optional[float] = Field(None, ge=0, allow_inf_nan=False)
    captured_at: Optional[AwareDatetime] = None

    @field_validator("latitude", "longitude")
    @classmethod
    def validate_coordinate(cls, value, info):
        limit = 90 if info.field_name == "latitude" else 180
        if value is not None and not -limit <= float(value) <= limit:
            raise ValueError("Invalid GPS coordinate")
        return value


class TimeEntryCreate(PunchContext):
    employee_email: Optional[str] = None
    employee_id: Optional[UUID] = None
    pin: str = Field(..., min_length=4, max_length=4, pattern="^[0-9]{4}$")
    source: TimeEntrySource = TimeEntrySource.KIOSK
    cash_start_cents: Optional[int] = Field(None, ge=0, description="Starting cash in cents (required on clock-in if cash drawer enabled)")
    cash_end_cents: Optional[int] = Field(None, ge=0, description="Cash in drawer after drop (clock-out)")
    current_cash_cents: Optional[int] = Field(None, ge=0, description="Current cash in drawer before drop (clock-out)")
    collected_cash_cents: Optional[int] = Field(None, ge=0, description="Legacy; unused by current clock-out UI")
    drop_amount_cents: Optional[int] = Field(None, ge=0, description="Cash dropped from drawer during shift (for punch-out)")
    beverages_cash_cents: Optional[int] = Field(None, ge=0, description="Marketplace sales total in cents (for punch-out)")


class TimeEntryPunchMe(PunchContext):
    pin: str = Field(..., min_length=4, max_length=4, pattern="^[0-9]{4}$")
    cash_start_cents: Optional[int] = Field(None, ge=0, description="Starting cash in cents (required on clock-in if cash drawer enabled)")
    cash_end_cents: Optional[int] = Field(None, ge=0, description="Cash in drawer after drop (clock-out)")
    current_cash_cents: Optional[int] = Field(None, ge=0, description="Current cash in drawer before drop (clock-out)")
    collected_cash_cents: Optional[int] = Field(None, ge=0, description="Legacy; unused by current clock-out UI")
    drop_amount_cents: Optional[int] = Field(None, ge=0, description="Cash dropped from drawer during shift (for punch-out)")
    beverages_cash_cents: Optional[int] = Field(None, ge=0, description="Marketplace sales total in cents (for punch-out)")


class TimeEntryPunchByPin(PunchContext):
    company_slug: Optional[str] = Field(None, min_length=1, max_length=50)
    pin: str = Field(..., min_length=4, max_length=4, pattern="^[0-9]{4}$")


class TimeEntryPunchMeSimple(PunchContext):
    """Punch in/out for authenticated user without PIN (one-tap)."""
    cash_start_cents: Optional[int] = Field(None, ge=0)
    cash_end_cents: Optional[int] = Field(None, ge=0)
    current_cash_cents: Optional[int] = Field(None, ge=0)
    collected_cash_cents: Optional[int] = Field(None, ge=0)
    drop_amount_cents: Optional[int] = Field(None, ge=0)
    beverages_cash_cents: Optional[int] = Field(None, ge=0)


class TimeEntryManualCreate(BaseModel):
    employee_id: UUID
    clock_in_at: datetime
    clock_out_at: Optional[datetime] = None
    break_minutes: int = Field(0, ge=0)
    note: Optional[str] = Field(None, max_length=500)


class TimeEntryEdit(BaseModel):
    clock_in_at: Optional[datetime] = None
    clock_out_at: Optional[datetime] = None
    break_minutes: Optional[int] = None
    edit_reason: str = Field(..., min_length=1, max_length=500)


class TimeEntryResponse(BaseModel):
    clock_in_accuracy: Optional[float] = None
    clock_out_accuracy: Optional[float] = None
    clock_in_captured_at: Optional[datetime] = None
    clock_out_captured_at: Optional[datetime] = None
    id: UUID
    employee_id: UUID
    employee_name: str
    clock_in_at: datetime
    clock_out_at: Optional[datetime] = None
    break_minutes: int
    source: TimeEntrySource
    status: TimeEntryStatus
    note: Optional[str] = None
    created_at: datetime
    updated_at: datetime
    # Rounded hours and minutes (calculated based on company rounding policy)
    rounded_hours: Optional[float] = None
    rounded_minutes: Optional[int] = None
    # Timezone-converted times for display
    clock_in_at_local: Optional[str] = None
    clock_out_at_local: Optional[str] = None
    company_timezone: Optional[str] = None
    # IP address and user agent metadata
    ip_address: Optional[str] = None
    user_agent: Optional[str] = None
    clock_out_ip_address: Optional[str] = None
    clock_out_user_agent: Optional[str] = None
    # Location metadata
    clock_in_latitude: Optional[str] = None
    clock_in_longitude: Optional[str] = None
    clock_out_latitude: Optional[str] = None
    clock_out_longitude: Optional[str] = None
    # Edited by info
    edited_by_name: Optional[str] = None

    class Config:
        from_attributes = True


class TimeEntryListResponse(BaseModel):
    entries: list[TimeEntryResponse]
    total: int

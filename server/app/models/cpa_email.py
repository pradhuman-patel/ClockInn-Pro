from sqlalchemy import Column, ForeignKey, String, Text
from sqlalchemy.dialects.postgresql import UUID

from app.core.database import Base


class CpaEmailSettings(Base):
    __tablename__ = "cpa_email_settings"

    company_id = Column(UUID(as_uuid=True), ForeignKey("companies.id", ondelete="CASCADE"), primary_key=True)
    user_id = Column(UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    sender = Column(String(320))
    encrypted_token = Column(Text)
    recipient = Column(String(320))
    recipient_name = Column(String(120))
    template = Column(Text)

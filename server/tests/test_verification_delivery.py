from types import SimpleNamespace
from unittest import IsolatedAsyncioTestCase
from unittest.mock import AsyncMock, MagicMock, patch
from sqlalchemy.ext.asyncio import AsyncSession
from fastapi import HTTPException
from app.services import auth_service, verification_service as verification
from app.api.v1.endpoints.auth import send_verification_pin_endpoint


class VerificationDeliveryTests(IsolatedAsyncioTestCase):
    async def test_failed_registration_email_does_not_log_success(self):
        db = MagicMock(spec=AsyncSession)
        db.execute.return_value = MagicMock()
        db.execute.return_value.scalar_one_or_none.return_value = None
        request = SimpleNamespace(admin_email="admin@example.org", admin_name="Admin",
                                  company_name="Test", admin_password="Example123!xyz")
        with patch.object(auth_service, "generate_unique_slug", return_value="test"), \
             patch.object(verification, "send_verification_pin", return_value=(False, "Send failed")), \
             self.assertLogs(auth_service.logger, "INFO") as logs:
            await auth_service.register_company(db, request)
        self.assertNotIn("Verification PIN sent", str(logs.output))
        self.assertIn("Send failed", str(logs.output))

    async def test_resend_failure_clears_cooldown_and_allows_retry(self):
        db = MagicMock(spec=AsyncSession)
        user = SimpleNamespace(id=1, email="test@example.org", verification_attempts=0,
                               last_verification_sent_at=None, verification_pin_hash=None)
        db.execute.return_value = MagicMock()
        db.execute.return_value.scalar_one.return_value = user
        with patch.object(verification, "check_verification_required_for_user", return_value=True), \
             patch.object(verification.email_service, "send_verification_email",
                          new=AsyncMock(side_effect=[False, RuntimeError(), True])):
            for _ in range(2):
                with self.assertRaises(HTTPException) as error:
                    await send_verification_pin_endpoint(current_user=user, db=db)
                self.assertIn("could not be sent", error.exception.detail)
                self.assertIsNone(user.last_verification_sent_at)
                self.assertIsNone(user.verification_pin_hash)
            result = await send_verification_pin_endpoint(current_user=user, db=db)
            self.assertIn("code sent", result["message"])
            with self.assertRaises(HTTPException) as error:
                await send_verification_pin_endpoint(current_user=user, db=db)
            self.assertEqual(error.exception.status_code, 429)

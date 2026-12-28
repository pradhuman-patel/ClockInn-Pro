from datetime import datetime, timezone
from types import SimpleNamespace
from unittest import IsolatedAsyncioTestCase
from unittest.mock import patch
from app.services import time_entry_service as time_entries
from app.services.email_service import email_service, _punch_location_html


class PunchEmails(IsolatedAsyncioTestCase):
    async def test_punch_locations(self):
        start = datetime(2026, 1, 1, 9, tzinfo=timezone.utc)
        entry = SimpleNamespace(clock_in_at=start, clock_out_at=None, source="WEB",
                                clock_in_latitude="0", clock_in_longitude="-120.5",
                                clock_out_latitude=None, clock_out_longitude=None)
        company = SimpleNamespace(id=1, name="Test")
        user = SimpleNamespace(name="A & B", role="STAFF", email="staff@example.org")
        async def notify():
            await time_entries._send_punch_email(None, company=company, employee=user, entry=entry)
            args = dispatch.await_args
            self.assertEqual(args.args[0], "admin@example.org")
            return args.args[2], args.kwargs["template_key"]

        with patch("app.services.email_service.render_map", return_value=b"png"), \
             patch("app.services.company_service.get_company_admin_emails", return_value=["admin@example.org"]), \
             patch("app.services.timezone_service.get_company_timezone", return_value="UTC"), \
             patch.object(time_entries, "calculate_rounded_hours", return_value=(8, 480)) as hours, \
             patch.object(email_service, "_refresh_token_if_needed", return_value=True), \
             patch.object(email_service, "service", object()), \
             patch.object(email_service, "_dispatch_gmail", return_value=True) as dispatch:
            body, key = await notify()
            self.assertEqual(key, "clock_in")
            self.assertIn("A &amp; B clocked in", body)
            self.assertIn("query=0.000000%2C-120.500000", body)
            self.assertNotIn("Clock out", body)
            self.assertNotIn("Duration", body)
            hours.assert_not_awaited()
            entry.clock_out_at = start.replace(hour=17)
            body, key = await notify()
            self.assertIn("Location unavailable", body)
            self.assertNotIn("google.com/maps", body)
            entry.clock_out_latitude, entry.clock_out_longitude = "40.1", "-75.2"
            body, key = await notify()
            self.assertEqual(key, "shift_summary")
            self.assertIn("8h 00m", body)
            self.assertNotIn("query=0.000000%2C-120.500000", body)
            self.assertIn("query=40.100000%2C-75.200000", body)
            self.assertIn("cid:punch-map@clockinn", body)
            self.assertEqual(dispatch.await_args.kwargs["map_png"], b"png")
            self.assertEqual(dispatch.await_count, 3)

    def test_bad_coordinates(self):
        for value in [(None, "1"), ("nan", "0"), ("91", "1"), ("0", "181"), ('"><script>', "1")]:
            self.assertNotIn("href", _punch_location_html(value))

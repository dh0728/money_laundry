"""Alert 유형 재판정 entry point, invoked by Spring after a reviewer removes or moves transactions.

--request FILE (Alerts and transactions to send) --result FILE (written on success).
Exit 0 judged, 65 invalid request, 77 failed (the inference server, S3 or the database).
"""
from alert_types.alert_type_rejudge import main

if __name__ == "__main__":
    raise SystemExit(main())

---
"@helium/automation-hooks": patch
---

Pass the cron job's recorded next schedule task when useAutomateHotspotClaims requeues an entity claim cron, so the requeue goes through cron requeue_cron_task_v1.

-- T-05: how many weeks of trends S-49 shows (FR3-LOAD-2), a server setting tuned without a
-- release like the other task windows (R3-PAY-1). The app reads it from `tasks.limits` and
-- falls back to 12. Trends are worked out on the device from synced rows (FR3-PAY-2), so
-- nothing else on the server changes.
update public.app_config
set value = value || jsonb_build_object('trend_weeks', 12)
where key = 'tasks.limits' and not (value ? 'trend_weeks');

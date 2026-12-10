-- Afrixa security hardening: trigger/event-trigger functions are not RPC endpoints.
-- Remove direct EXECUTE grants from client roles as defense in depth.
-- Trigger execution continues through the already-installed database triggers.
BEGIN;

REVOKE ALL ON FUNCTION public.calculate_order_commission() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.enforce_creator_program_integrity() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.handle_new_user() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.record_order_creation() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.record_order_status_change() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rls_auto_enable() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.set_profile_verification_from_auth() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sync_comment_counts() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sync_comment_like_counts() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sync_profile_verification_from_auth() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sync_video_engagement_counts() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.update_conversation_on_message() FROM PUBLIC, anon, authenticated;

COMMIT;

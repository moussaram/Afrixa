-- Phase 1: internal trigger/event-trigger functions must not be callable
-- through the public PostgREST RPC surface. PostgreSQL invokes trigger
-- functions through their attached triggers without granting clients EXECUTE.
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

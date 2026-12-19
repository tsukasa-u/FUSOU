BEGIN;

-- Harden RLS on Web-only tables:
-- 1. Fix public.provider_tokens UPDATE missing WITH CHECK and INSERT role ({public} -> authenticated).
-- 2. Disallow anonymous Supabase sessions (is_anonymous = true) on Web-only tables
--    (api_keys, provider_tokens, trusted_devices, verification_codes).
-- 3. Wrap auth.uid() and auth.jwt() in scalar subqueries for per-statement InitPlan evaluation.

-- public.api_keys
ALTER POLICY "Users can view own api_keys"
    ON public.api_keys
    TO authenticated
    USING (
        (SELECT auth.uid()) = user_id
        AND (SELECT COALESCE((auth.jwt() ->> 'is_anonymous')::boolean, false)) IS FALSE
    );

ALTER POLICY "Users can insert own api_keys"
    ON public.api_keys
    TO authenticated
    WITH CHECK (
        (SELECT auth.uid()) = user_id
        AND (SELECT COALESCE((auth.jwt() ->> 'is_anonymous')::boolean, false)) IS FALSE
    );

ALTER POLICY "Users can update own api_keys"
    ON public.api_keys
    TO authenticated
    USING (
        (SELECT auth.uid()) = user_id
        AND (SELECT COALESCE((auth.jwt() ->> 'is_anonymous')::boolean, false)) IS FALSE
    )
    WITH CHECK (
        (SELECT auth.uid()) = user_id
        AND (SELECT COALESCE((auth.jwt() ->> 'is_anonymous')::boolean, false)) IS FALSE
    );

ALTER POLICY "Users can delete own api_keys"
    ON public.api_keys
    TO authenticated
    USING (
        (SELECT auth.uid()) = user_id
        AND (SELECT COALESCE((auth.jwt() ->> 'is_anonymous')::boolean, false)) IS FALSE
    );

-- public.provider_tokens
ALTER POLICY "Enable users to view their own data only"
    ON public.provider_tokens
    TO authenticated
    USING (
        (SELECT auth.uid()) = user_id
        AND (SELECT COALESCE((auth.jwt() ->> 'is_anonymous')::boolean, false)) IS FALSE
    );

ALTER POLICY "Enable insert for users based on user_id"
    ON public.provider_tokens
    TO authenticated
    WITH CHECK (
        (SELECT auth.uid()) = user_id
        AND (SELECT COALESCE((auth.jwt() ->> 'is_anonymous')::boolean, false)) IS FALSE
    );

ALTER POLICY "Enable users to update their own data only"
    ON public.provider_tokens
    TO authenticated
    USING (
        (SELECT auth.uid()) = user_id
        AND (SELECT COALESCE((auth.jwt() ->> 'is_anonymous')::boolean, false)) IS FALSE
    )
    WITH CHECK (
        (SELECT auth.uid()) = user_id
        AND (SELECT COALESCE((auth.jwt() ->> 'is_anonymous')::boolean, false)) IS FALSE
    );

-- public.trusted_devices
ALTER POLICY "Users can view own trusted_devices"
    ON public.trusted_devices
    TO authenticated
    USING (
        (SELECT auth.uid()) = user_id
        AND (SELECT COALESCE((auth.jwt() ->> 'is_anonymous')::boolean, false)) IS FALSE
    );

ALTER POLICY "Users can insert own trusted_devices"
    ON public.trusted_devices
    TO authenticated
    WITH CHECK (
        (SELECT auth.uid()) = user_id
        AND (SELECT COALESCE((auth.jwt() ->> 'is_anonymous')::boolean, false)) IS FALSE
    );

ALTER POLICY "Users can delete own trusted_devices"
    ON public.trusted_devices
    TO authenticated
    USING (
        (SELECT auth.uid()) = user_id
        AND (SELECT COALESCE((auth.jwt() ->> 'is_anonymous')::boolean, false)) IS FALSE
    );

-- public.verification_codes
ALTER POLICY "Users can view own verification_codes"
    ON public.verification_codes
    TO authenticated
    USING (
        (SELECT auth.uid()) = user_id
        AND (SELECT COALESCE((auth.jwt() ->> 'is_anonymous')::boolean, false)) IS FALSE
    );

COMMIT;

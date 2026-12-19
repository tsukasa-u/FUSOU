BEGIN;

-- 1. Replace unused member_id_mapping.updated_at with last_login_at.
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
          FROM information_schema.columns
         WHERE table_schema = 'public'
           AND table_name = 'member_id_mapping'
           AND column_name = 'updated_at'
    ) AND NOT EXISTS (
        SELECT 1
          FROM information_schema.columns
         WHERE table_schema = 'public'
           AND table_name = 'member_id_mapping'
           AND column_name = 'last_login_at'
    ) THEN
        ALTER TABLE public.member_id_mapping
            RENAME COLUMN updated_at TO last_login_at;
    END IF;
END;
$$;

ALTER TABLE public.member_id_mapping
    ALTER COLUMN last_login_at SET DEFAULT now(),
    ALTER COLUMN last_login_at SET NOT NULL;

COMMENT ON COLUMN public.member_id_mapping.last_login_at IS
    'Timestamp of the most recent authenticated game login via FUSOU-APP for this member.';

-- Backfill existing rows from device last_seen_at when available.
UPDATE public.member_id_mapping m
   SET last_login_at = GREATEST(m.last_login_at, d.max_seen)
  FROM (
      SELECT public_id, max(last_seen_at) AS max_seen
        FROM public.user_devices
       WHERE last_seen_at IS NOT NULL
       GROUP BY public_id
  ) d
 WHERE m.public_id = d.public_id
   AND d.max_seen > m.last_login_at;

-- 2. Keep updated_at accurate on user_member_map and web_user_member_map,
--    both of which are ordered by updated_at DESC in REST lookups.
CREATE OR REPLACE TRIGGER trigger_user_member_map_updated_at
    BEFORE UPDATE ON public.user_member_map
    FOR EACH ROW
    EXECUTE FUNCTION public.update_updated_at_column();

CREATE OR REPLACE TRIGGER trigger_web_user_member_map_updated_at
    BEFORE UPDATE ON public.web_user_member_map
    FOR EACH ROW
    EXECUTE FUNCTION public.update_updated_at_column();

-- 3. Update rpc_register_public_id to record last_login_at on registration/re-registration.
CREATE OR REPLACE FUNCTION public.rpc_register_public_id(
    p_api_member_id text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_api_member_id text := NULLIF(trim(p_api_member_id), '');
    v_public_id uuid;
BEGIN
    IF v_api_member_id IS NULL OR v_api_member_id !~ '^[0-9]{1,16}$' THEN
        RAISE EXCEPTION 'api_member_id must be 1-16 digit numeric string';
    END IF;

    UPDATE public.member_id_mapping
       SET last_login_at = now()
     WHERE api_member_id = v_api_member_id
    RETURNING public_id INTO v_public_id;

    IF FOUND THEN
        RETURN v_public_id;
    END IF;

    INSERT INTO public.member_id_mapping (api_member_id, last_login_at)
    VALUES (v_api_member_id, now())
    ON CONFLICT (api_member_id) DO UPDATE
        SET last_login_at = now()
    RETURNING public_id INTO v_public_id;

    IF v_public_id IS NULL THEN
        RAISE EXCEPTION 'public_id registration did not produce a mapping';
    END IF;

    RETURN v_public_id;
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_register_public_id(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_register_public_id(text) TO service_role;

-- 4. Add rpc_touch_member_login for verified dataset_token login pings and token refreshes.
CREATE OR REPLACE FUNCTION public.rpc_touch_member_login(
    p_public_id uuid,
    p_device_id uuid DEFAULT NULL
)
RETURNS timestamptz
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_now timestamptz := now();
BEGIN
    IF p_public_id IS NULL THEN
        RAISE EXCEPTION 'public_id is required';
    END IF;

    UPDATE public.member_id_mapping
       SET last_login_at = v_now
     WHERE public_id = p_public_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'public_id_unknown';
    END IF;

    IF p_device_id IS NOT NULL THEN
        UPDATE public.user_devices
           SET last_seen_at = v_now
         WHERE device_id = p_device_id
           AND public_id = p_public_id
           AND revoked_at IS NULL;
    END IF;

    RETURN v_now;
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_touch_member_login(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_touch_member_login(uuid, uuid) TO service_role;

COMMIT;

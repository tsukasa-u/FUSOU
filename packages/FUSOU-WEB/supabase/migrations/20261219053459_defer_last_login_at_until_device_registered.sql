BEGIN;

-- Keep rpc_register_public_id focused on mapping resolution so failed
-- registrations (e.g. device_revoked / device_limit_reached) do not touch
-- last_login_at. Successful registrations record last_login_at via
-- rpc_touch_member_login after device registration and token issuance.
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

    SELECT public_id
      INTO v_public_id
      FROM public.member_id_mapping
     WHERE api_member_id = v_api_member_id;

    IF FOUND THEN
        RETURN v_public_id;
    END IF;

    -- Intentionally relies on last_login_at NOT NULL DEFAULT now() so newly created
    -- rows start with last_login_at = created_at; existing rows are never updated here
    -- and are only touched via rpc_touch_member_login after device registration succeeds.
    INSERT INTO public.member_id_mapping (api_member_id)
    VALUES (v_api_member_id)
    ON CONFLICT (api_member_id) DO NOTHING
    RETURNING public_id INTO v_public_id;

    IF v_public_id IS NULL THEN
        SELECT public_id
          INTO v_public_id
          FROM public.member_id_mapping
         WHERE api_member_id = v_api_member_id;
    END IF;

    IF v_public_id IS NULL THEN
        RAISE EXCEPTION 'public_id registration did not produce a mapping';
    END IF;

    RETURN v_public_id;
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_register_public_id(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_register_public_id(text) TO service_role;

COMMIT;

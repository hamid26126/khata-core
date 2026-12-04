-- Up Migration

-- PostgreSQL 16 has no built-in uuidv7(). Clients generate ids when they are
-- offline; this function is the server-side default for rows created without one.
-- Layout: 48-bit unix time in milliseconds, version 7, variant 10, 74 random bits.
CREATE FUNCTION uuid_generate_v7() RETURNS uuid
LANGUAGE sql
VOLATILE
AS $$
  SELECT encode(
    set_bit(
      set_bit(
        overlay(
          uuid_send(gen_random_uuid())
          PLACING substring(int8send((extract(epoch FROM clock_timestamp()) * 1000)::bigint) FROM 3)
          FROM 1 FOR 6
        ),
        52, 1
      ),
      53, 1
    ),
    'hex'
  )::uuid
$$;

-- Down Migration

DROP FUNCTION uuid_generate_v7();

CREATE TABLE waka_private.members (
  email text PRIMARY KEY CHECK (email = lower(email)),
  name text NOT NULL,
  role text NOT NULL CHECK (role IN ('team', 'client')),
  account text,
  CHECK ((role = 'team') = (account IS NULL))
);

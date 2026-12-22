-- Website waitlist / contact leads. One row per normalised email.
CREATE TABLE IF NOT EXISTS leads (
  email VARCHAR(320) PRIMARY KEY,
  name VARCHAR(80) NOT NULL,
  vehicle VARCHAR(8) NOT NULL,
  city VARCHAR(80),
  message VARCHAR(1000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

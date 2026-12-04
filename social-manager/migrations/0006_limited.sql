-- Marks the sends Meta refused for going over a rate limit, so the panel can
-- show how close an account is to the limit and when it should clear.
ALTER TABLE events ADD COLUMN limited INTEGER NOT NULL DEFAULT 0;
-- Earlier rows only kept the panel's wording of the error.
UPDATE events SET limited = 1 WHERE ok = 0 AND error LIKE 'Meta''s hourly limit%';

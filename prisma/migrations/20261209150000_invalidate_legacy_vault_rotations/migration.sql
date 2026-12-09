-- Existing rotations never validated the source wrapper revision. Discard
-- their staging rows (including staged records via cascade), not live data.
DELETE FROM "VaultKeyRotation";

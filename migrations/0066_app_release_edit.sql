-- 0051 made app releases fully immutable, which left the release admin with no way to change
-- a note or turn the mandatory flag off after publishing. The published artefact stays
-- immutable: version, URL, digest and authorship can never change. Only the presentation and
-- the mandatory switch may be edited, and a required release must still carry its date.
DROP TRIGGER IF EXISTS trg_app_release_no_update;
CREATE TRIGGER IF NOT EXISTS trg_app_release_update_guard
BEFORE UPDATE ON app_releases
WHEN NEW.id IS NOT OLD.id
 OR NEW.app IS NOT OLD.app
 OR NEW.version_code IS NOT OLD.version_code
 OR NEW.version_name IS NOT OLD.version_name
 OR NEW.apk_url IS NOT OLD.apk_url
 OR NEW.sha256 IS NOT OLD.sha256
 OR NEW.created_by_user_id IS NOT OLD.created_by_user_id
 OR NEW.created_at IS NOT OLD.created_at
 OR (NEW.is_required=1 AND NEW.mandatory_at IS NULL)
BEGIN SELECT RAISE(ABORT,'APP_RELEASE_IMMUTABLE_FIELDS'); END;

-- Opt-in link previews (#514): a public title and description that crawlers may show for /p/<id>.
-- Plain text chosen by the link's author; null for links without a preview (all older links).
ALTER TABLE blobs ADD COLUMN preview_title TEXT;
ALTER TABLE blobs ADD COLUMN preview_description TEXT;

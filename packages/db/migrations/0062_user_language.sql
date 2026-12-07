-- The interface language a person chose, so it follows them to another browser or device (the language cookie is only a cache of it).
ALTER TABLE "users" ADD COLUMN "language" text;

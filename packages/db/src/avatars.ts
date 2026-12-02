import { and, desc, eq, sql } from "drizzle-orm";
import { assertAuthorized, type AuthUser } from "@voiceai/auth";
import { writeAudit } from "./audit";
import { withOrg, type Db } from "./client";
import { avatarRecordings, avatars, voiceProfiles } from "./schema";

export class AvatarError extends Error {}

export const AVATAR_MAX_BYTES = 1_500_000;

export interface NewAvatar {
  name: string;
  source: "video" | "photo";
  image: Buffer;
  mime: string;
  width: number;
  height: number;
  quality: number;
  mouth?: { cx: number; cy: number; w: number; chinY: number; jawL: number; jawR: number } | null;
  voiceProfileId?: string | null;
  /** The person who appears in the footage (or whoever is allowed to speak for them) confirmed they agree to an avatar being made. */
  consentGiven: boolean;
}

/** Saves an avatar. Refuses without the consent confirmation, so no face is turned into an avatar unasked. */
export async function createAvatar(db: Db, actor: AuthUser, input: NewAvatar) {
  assertAuthorized(actor, "voice_profiles.manage");
  const name = input.name.normalize("NFC").replace(/\s+/g, " ").trim().slice(0, 80);
  if (!name) throw new AvatarError("give the avatar a name");
  if (!input.consentGiven) throw new AvatarError("consent of the person in the footage is required");
  if (!input.mime.startsWith("image/")) throw new AvatarError("the avatar frame must be an image");
  if (input.image.length === 0 || input.image.length > AVATAR_MAX_BYTES) throw new AvatarError("the avatar frame is empty or too large");
  return withOrg(db, actor.orgId, async (tx) => {
    const [dup] = await tx.select({ id: avatars.id }).from(avatars).where(and(eq(avatars.orgId, actor.orgId), sql`lower(${avatars.name}) = lower(${name})`)).limit(1);
    if (dup) throw new AvatarError("an avatar with this name already exists");
    if (input.voiceProfileId) {
      const [v] = await tx.select({ id: voiceProfiles.id }).from(voiceProfiles).where(and(eq(voiceProfiles.id, input.voiceProfileId), eq(voiceProfiles.orgId, actor.orgId), eq(voiceProfiles.status, "active"))).limit(1);
      if (!v) throw new AvatarError("that voice is not available");
    }
    const [row] = await tx.insert(avatars).values({
      orgId: actor.orgId, name, source: input.source, image: input.image, mime: input.mime, width: input.width, height: input.height,
      quality: input.quality, mouth: input.mouth ?? null, voiceProfileId: input.voiceProfileId ?? null, consentByUserId: actor.id, createdBy: actor.id,
    }).returning({ id: avatars.id, name: avatars.name });
    await writeAudit(tx, { orgId: actor.orgId, actorUserId: actor.id, action: "avatar.create", entity: "avatars", entityId: row!.id, after: { name, source: input.source, voiceProfileId: input.voiceProfileId ?? null } });
    return row!;
  });
}

/** The org's avatars (no image bytes: the image has its own address). */
export async function listAvatars(db: Db, actor: AuthUser) {
  return withOrg(db, actor.orgId, (tx) =>
    tx.select({
      id: avatars.id, name: avatars.name, source: avatars.source, width: avatars.width, height: avatars.height, quality: avatars.quality,
      mouth: avatars.mouth, voiceProfileId: avatars.voiceProfileId, createdAt: avatars.createdAt,
    }).from(avatars).where(eq(avatars.orgId, actor.orgId)).orderBy(desc(avatars.createdAt)));
}

export async function getAvatarImage(db: Db, actor: AuthUser, avatarId: string) {
  return withOrg(db, actor.orgId, async (tx) => {
    const [row] = await tx.select({ image: avatars.image, mime: avatars.mime }).from(avatars).where(and(eq(avatars.id, avatarId), eq(avatars.orgId, actor.orgId))).limit(1);
    if (!row) throw new AvatarError("avatar not found");
    return row;
  });
}

export async function deleteAvatar(db: Db, actor: AuthUser, avatarId: string) {
  assertAuthorized(actor, "voice_profiles.manage");
  return withOrg(db, actor.orgId, async (tx) => {
    const [row] = await tx.delete(avatars).where(and(eq(avatars.id, avatarId), eq(avatars.orgId, actor.orgId))).returning({ id: avatars.id, name: avatars.name });
    if (!row) throw new AvatarError("avatar not found");
    await writeAudit(tx, { orgId: actor.orgId, actorUserId: actor.id, action: "avatar.delete", entity: "avatars", entityId: row.id, before: { name: row.name } });
    return { id: row.id };
  });
}

export const RECORDING_MAX_BYTES = 20_000_000;

export interface NewRecording { label: string; mime: string; video: Buffer; durationMs: number; script?: string | null }

/** Keeps a webcam recording in the org's Recordings list. */
export async function createRecording(db: Db, actor: AuthUser, input: NewRecording) {
  assertAuthorized(actor, "voice_profiles.manage");
  const label = input.label.normalize("NFC").replace(/\s+/g, " ").trim().slice(0, 80);
  if (!label) throw new AvatarError("give the recording a name");
  if (!input.mime.startsWith("video/")) throw new AvatarError("the recording must be a video");
  if (input.video.length === 0 || input.video.length > RECORDING_MAX_BYTES) throw new AvatarError("the recording is empty or too large (20 MB at most)");
  return withOrg(db, actor.orgId, async (tx) => {
    const [row] = await tx.insert(avatarRecordings).values({
      orgId: actor.orgId, label, mime: input.mime, video: input.video, sizeBytes: input.video.length,
      durationMs: Math.max(0, Math.round(input.durationMs)), script: input.script?.slice(0, 1000) ?? null, createdBy: actor.id,
    }).returning({ id: avatarRecordings.id, label: avatarRecordings.label });
    await writeAudit(tx, { orgId: actor.orgId, actorUserId: actor.id, action: "avatar_recording.create", entity: "avatar_recordings", entityId: row!.id, after: { label, sizeBytes: input.video.length } });
    return row!;
  });
}

export async function listRecordings(db: Db, actor: AuthUser) {
  return withOrg(db, actor.orgId, (tx) =>
    tx.select({
      id: avatarRecordings.id, label: avatarRecordings.label, mime: avatarRecordings.mime, sizeBytes: avatarRecordings.sizeBytes,
      durationMs: avatarRecordings.durationMs, script: avatarRecordings.script, createdAt: avatarRecordings.createdAt,
    }).from(avatarRecordings).where(eq(avatarRecordings.orgId, actor.orgId)).orderBy(desc(avatarRecordings.createdAt)));
}

export async function getRecordingVideo(db: Db, actor: AuthUser, recordingId: string) {
  return withOrg(db, actor.orgId, async (tx) => {
    const [row] = await tx.select({ video: avatarRecordings.video, mime: avatarRecordings.mime }).from(avatarRecordings)
      .where(and(eq(avatarRecordings.id, recordingId), eq(avatarRecordings.orgId, actor.orgId))).limit(1);
    if (!row) throw new AvatarError("recording not found");
    return row;
  });
}

export async function deleteRecording(db: Db, actor: AuthUser, recordingId: string) {
  assertAuthorized(actor, "voice_profiles.manage");
  return withOrg(db, actor.orgId, async (tx) => {
    const [row] = await tx.delete(avatarRecordings).where(and(eq(avatarRecordings.id, recordingId), eq(avatarRecordings.orgId, actor.orgId)))
      .returning({ id: avatarRecordings.id, label: avatarRecordings.label });
    if (!row) throw new AvatarError("recording not found");
    await writeAudit(tx, { orgId: actor.orgId, actorUserId: actor.id, action: "avatar_recording.delete", entity: "avatar_recordings", entityId: row.id, before: { label: row.label } });
    return { id: row.id };
  });
}

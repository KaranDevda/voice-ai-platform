import { customType, index, integer, jsonb, pgTable, real, text, uuid } from "drizzle-orm/pg-core";
import { createdAt, id, orgIsolationPolicy, tstz } from "./_common";
import { organizations, users } from "./org";
import { voiceProfiles } from "./voice";

const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => "bytea" });

/** A saved talking avatar, made from a short video or a photo of a person who agreed to it, optionally paired with a cloned voice. */
export const avatars = pgTable(
  "avatars",
  {
    id: id(),
    orgId: uuid("org_id").notNull().references(() => organizations.id),
    name: text("name").notNull(),
    source: text("source", { enum: ["video", "photo"] }).notNull().default("photo"),
    image: bytea("image").notNull(),
    mime: text("mime").notNull().default("image/jpeg"),
    width: integer("width").notNull(),
    height: integer("height").notNull(),
    /** 0..1 score of the chosen frame (front-facing, sharp, centred, mouth closed). */
    quality: real("quality").notNull().default(0),
    /** Mouth position found in the frame, in pixels: { cx, cy, w, chinY, jawL, jawR }. */
    mouth: jsonb("mouth").$type<{ cx: number; cy: number; w: number; chinY: number; jawL: number; jawR: number } | null>(),
    voiceProfileId: uuid("voice_profile_id").references(() => voiceProfiles.id, { onDelete: "set null" }),
    consentByUserId: uuid("consent_by_user_id").notNull().references(() => users.id),
    consentAt: tstz("consent_at").notNull().defaultNow(),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [index("avatars_org_idx").on(t.orgId), orgIsolationPolicy()],
).enableRLS();

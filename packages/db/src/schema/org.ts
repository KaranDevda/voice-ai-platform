import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { createdAt, devicePlatform, id, orgIsolationPolicy, tstz, userStatus } from "./_common";

export const organizations = pgTable("organizations", {
  id: id(),
  name: text("name").notNull(),
  settingsJson: jsonb("settings_json").$type<Record<string, unknown>>().notNull().default({}),
  /** Transcripts and insights, days. SOP default: 1 year. */
  dataRetentionDays: integer("data_retention_days").notNull().default(365),
  /** Recordings, days. SOP default: 180 (split from data_retention_days because defaults differ). */
  recordingRetentionDays: integer("recording_retention_days").notNull().default(180),
  /** Verification level (KYC). Raised by a platform reviewer; see kyc_submissions. */
  kycTier: text("kyc_tier", { enum: ["unverified", "basic", "business"] }).notNull().default("unverified"),
  createdAt: createdAt(),
});

export const teams = pgTable(
  "teams",
  {
    id: id(),
    orgId: uuid("org_id").notNull().references(() => organizations.id),
    name: text("name").notNull(),
    managerUserId: uuid("manager_user_id").references((): AnyPgColumn => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [unique("teams_org_name_uq").on(t.orgId, t.name), orgIsolationPolicy()],
).enableRLS();

export const users = pgTable(
  "users",
  {
    id: id(),
    orgId: uuid("org_id").notNull().references(() => organizations.id),
    teamId: uuid("team_id").references((): AnyPgColumn => teams.id, { onDelete: "set null" }),
    email: text("email").notNull(),
    /** Names are optional on staff accounts, and the way a voice donor with no login is identified. */
    firstName: text("first_name"),
    lastName: text("last_name"),
    phone: text("phone"),
    passwordHash: text("password_hash").notNull(),
    /** Encrypted at app level (SOP: Data protection). */
    mfaSecretEnc: text("mfa_secret_enc"),
    /** Last accepted TOTP time step; codes at or before it are rejected (replay guard). */
    mfaLastStep: bigint("mfa_last_step", { mode: "number" }),
    /** JSON array of SHA-256 hashes of unused one-time recovery codes. */
    mfaRecoveryCodes: text("mfa_recovery_codes"),
    status: userStatus("status").notNull().default("active"),
    /** Lockout after 5 failed logins (SOP: Authentication). */
    failedLoginCount: integer("failed_login_count").notNull().default(0),
    lockedUntil: tstz("locked_until"),
    lastLoginAt: tstz("last_login_at"),
    /** The interface language this person chose (a code such as "hi"); null = never chose. */
    language: text("language"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("users_email_uq").on(t.email), index("users_org_team_idx").on(t.orgId, t.teamId), orgIsolationPolicy()],
).enableRLS();

/** org_id null = system role seeded by us; set = org-specific custom role. */
export const roles = pgTable(
  "roles",
  {
    id: id(),
    orgId: uuid("org_id").references(() => organizations.id),
    key: text("key").notNull(),
    name: text("name").notNull(),
    permissions: text("permissions").array().notNull().default(sql`'{}'::text[]`),
    createdAt: createdAt(),
  },
  (t) => [unique("roles_org_key_uq").on(t.orgId, t.key).nullsNotDistinct()],
);

export const userRoles = pgTable(
  "user_roles",
  {
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    roleId: uuid("role_id").notNull().references(() => roles.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.userId, t.roleId] })],
);

/** Customer-managed API credentials. The raw secret is returned once and only its SHA-256 hash is stored. */
export const apiTokens = pgTable(
  "api_tokens",
  {
    id: id(),
    orgId: uuid("org_id").notNull().references(() => organizations.id),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    prefix: text("prefix").notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    permissions: text("permissions").array().notNull().default(sql`'{}'::text[]`),
    expiresAt: tstz("expires_at"),
    lastUsedAt: tstz("last_used_at"),
    revokedAt: tstz("revoked_at"),
    createdAt: createdAt(),
  },
  (t) => [index("api_tokens_user_created_idx").on(t.userId, t.createdAt), orgIsolationPolicy()],
).enableRLS();

export const devices = pgTable(
  "devices",
  {
    id: id(),
    orgId: uuid("org_id").notNull().references(() => organizations.id),
    teamId: uuid("team_id").references(() => teams.id),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    platform: devicePlatform("platform").notNull().default("android"),
    deviceFingerprint: text("device_fingerprint").notNull(),
    /** A readable name for the phone ("Priya's Pixel"), shown in Team & devices. */
    name: text("name"),
    appVersion: text("app_version"),
    /** SHA-256 of the device's secret token. The token itself is shown to the phone once and never stored. */
    tokenHash: text("token_hash"),
    workSimSlot: integer("work_sim_slot"),
    lastSyncAt: tstz("last_sync_at"),
    revokedAt: tstz("revoked_at"),
    createdAt: createdAt(),
  },
  (t) => [unique("devices_user_fingerprint_uq").on(t.userId, t.deviceFingerprint), unique("devices_token_hash_uq").on(t.tokenHash), orgIsolationPolicy()],
).enableRLS();

/** One-time codes a signed-in person generates and types into the phone app to link it to their account (10 minutes, single use). */
export const devicePairingCodes = pgTable(
  "device_pairing_codes",
  {
    id: id(),
    orgId: uuid("org_id").notNull().references(() => organizations.id),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    /** SHA-256 of the code; the code itself is shown once. */
    codeHash: text("code_hash").notNull().unique(),
    expiresAt: tstz("expires_at").notNull(),
    usedAt: tstz("used_at"),
    createdAt: createdAt(),
  },
  () => [orgIsolationPolicy()],
).enableRLS();

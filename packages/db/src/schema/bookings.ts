import { index, pgTable, text, uuid } from "drizzle-orm/pg-core";
import { createdAt, id, orgIsolationPolicy, tstz } from "./_common";
import { organizations, users } from "./org";
import { leads } from "./crm";

/** A callback or demo the AI booked during a call: the caller's name and the day and time they chose (stored as an instant). */
export const callBookings = pgTable(
  "call_bookings",
  {
    id: id(),
    orgId: uuid("org_id").notNull().references(() => organizations.id),
    leadId: uuid("lead_id").references(() => leads.id, { onDelete: "set null" }),
    callId: uuid("call_id"),
    bookedByUserId: uuid("booked_by_user_id").references(() => users.id, { onDelete: "set null" }),
    callerName: text("caller_name").notNull(),
    scheduledFor: tstz("scheduled_for").notNull(),
    language: text("language", { enum: ["en", "hi", "hinglish"] }).notNull().default("en"),
    status: text("status", { enum: ["requested", "confirmed", "done", "cancelled"] }).notNull().default("requested"),
    source: text("source").notNull().default("voice_ai"),
    /** The Google Calendar event this booking became (null when no calendar is connected or it could not be created). */
    calendarEventId: text("calendar_event_id"),
    calendarLink: text("calendar_link"),
    calendarStatus: text("calendar_status", { enum: ["none", "created", "failed", "cancelled"] }).notNull().default("none"),
    calendarError: text("calendar_error"),
    /** Set once the caller has been texted a reminder, so it is never sent twice. */
    reminderSentAt: tstz("reminder_sent_at"),
    createdAt: createdAt(),
  },
  (t) => [index("call_bookings_org_time_idx").on(t.orgId, t.scheduledFor), orgIsolationPolicy()],
).enableRLS();

/** An organisation's Google Calendar. The sign-in tokens are encrypted and never leave the server. Working hours and slot length are in the organisation's settings. */
export const calendarConnections = pgTable(
  "calendar_connections",
  {
    id: id(),
    orgId: uuid("org_id").notNull().unique().references(() => organizations.id),
    connectedBy: uuid("connected_by").references(() => users.id, { onDelete: "set null" }),
    provider: text("provider", { enum: ["google"] }).notNull().default("google"),
    accountEmail: text("account_email"),
    credentialsEnc: text("credentials_enc").notNull(),
    status: text("status", { enum: ["ok", "needs_reconnect", "error"] }).notNull().default("ok"),
    lastError: text("last_error"),
    lastCheckedAt: tstz("last_checked_at"),
    createdAt: createdAt(),
    updatedAt: tstz("updated_at").notNull().defaultNow(),
  },
  () => [orgIsolationPolicy()],
).enableRLS();

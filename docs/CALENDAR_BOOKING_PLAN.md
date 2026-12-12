# Plan: Google Calendar sync for AI bookings (12 Dec 2026)

Status: built on 12 Dec 2026. See [CALENDAR.md](CALENDAR.md) for how it works and how to set it up. This page is the original plan.

## Today
The voice agent collects name, day and time (apps/voice/src/booking.ts) and saves it in call_bookings (status requested/confirmed/done/cancelled).
It e-mails admins/managers and shows the booking on Call logs. No calendar, no free-slot check, no invite, no reminder.

## Goal
During the call the agent only offers a time that is free, the booking lands on the right person's Google Calendar with an invite, and the caller gets a reminder.

## Steps
1. **Connect (Settings > Integrations)**: Google OAuth per organisation (scope calendar.events + calendar.freebusy). Store refresh token encrypted. New table calendar_connections (org_id, user_id, calendar_id, token_enc, working hours, slot length, timezone Asia/Kolkata).
2. **Free-slot check**: in BookingFlow, after the caller says a time, call freebusy. If busy, say so and offer the next 2 free slots (EN/HI/Hinglish lines). Keep the existing time-passed rule.
3. **Create the event**: on confirm, insert the event (title "Callback: <name>", description with lead link, phone, language), add the caller as attendee if an email is known, save google_event_id on call_bookings, set status confirmed.
4. **Change/cancel**: when the caller changes the time in the same call (replacesEarlier), patch or delete the event instead of leaving two.
5. **Reminder**: reuse the WhatsApp/SMS follow-up to send a reminder 1 h before (off by default, same safe-text and 24 h rules).
6. **Web app**: Connect/Disconnect card, working hours and slot length settings, small calendar/list view of upcoming bookings.
7. **Failure rule**: if Google is down or the token expired, fall back to today's behaviour (save as requested, e-mail admins) and never block the call.
8. **Tests**: unit tests for slot search and Hindi/Hinglish offer lines; integration test with a mocked Google API; one live call test.

## Decisions needed
- A Google Cloud project with OAuth client (or approval to create one) and the redirect URL.
- Which calendar receives bookings: one shared calendar per org, or each staff member's own.
- Slot length (15/30 min) and working hours.

## Risks
- OAuth consent screen verification for the calendar scope can take days; use test users until then.
- Round-trip to Google adds latency in the call; check free/busy in the background while the agent confirms.

## Estimate
About 2-3 working days for steps 1-4 and 7-8; reminders and the web view another 1-2 days.

# Google Calendar for AI bookings

An organisation admin connects one Google Calendar. From then on, calls that book a callback use it.

## What it does
- **Free times only.** When the caller names a time, the AI checks the calendar. If it is busy, in the past, or outside working hours, it says so and offers the next two free times (English, Hindi and Hinglish lines).
- **Event on confirm.** The confirmed booking is added as an event titled "Callback: name", with the phone, language and time in the description. The caller is invited by e-mail when their address is known (can be switched off).
- **Changes.** If the caller changes the time in the same call, the earlier event is removed and a new one is made.
- **Reminder.** Optional: a WhatsApp or SMS reminder before the callback (Settings, "Calendar bookings"). It uses the follow-up channel, the calling hours and Do Not Disturb rules, and is sent once.
- **Never blocks a call.** Busy times load in the background when the call starts, so there is no waiting. If Google cannot be reached, the booking is still saved, the team is e-mailed as before, and Call logs shows "Not added". If another call took the same slot a moment earlier, the event is still created and marked "check: overlaps another event" for the team.

## Set up (once, by whoever runs the server)
1. In Google Cloud Console, create (or pick) a project and enable the **Google Calendar API**.
2. Configure the **OAuth consent screen**. While it is in "Testing", add the admin's Google account under *Test users*. Public use needs Google's verification for the calendar scope, which can take days.
3. Create credentials: **OAuth client ID**, type **Web application**. Add this authorised redirect URI: `https://YOUR-SITE/api/calendar/callback` (local: `http://localhost:3001/api/calendar/callback`).
4. Put the client id and secret in the server environment: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` (and `GOOGLE_REDIRECT_URI` only if it is not the default). Set the same two for the voice service and restart both.
5. `SECRETS_ENCRYPTION_KEY` (or `MFA_ENCRYPTION_KEY`) must be set: the Google sign-in is stored encrypted.

## Use (admin)
1. Sign in, open **Settings**. In the **Google Calendar** card press **Connect Google Calendar** and allow access.
2. In **Calendar bookings** set working hours (India time), days, slot length, which calendar (default `primary`), invites and reminders. Enter your password to save.
3. Make a test call that books a callback. Check Call logs ("Callbacks booked by the AI", Calendar column) and the calendar itself.
4. **Disconnect** removes the stored sign-in and asks Google to revoke it. Events already created stay.

## Permissions asked from Google
`calendar.events` (create and remove the events it made) and `calendar.freebusy` (busy or free only, never event details), plus the account e-mail to show who is connected.

## Where the code is
- Slot rules: `packages/providers/src/calendar-slots.ts`; Google calls: `packages/providers/src/google-calendar.ts`
- Storage, reminders: `packages/db/src/calendar.ts`, migration `0065_google_calendar.sql`
- During a call: `apps/voice/src/calendar.ts`, `apps/voice/src/booking.ts`
- Web: `apps/web/app/api/calendar/*`, `apps/web/components/calendar-card.tsx`; reminders run in `apps/worker`.

## Tests
Slot maths, the Google client (Google mocked at the network boundary), the booking flow with a calendar, the in-call availability and sync, and the database side (encrypted sign-in, tenant isolation, replaced-event removal, reminders sent once and never to Do Not Disturb). A live check against a real Google account needs the OAuth client above.

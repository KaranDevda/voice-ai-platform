import { getCalendarStatus, getOrgSettings } from "@voiceai/db";
import { CalendarCard } from "@/components/calendar-card";
import { Forbidden } from "@/components/forbidden";
import { SettingsForm } from "@/components/settings-form";
import { PageHeader } from "@/components/ui/page-header";
import { allowed, requirePageUser } from "@/lib/page-auth";
import { getDb } from "@/lib/server";

export default async function SettingsPage({ searchParams }: { searchParams: Promise<{ calendar?: string }> }) {
  const user = await requirePageUser();
  const s = await allowed(() => getOrgSettings(getDb(), user));
  if (!s) return <Forbidden />;
  const cal = await getCalendarStatus(getDb(), user);
  const notice = (await searchParams).calendar ?? null;
  return (
    <>
      <PageHeader title="Settings" description={`${s.name} · AI agent behaviour, calling hours and data retention`} />
      <CalendarCard canEdit={s.canEdit} configured={!!(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET)} status={cal} notice={notice} />
      <SettingsForm settings={s.settings} dataRetentionDays={s.dataRetentionDays} recordingRetentionDays={s.recordingRetentionDays} canEdit={s.canEdit} />
    </>
  );
}

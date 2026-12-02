import { listAvatars, listRecordings, listSelectableVoices } from "@voiceai/db";
import { AvatarVideoMaker } from "@/components/avatar-video-maker";
import { AvatarMaker } from "@/components/avatar-maker";
import { Forbidden } from "@/components/forbidden";
import { PageHeader } from "@/components/ui/page-header";
import { allowed, requirePageUser } from "@/lib/page-auth";
import { getDb } from "@/lib/server";
import { voiceOptionsFor } from "@/lib/voices";

export default async function AvatarsPage() {
  const user = await requirePageUser();
  if (!user.permissions.includes("studio.use")) return <Forbidden />;
  const [avatars, voices, recordings] = await Promise.all([allowed(() => listAvatars(getDb(), user)), listSelectableVoices(getDb(), user.orgId), listRecordings(getDb(), user)]);
  if (!avatars) return <Forbidden />;
  const voiceName = new Map(voices.map((v) => [v.id, v.label]));
  return (
    <>
      <PageHeader title="Avatars" description="Turn a short video or photo of a consenting person into an avatar that speaks the AI's voice." />
      <div className="grid gap-6">
      <AvatarMaker
        avatars={avatars.map((a) => ({ id: a.id, name: a.name, source: a.source, quality: a.quality, voiceLabel: a.voiceProfileId ? voiceName.get(a.voiceProfileId) ?? null : null, createdAt: a.createdAt.toISOString() }))}
        voices={voices.map((v) => ({ id: v.id, label: v.label }))}
        recordings={recordings.map((r) => ({ id: r.id, label: r.label, sizeBytes: r.sizeBytes, durationMs: r.durationMs, script: r.script, createdAt: r.createdAt.toISOString() }))}
      />
      <AvatarVideoMaker
        avatars={avatars.map((a) => ({ id: a.id, name: a.name, voiceRef: a.voiceProfileId ? `profile:${a.voiceProfileId}` : null }))}
        voices={(await voiceOptionsFor(user)).filter((v) => !v.detail.startsWith("Demo")).map((v) => ({ ref: v.ref, label: `${v.name} (${v.group === "cloned" ? "cloned" : "stock"})` }))}
      />
      </div>
    </>
  );
}

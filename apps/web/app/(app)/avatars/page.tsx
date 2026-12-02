import { listAvatars, listSelectableVoices } from "@voiceai/db";
import { AvatarMaker } from "@/components/avatar-maker";
import { Forbidden } from "@/components/forbidden";
import { PageHeader } from "@/components/ui/page-header";
import { allowed, requirePageUser } from "@/lib/page-auth";
import { getDb } from "@/lib/server";

export default async function AvatarsPage() {
  const user = await requirePageUser();
  if (!user.permissions.includes("studio.use")) return <Forbidden />;
  const [avatars, voices] = await Promise.all([allowed(() => listAvatars(getDb(), user)), listSelectableVoices(getDb(), user.orgId)]);
  if (!avatars) return <Forbidden />;
  const voiceName = new Map(voices.map((v) => [v.id, v.label]));
  return (
    <>
      <PageHeader title="Avatars" description="Turn a short video or photo of a consenting person into an avatar that speaks the AI's voice." />
      <AvatarMaker
        avatars={avatars.map((a) => ({ id: a.id, name: a.name, source: a.source, quality: a.quality, voiceLabel: a.voiceProfileId ? voiceName.get(a.voiceProfileId) ?? null : null, createdAt: a.createdAt.toISOString() }))}
        voices={voices.map((v) => ({ id: v.id, label: v.label }))}
      />
    </>
  );
}

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { requireUser } from "@/lib/server";

/** The GPU avatar server's link (AVATAR_URL from the notebook), kept in a local file so the pages fill it in without pasting. Empty when none is set. */
export async function GET() {
  const user = await requireUser();
  if (user instanceof Response) return user;
  const link = (process.env.AVATAR_URL?.trim() || (await readFile(join(process.cwd(), ".avatar-url"), "utf8").catch(() => ""))).trim();
  return Response.json({ link: /^https?:\/\//.test(link) ? link : "" });
}

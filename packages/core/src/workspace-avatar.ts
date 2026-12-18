import { newId } from "@ubyss/contract";
import type { Queryable } from "@ubyss/db";
import { invalid } from "./errors";

export async function prepareAvatar(value: string) {
  if (/^(?:0[1-9]|[1-3]\d|4[0-8])$/.test(value)) return { key: value, image: null };
  const match = /^data:image\/(png|jpeg|webp);base64,([a-zA-Z0-9+/]+={0,2})$/.exec(value);
  if (!match || value.length > 400000) throw invalid(["Choose a workspace avatar or upload a PNG, JPEG or WebP image."]);
  const bytes = Buffer.from(match[2]!, "base64");
  // Reject mislabeled formats before invoking any image decoder.
  const recognized = match[1] === "png" ? bytes.subarray(0, 8).toString("hex") === "89504e470d0a1a0a"
    : match[1] === "jpeg" ? bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
    : bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP";
  if (!recognized) throw invalid(["That image does not match its file type."]);
  const { default: sharp } = await import("sharp");
  try {
    const source = sharp(bytes, { limitInputPixels: 1024 * 1024 });
    const info = await source.metadata();
    if (info.format !== match[1] || (info.pages ?? 1) > 1) throw Error("Unexpected format");
    const image = await source.rotate().resize(256, 256, { fit: "cover" }).webp({ quality: 90 }).toBuffer();
    return { key: newId(), image };
  } catch {
    throw invalid(["That image could not be read. Choose a different PNG, JPEG or WebP image."]);
  }
}

// The list endpoint only returns the small key. Replacing an upload also removes its old bytes.
export async function writeAvatar(q: Queryable, workspaceId: string, avatar: Awaited<ReturnType<typeof prepareAvatar>>) {
  await q.query("update workspaces set avatar = $2 where id = $1", [workspaceId, avatar.key]);
  if (avatar.image) {
    await q.query(`insert into workspace_images (workspace_id, image) values ($1, $2)
      on conflict (workspace_id) do update set image = excluded.image`, [workspaceId, avatar.image]);
  } else {
    await q.query("delete from workspace_images where workspace_id = $1", [workspaceId]);
  }
}

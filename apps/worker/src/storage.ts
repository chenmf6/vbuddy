import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  STORAGE_BACKEND,
  STORAGE_DIR,
  SUPABASE_PUBLISHABLE_KEY,
  SUPABASE_STORAGE_BUCKET,
  SUPABASE_URL,
} from "./db.js";

export interface StoredObject {
  /** 本地为 /files/:projectId/:filename；云端为 Supabase Storage 公开 URL */
  uri: string;
  filename: string;
  bytes: number;
  provider: string;
}

/** 统一产物落盘：本地文件卷或 Supabase Storage（publishable key + RLS，零额外依赖） */
export async function storeAsset(
  projectId: string,
  filename: string,
  data: string | Buffer,
  contentType: string,
  provider: string
): Promise<StoredObject> {
  const bytes = typeof data === "string" ? Buffer.byteLength(data) : data.length;

  if (STORAGE_BACKEND === "supabase") {
    if (!SUPABASE_URL || !SUPABASE_PUBLISHABLE_KEY) {
      throw new Error("SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY are required when STORAGE_BACKEND=supabase");
    }
    const base = SUPABASE_URL.replace(/\/$/, "");
    const objectPath = `${projectId}/${filename}`;
    const uploadUrl = `${base}/storage/v1/object/${SUPABASE_STORAGE_BUCKET}/${objectPath}`;
    const res = await fetch(uploadUrl, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${SUPABASE_PUBLISHABLE_KEY}`,
        apikey: SUPABASE_PUBLISHABLE_KEY,
        "Content-Type": contentType,
        "x-upsert": "true",
      },
      body: typeof data === "string" ? data : new Uint8Array(data),
    });
    if (!res.ok) {
      throw new Error(`Supabase Storage upload failed: ${res.status} ${await res.text()}`);
    }
    return {
      uri: `${base}/storage/v1/object/public/${SUPABASE_STORAGE_BUCKET}/${objectPath}`,
      filename,
      bytes,
      provider,
    };
  }

  const dir = join(STORAGE_DIR, projectId);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, filename), data);
  return { uri: `/files/${projectId}/${filename}`, filename, bytes, provider };
}

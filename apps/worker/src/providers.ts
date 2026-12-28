import { execFile } from "node:child_process";
import { readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import { API_BASE } from "./db.js";
import { storeAsset, type StoredObject } from "./storage.js";

const execFileAsync = promisify(execFile);
const require = createRequire(import.meta.url);
const ffmpegBin: string = (require("@ffmpeg-installer/ffmpeg") as { path: string }).path;

export interface ProviderJob {
  id: string;
  project_id: string;
  type: "image" | "video";
  attempt: number;
  payload: {
    nodeId?: string;
    targetNodeId?: string;
    prompt?: string;
    label?: string;
    version?: number;
    position?: { x: number; y: number };
    traceId?: string;
  };
}

export interface ProviderResult {
  uri: string;
  filename: string;
  bytes: number;
  provider: string;
}

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

const PALETTES = [
  ["#101522", "#4f7bff", "#70e1c8", "#f3bf6a"],
  ["#11101a", "#8173ff", "#d1c5ff", "#70e1c8"],
  ["#0c1518", "#70e1c8", "#4f7bff", "#f3bf6a"],
];

function toProviderResult(obj: StoredObject): ProviderResult {
  return {
    uri: obj.uri.startsWith("http://") || obj.uri.startsWith("https://")
      ? obj.uri
      : `${API_BASE}${obj.uri}`,
    filename: obj.filename,
    bytes: obj.bytes,
    provider: obj.provider,
  };
}

/** Mock 生图：SVG 占位关键帧（借鉴 selfcanvas mockGenerationAdapter，落盘替代 data URL） */
async function mockImage(job: ProviderJob): Promise<ProviderResult> {
  const prompt = String(job.payload.prompt ?? job.payload.label ?? "Keyframe").slice(0, 60);
  const nodeId = String(job.payload.nodeId ?? job.id).slice(0, 24);
  const palette = PALETTES[Math.abs(hashString(nodeId)) % PALETTES.length]!;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360" viewBox="0 0 640 360">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="${palette[0]}"/><stop offset="1" stop-color="#06070a"/>
    </linearGradient>
    <linearGradient id="a" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="${palette[1]}"/><stop offset="1" stop-color="${palette[2]}"/>
    </linearGradient>
  </defs>
  <rect width="640" height="360" fill="url(#bg)"/>
  <circle cx="170" cy="140" r="68" fill="url(#a)" opacity="0.92"/>
  <rect x="270" y="100" width="230" height="30" rx="15" fill="${palette[3]}" opacity="0.9"/>
  <rect x="270" y="148" width="160" height="18" rx="9" fill="rgba(255,255,255,0.6)"/>
  <path d="M60 285 C160 205 240 300 330 225 C420 150 500 270 590 190" fill="none" stroke="${palette[2]}" stroke-width="7" stroke-linecap="round" opacity="0.75"/>
  <text x="42" y="332" fill="#f6f7fb" font-family="Inter,Arial,sans-serif" font-size="18" font-weight="700">${escapeXml(prompt)}</text>
  <text x="42" y="36" fill="${palette[2]}" font-family="monospace" font-size="13">MOCK KEYFRAME · ${escapeXml(nodeId)}</text>
</svg>`;
  // 轻微延时，让 SSE 状态流转在 UI 可见；压测时可用 MOCK_PROVIDER_DELAY_MS 模拟长任务
  const delayMs = Number(process.env.MOCK_PROVIDER_DELAY_MS || 600);
  await new Promise((r) => setTimeout(r, delayMs));
  return toProviderResult(
    await storeAsset(job.project_id, `${job.id}.svg`, svg, "image/svg+xml", "mock")
  );
}

/** Mock 生视频：ffmpeg 合成 3 秒可播放 MP4（免 key，真实文件落盘） */
async function mockVideo(job: ProviderJob): Promise<ProviderResult> {
  const filename = `${job.id}.mp4`;
  const tmpPath = join(tmpdir(), filename);

  const baseArgs = [
    "-y",
    "-f", "lavfi",
    "-i", "testsrc2=size=640x360:rate=24:duration=3",
    "-pix_fmt", "yuv420p",
    "-movflags", "+faststart",
    "-an",
  ];
  try {
    try {
      await execFileAsync(ffmpegBin, [...baseArgs, "-c:v", "libx264", tmpPath], { timeout: 60_000 });
    } catch {
      // 个别 ffmpeg 构建无 libx264，回退 mpeg4
      await execFileAsync(ffmpegBin, [...baseArgs, "-c:v", "mpeg4", tmpPath], { timeout: 60_000 });
    }
    const data = await readFile(tmpPath);
    return toProviderResult(
      await storeAsset(job.project_id, filename, data, "video/mp4", "mock-ffmpeg")
    );
  } finally {
    await rm(tmpPath, { force: true }).catch(() => {});
  }
}

function hashString(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (Math.imul(31, h) + s.charCodeAt(i)) | 0;
  return h;
}

/** Provider Registry：统一入口，预留真实适配器开关 */
export async function runProvider(job: ProviderJob): Promise<ProviderResult> {
  if (process.env.MOCK_FAIL_FIRST === "1" && job.attempt <= 1) {
    throw new Error("mock provider: simulated first-attempt failure");
  }
  return job.type === "image" ? await mockImage(job) : await mockVideo(job);
}
